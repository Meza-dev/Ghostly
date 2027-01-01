import { AiProviderError, buildJudgeUserPrompt, JUDGE_SYSTEM_PROMPT, safeParseRunInput, validateJudgeVerdict } from "@ghostly-io/runner";
import { msg, type Lang } from "../i18n/pick.js";
import type {
  HealerContext,
  HealerFn,
  HealerResult,
  CodeHints,
  JudgeDossier,
  JudgeFn,
  ObserverSnapshot,
  PlannedChunk,
  Step,
  StrategistContext,
  StrategistFn,
} from "@ghostly-io/runner";
import { completeJson } from "../llm/client.js";
import { providerSupportsImages } from "../llm/catalog.js";
import { resolveLlmConfig } from "../llm/config.js";
import { LlmError } from "../llm/errors.js";

type VisibleDialogHint = { heading?: string; ariaLabel?: string };
type PlanProgressLite = {
  step: Step;
  status: "pending" | "ok" | "failed" | "dropped";
  source?: string;
  horizon?: number;
  stepIndex?: number;
  note?: string;
};
type StrategistContextWithPlan = StrategistContext & { planProgress?: PlanProgressLite[] };

const SELECTOR_FATIGUE_KEY_SEP = "::SEP::";

function selectorFatigueCounts(
  history: Array<{ step: Step; ok: boolean; error?: string }>,
): Map<string, number> {
  const counts = new Map<string, number>();
  for (const h of history) {
    if (h.ok) continue;
    if (h.step.action !== "click" && h.step.action !== "waitForSelector") continue;
    if (!("selector" in h.step)) continue;
    const key = `${h.step.action}${SELECTOR_FATIGUE_KEY_SEP}${h.step.selector}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** Aviso al LLM cuando el mismo click/wait falló 2+ veces (evita bucle :has-text). */
function buildSelectorFatigueHint(history: Array<{ step: Step; ok: boolean; error?: string }>): string {
  const lines: string[] = [];
  for (const [key, n] of selectorFatigueCounts(history)) {
    if (n < 2) continue;
    const idx = key.indexOf(SELECTOR_FATIGUE_KEY_SEP);
    const action = key.slice(0, idx);
    const selector = key.slice(idx + SELECTOR_FATIGUE_KEY_SEP.length);
    lines.push(`- ${action} con selector ${JSON.stringify(selector)} → ${n} fallos en el historial`);
  }
  if (lines.length === 0) return "";
  return [
    "",
    "ATENCIÓN — fatiga de selector (el runner ya probó varios fallbacks por texto/rol):",
    ...lines,
    "Si un selector aparece arriba con 2+ fallos, NO lo repitas: usa del mapa name, id, placeholder, aria-label, data-testid o clase CSS estable (nunca [ref=e…]).",
  ].join("\n");
}

function buildPlanProgressHint(ctx: StrategistContextWithPlan): string {
  const progress = ctx.planProgress ?? [];
  if (progress.length === 0) return "";
  const lines = progress.slice(-60).map((p: PlanProgressLite, i: number) => {
    const st = p.status.toUpperCase();
    const src = p.source ? `/${p.source}` : "";
    const step = JSON.stringify(p.step);
    const suffix = p.note ? ` // ${p.note}` : "";
    return `  ${i + 1}. [${st}${src}] ${step}${suffix}`;
  });
  return [
    "",
    "ESTADO DEL PLAN (NO repetir pasos con estado OK):",
    ...lines,
    "Regla estricta: si un paso está en OK, está prohibido volver a planificarlo.",
  ].join("\n");
}

function buildModalFocusHint(snapshot: ObserverSnapshot): string {
  const d = (snapshot as ObserverSnapshot & { visibleDialogs?: VisibleDialogHint[] }).visibleDialogs;
  if (!d || d.length === 0) return "";
  const titles = d.map((x) => x.heading || x.ariaLabel || "(sin título)").join(" · ");
  return [
    "",
    "MODAL ABIERTO — alcance restringido:",
    `- Diálogo(s) visible(s): ${titles}`,
    "Interactúa solo con controles de este modal hasta guardar, enviar o cerrarlo. Ignora tabla, sidebar y botones de la página de fondo salvo que el objetivo lo pida explícitamente.",
  ].join("\n");
}

function filterAlreadyCompletedPlanSteps(steps: Step[], ctx: StrategistContextWithPlan): Step[] {
  const progress = ctx.planProgress ?? [];
  if (progress.length === 0) return steps;
  const done = new Set(
    progress
      .filter((p) => p.status === "ok")
      .map((p) => canonicalStepKey(p.step)),
  );
  if (done.size === 0) return steps;
  return steps.filter((s) => !done.has(canonicalStepKey(s)));
}

const STRATEGIST_SYSTEM = [
  "Eres el Strategist de un runner E2E asistido (Ghostly v2).",
  "Recibes: (a) un objetivo, (b) la baseUrl, (c) un mapa simplificado del accessibility tree (mapa semántico) y (d) un historial breve.",
  "Debes proponer los PRÓXIMOS pasos (máximo el que te indique el usuario) usando EXCLUSIVAMENTE estas acciones:",
  '- { "action": "goto", "url": string } (misma baseUrl)',
  '- { "action": "click", "selector": string }',
  '- { "action": "fill", "selector": string, "value": string }',
  '- { "action": "press", "key": string }',
  '- { "action": "waitForSelector", "selector": string, "timeoutMs"?: number }',
  '- { "action": "snapshot" }',
  '- { "action": "selectOption", "selector": string, "value": string | string[] }',
  "Reglas:",
  "- Usa selectores CSS Playwright válidos. Prefiere atributos por rol/nombre/placeholder observables en el mapa.",
  "- No inventes campos ni pasos fuera del contrato.",
  "- Si el mapa solo muestra un banner/diálogo/overlay bloqueante (ej. botones 'Aceptar'/'Cancelar'/'OK' sin otro contenido real), tu PRIMER paso debe ser cerrarlo o aceptarlo antes de continuar.",
  "- Si el mapa parece incompleto o la página está cargando (pocos nodos, sin inputs visibles aun cuando el objetivo implica un formulario), emite primero un 'snapshot' o un 'waitForSelector' sobre un elemento plausible en lugar de alucinar selectores.",
  "- Si detectas un bloque 'Controles de formulario visibles detectados por DOM', priorízalo para elegir selectores reales (id, name, placeholder) en lugar de adivinar.",
  "- Si el mapa incluye el bloque 'Diálogos / modales aparentemente VISIBLES ahora', asume que esos modales están ABIERTOS para el usuario (no solo presentes en HTML oculto). No planifiques de nuevo clicks para abrir el mismo flujo si el título visible del modal ya corresponde al paso previo; sigue con waits sobre campos del formulario o rellenos.",
  "- Si el mapa ya muestra navegación/sidebar y enlaces funcionales, prioriza avanzar por ese flujo y NO intentes clicks de 'Aceptar/Cancelar' a menos que esos controles estén visibles en el bloque DOM.",
  "- NO repitas pasos ya exitosos del historial reciente (fill/click/wait) salvo que exista evidencia explícita de que el flujo volvió atrás.",
  "- Si recibes condición de victoria, orienta tus próximos pasos para cumplirla cuanto antes (no reinicies login si ya hay contexto autenticado).",
  "- PROHIBIDO usar selectores genéricos ambiguos como 'button', 'input', 'button[type=submit]', 'input[type=text]' sin un id/name/texto que los diferencie. Si existen varios elementos que matchean un mismo tipo, DEBES desambiguar con `:has-text(\"...\")`, `text=...`, `#id`, `[name=...]`, `[aria-label=\"...\"]` o `[placeholder=\"...\"]`.",
  "- TERMINANTEMENTE PROHIBIDO usar `[ref=e123]` o cualquier selector basado en ref= del mapa: esos índices son efímeros del snapshot a11y y NO son CSS válidos en el DOM.",
  "- Si un paso falló, NO repitas el mismo selector. Si en el mapa o en «INTERACTIVOS VISIBLES» el control tiene `#id`, `[data-testid]`, `[name]` o `[aria-label]` único, está PROHIBIDO preferir `:has-text` para ese control.",
  "- Prioridad cuando el mapa lo permita: (1) `#id`, `[data-testid=...]`, `[name=...]`, `[aria-label=...]`; (2) `button:has-text(\"...\")` / `a:has-text(\"...\")` / `text=...` solo si no hay atributo estable. El runner traduce texto de botón/enlace a getByRole antes que CSS.",
  "- Si el bloque «ATENCIÓN — fatiga de selector» aparece en el prompt de usuario, ese selector ya falló 2+ veces: OBLIGATORIO cambiar a name/id/placeholder/aria-label/clase del mapa; no emitas el mismo :has-text otra vez.",
  "- Si aparece «MODAL ABIERTO», solo planifica interacciones dentro del modal hasta cerrarlo o completar su acción.",
  "- Para inputs cuyo mapa muestre `textbox \"…\"` (placeholder accesible), usa `[placeholder=\"…\"]` o el mismo texto con `fill`; evita `text=…` suelto (suele ser etiqueta, no el input).",
  "- Condición `selectorVisible` en victoria: si el usuario escribió lenguaje natural (p. ej. «toast de confirmación»), tradúcelo a `text=...`, selector CSS real (`.toast-success`), o fragmento estable del mapa; nunca dejes frases sueltas sin traducir.",
  "- REGLA CRÍTICA: antes de proponer nuevos pasos, revisa historial + estado del plan. Si la última acción relevante fue «Guardar», «Enviar», «Confirmar», «Crear» y NO hay error explícito posterior, tu prioridad es verificar victoria; está PROHIBIDO repetir «Guardar/Crear/Enviar» sin evidencia de fallo previo.",
  "- Evita `button[type=submit]` a menos que el mapa lo respalde, porque muchos `<button>` no declaran `type=submit`.",
  "Controles de formulario (T1 — no sobre-uses estas acciones fuera de su control específico):",
  '- Para `<select>` (combobox) usá SIEMPRE `selectOption` (NUNCA `fill` ni `click`); `value` es el texto visible de la opción o su value.',
  'Responde SOLO un objeto JSON con forma EXACTA: { "steps": Step[], "hasMore": boolean, "rationale"?: string }.',
].join("\n");

const HEALER_SYSTEM = [
  "Eres el Healer del runner E2E asistido. Un paso falló.",
  "Recibes: el paso fallido, el error, el objetivo global, un mapa fresco del accessibility tree y un historial de pasos previos ya ejecutados.",
  "Objetivo: proponer 1 a 3 pasos previos que desbloqueen la acción (ej. cerrar banner de cookies, esperar un selector alternativo, abrir un menú, reemplazar el selector por uno más específico).",
  "NO repitas el paso fallido; tras tus pasos el runner lo reintentará automáticamente.",
  "PROHIBIDO repetir acciones que ya aparecen como OK en el historial (p. ej. volver a rellenar un input que ya fue llenado). Si el paso previo ya está hecho, NO lo incluyas.",
  "Analiza el error concretamente:",
  "- 'Timeout waiting for locator(...)' + múltiples elementos similares en el mapa => desambigua con id/name/aria-label del mapa; no insistas en el mismo :has-text si ya falló 2+ veces (mira bloque fatiga en el prompt).",
  "- 'strict mode violation' => misma lógica: desambigua con texto o atributo único.",
  "- Elemento tapado por overlay/banner => primer paso debe ser cerrar el overlay (click en su botón de cierre o 'Aceptar').",
  "- 'element not visible' con un botón en un modal activo => probablemente debes cerrar ese modal antes (salvo que el modal sea un formulario de creación alineado con el objetivo: entonces interactúa dentro o guarda).",
  "- \"Element is not an <input>, <textarea> or [contenteditable] element\" al hacer fill sobre un elemento => es un `<select>`: usá `selectOption` con `value` = texto visible de la opción correcta (nunca insistas con fill).",
  "- Si el mapa NO muestra evidencia del anchor/overlay que justificaría tu paso (p. ej. no hay overlay visible en el bloque DOM), NO inventes 'Aceptar/Cancelar' ni selectores que el mapa no respalda: propone un wait/snapshot o devuelve steps vacíos. No decides el desenlace del run: si el fallo parece un error bloqueante de la app, cede al juez.",
  "Preferir selectores robustos: texto visible del mapa O aria-label/role si el mapa los muestra explícitamente; evita selectores genéricos.",
  "PROHIBIDO `[ref=e…]` en selectores; usa #id, [data-testid], [aria-label] del bloque INTERACTIVOS VISIBLES.",
  "Acciones permitidas (mismo contrato que Strategist).",
  'Responde SOLO un objeto JSON con forma EXACTA: { "steps": Step[], "rationale"?: string }.',
].join("\n");

function normalizeAction(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim().toLowerCase();
  if (v === "navigate") return "goto";
  if (v === "wait") return "waitForSelector";
  if (v === "type") return "fill";
  if (v === "keypress") return "press";
  if (v === "a11y" || v === "ariasnapshot") return "snapshot";
  if (v === "select" || v === "choose") return "selectOption";
  if (v === "upload") return "setInputFiles";
  return value.trim();
}

function stripLeadingDecorativeGlyphs(text: string): string {
  // Limpia íconos/fuentes decorativas al inicio, preservando texto legible.
  return text.replace(/^[^\p{L}\p{N}"']+/u, "").replace(/\s+/g, " ").trim();
}

function normalizePlannerSelector(selector: string): string {
  let s = selector.trim();
  if (!s) return s;

  // `textbox[...]` viene del mapa a11y; para Playwright CSS real usamos solo el selector de atributo.
  s = s.replace(/^textbox(\[[^\]]+\])$/i, "$1");

  // El LLM a veces concatena texto al tipo submit; no es CSS válido y el runner degenera en `button[type=submit]` solo.
  const brokenSubmitText = s.match(
    /^button\[type\s*=\s*['"]?submit['"]?\]\s+text\s*=\s*(['"])([\s\S]*?)\1/i,
  );
  if (brokenSubmitText?.[2]) {
    const clean = stripLeadingDecorativeGlyphs(brokenSubmitText[2]);
    if (clean) {
      const q = clean.includes('"') ? "'" : '"';
      const inner = q === '"' ? clean.replace(/"/g, '\\"') : clean.replace(/'/g, "\\'");
      s = `button:has-text(${q}${inner}${q})`;
    }
  }

  const hText = s.match(/^h([1-6]):text\((['"])([\s\S]*?)\2\)/i);
  if (hText?.[3] !== undefined) {
    const q = hText[2]!;
    s = `heading:has-text(${q}${hText[3]}${q})`;
  }
  const hHas = s.match(/^h([1-6]):has-text\((['"])([\s\S]*?)\2\)/i);
  if (hHas?.[3] !== undefined && !hText) {
    const q = hHas[2]!;
    s = `heading:has-text(${q}${hHas[3]}${q})`;
  }

  // `link:has-text(...)` suele venir del LLM por el rol ARIA; en Playwright CSS
  // necesitamos `a:has-text(...)`.
  s = s.replace(/^link(?=\s*:)/i, "a");

  const hasTextMatch = s.match(/:has-text\((['"])([\s\S]*?)\1\)/i);
  if (hasTextMatch) {
    const quote = hasTextMatch[1] ?? '"';
    const rawText = hasTextMatch[2] ?? "";
    const cleanText = stripLeadingDecorativeGlyphs(rawText);
    if (cleanText) {
      s = s.replace(/:has-text\((['"])([\s\S]*?)\1\)/i, `:has-text(${quote}${cleanText}${quote})`);
    }
  }

  const textEngineMatch = s.match(/^text=(.+)$/i);
  if (textEngineMatch) {
    const raw = textEngineMatch[1]?.trim() ?? "";
    const clean = stripLeadingDecorativeGlyphs(raw.replace(/^['"]|['"]$/g, ""));
    if (clean) s = `text=${clean}`;
  }

  return s;
}

function canonicalSelectOptionValue(value: string | string[]): string {
  return Array.isArray(value) ? [...value].sort().join(",") : value;
}

function canonicalStepKey(step: Step): string {
  if (step.action === "goto") return `goto|${step.url.trim()}`;
  if (step.action === "press") return `press|${step.key.trim().toLowerCase()}`;
  if (step.action === "click") return `click|${normalizePlannerSelector(step.selector).toLowerCase()}`;
  if (step.action === "waitForSelector") return `wait|${normalizePlannerSelector(step.selector).toLowerCase()}`;
  if (step.action === "fill") return `fill|${normalizePlannerSelector(step.selector).toLowerCase()}|${step.value}`;
  if (step.action === "check") return `check|${normalizePlannerSelector(step.selector).toLowerCase()}`;
  if (step.action === "uncheck") return `uncheck|${normalizePlannerSelector(step.selector).toLowerCase()}`;
  if (step.action === "hover") return `hover|${normalizePlannerSelector(step.selector).toLowerCase()}`;
  if (step.action === "selectOption") {
    return `selectOption|${normalizePlannerSelector(step.selector).toLowerCase()}|${canonicalSelectOptionValue(step.value)}`;
  }
  if (step.action === "setInputFiles") {
    return `setInputFiles|${normalizePlannerSelector(step.selector).toLowerCase()}|${step.files.join(",")}`;
  }
  return "snapshot";
}

export function coerceStep(raw: unknown): Step | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const action = normalizeAction(obj.action ?? obj.type ?? obj.name);
  if (!action) return null;
  if (action === "goto") {
    const url = obj.url ?? obj.path ?? obj.target;
    if (typeof url !== "string" || !url.trim()) return null;
    return { action: "goto", url: url.trim() };
  }
  if (action === "click") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    return { action: "click", selector: normalizePlannerSelector(selector) };
  }
  if (action === "fill") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    const value = obj.value ?? obj.text ?? "";
    return {
      action: "fill",
      selector: normalizePlannerSelector(selector),
      value: typeof value === "string" ? value : String(value),
    };
  }
  if (action === "press") {
    const key = obj.key ?? obj.value ?? "Enter";
    return { action: "press", key: typeof key === "string" ? key : String(key) };
  }
  if (action === "waitForSelector") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    const timeoutMs = obj.timeoutMs ?? obj.timeout;
    if (typeof timeoutMs === "number") {
      return { action: "waitForSelector", selector: normalizePlannerSelector(selector), timeoutMs };
    }
    return { action: "waitForSelector", selector: normalizePlannerSelector(selector) };
  }
  if (action === "snapshot") return { action: "snapshot" };
  if (action === "selectOption") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    const rawValue = obj.value ?? obj.values;
    if (Array.isArray(rawValue)) {
      const values = rawValue.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
      if (values.length === 0) return null;
      return { action: "selectOption", selector: normalizePlannerSelector(selector), value: values };
    }
    if (typeof rawValue !== "string" || !rawValue.trim()) return null;
    return { action: "selectOption", selector: normalizePlannerSelector(selector), value: rawValue };
  }
  if (action === "check") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    return { action: "check", selector: normalizePlannerSelector(selector) };
  }
  if (action === "uncheck") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    return { action: "uncheck", selector: normalizePlannerSelector(selector) };
  }
  if (action === "setInputFiles") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    const rawFiles = obj.files ?? obj.file;
    const files = Array.isArray(rawFiles)
      ? rawFiles.filter((v): v is string => typeof v === "string" && v.trim().length > 0)
      : typeof rawFiles === "string" && rawFiles.trim()
        ? [rawFiles.trim()]
        : [];
    if (files.length === 0) return null;
    return { action: "setInputFiles", selector: normalizePlannerSelector(selector), files };
  }
  if (action === "hover") {
    const selector = obj.selector ?? obj.target ?? obj.locator;
    if (typeof selector !== "string" || !selector.trim()) return null;
    return { action: "hover", selector: normalizePlannerSelector(selector) };
  }
  return null;
}

const AMBIGUOUS_SELECTORS = new Set([
  "button",
  "input",
  "textarea",
  "select",
  "a",
  "button[type=submit]",
  "button[type=\"submit\"]",
  "button[type='submit']",
  "input[type=text]",
  "input[type=\"text\"]",
  "input[type='text']",
  "input[type=password]",
  "input[type=\"password\"]",
  "input[type='password']",
  "input[type=email]",
  "input[type=\"email\"]",
  "input[type='email']",
  "[type=submit]",
  "form button",
  "form input",
]);

function isAmbiguousSelector(selector: string): boolean {
  const norm = selector.trim().toLowerCase().replace(/\s+/g, " ");
  return AMBIGUOUS_SELECTORS.has(norm);
}

function isIconOnlyTextSelector(selector: string): boolean {
  const s = selector.trim();
  const hasTextMatch = s.match(/:has-text\((['"])([\s\S]*?)\1\)/i);
  if (hasTextMatch?.[2] !== undefined) {
    const cleaned = stripLeadingDecorativeGlyphs(hasTextMatch[2]);
    if (!cleaned) return true;
  }
  const textEngine = s.match(/^text=(.+)$/i)?.[1];
  if (textEngine !== undefined) {
    const cleaned = stripLeadingDecorativeGlyphs(textEngine.replace(/^['"]|['"]$/g, ""));
    if (!cleaned) return true;
  }
  return false;
}

function rejectAmbiguous(steps: Step[]): Step[] {
  // D7: gate por presencia de `selector` (no por lista de acciones) — cubre uniformemente
  // los 8 verbos con selector (click/fill/waitForSelector/selectOption/check/uncheck/setInputFiles/hover);
  // goto/press/snapshot no tienen `selector` y pasan de largo.
  return steps.filter((s) => {
    if ("selector" in s) {
      if (isAmbiguousSelector(s.selector)) return false;
      if (isIconOnlyTextSelector(s.selector)) return false;
    }
    return true;
  });
}

function coerceStepsArray(raw: unknown): Step[] {
  if (!Array.isArray(raw)) return [];
  const base = raw.map(coerceStep).filter((v): v is Step => v !== null);
  return rejectAmbiguous(base);
}

function hasSidebarContext(snapshotMarkdown: string): boolean {
  const hay = snapshotMarkdown.toLowerCase();
  return (
    hay.includes("navigation [ref=") ||
    hay.includes("link \"") ||
    hay.includes("sidebar")
  );
}

function hasVisibleDomControlText(snapshotMarkdown: string, label: string): boolean {
  const idx = snapshotMarkdown.indexOf("Controles de formulario visibles detectados por DOM:");
  if (idx < 0) return false;
  const section = snapshotMarkdown.slice(idx).toLowerCase();
  return section.includes(`text="${label.toLowerCase()}"`);
}

function isOverlayDismissStep(step: Step): boolean {
  if (step.action !== "click") return false;
  const s = step.selector.toLowerCase();
  return (
    s.includes("aceptar") ||
    s.includes("cancelar") ||
    s.includes("ok") ||
    s.includes("cerrar")
  );
}

function filterFalseOverlaySteps(steps: Step[], snapshotMarkdown: string): Step[] {
  if (!hasSidebarContext(snapshotMarkdown)) return steps;
  return steps.filter((step) => {
    if (!isOverlayDismissStep(step)) return true;
    const selector = step.action === "click" ? step.selector.toLowerCase() : "";
    const hasAceptar = selector.includes("aceptar");
    const hasCancelar = selector.includes("cancelar");
    const hasOk = selector.includes("ok");
    const hasCerrar = selector.includes("cerrar");
    if (hasAceptar && hasVisibleDomControlText(snapshotMarkdown, "Aceptar")) return true;
    if (hasCancelar && hasVisibleDomControlText(snapshotMarkdown, "Cancelar")) return true;
    if (hasOk && hasVisibleDomControlText(snapshotMarkdown, "OK")) return true;
    if (hasCerrar && hasVisibleDomControlText(snapshotMarkdown, "Cerrar")) return true;
    return false;
  });
}

/**
 * H7 — único punto de entrada del filtro de pasos, compartido entre
 * strategist y healer. Siempre aplica `filterFalseOverlaySteps`; solo aplica
 * `filterAlreadyCompletedPlanSteps` cuando se pasa `ctx` (el healer no tiene
 * concepto de `planProgress`).
 */
function applyStepFilters(
  steps: Step[],
  treeMarkdown: string,
  ctx?: StrategistContextWithPlan,
): Step[] {
  const filtered = filterFalseOverlaySteps(steps, treeMarkdown);
  return ctx ? filterAlreadyCompletedPlanSteps(filtered, ctx) : filtered;
}

function isDebugEnabled(): boolean {
  const raw = (process.env.ASSIST_LLM_DEBUG ?? "").trim().toLowerCase();
  if (raw === "") return process.env.NODE_ENV !== "production";
  return raw === "1" || raw === "true" || raw === "yes" || raw === "on";
}

function debugLog(label: string, data: Record<string, unknown>): void {
  if (!isDebugEnabled()) return;
  const line = `[assist-llm:${label}] ${JSON.stringify(data)}`;
  console.info(line);
}

const PROVIDER_RETRY_DELAY_MS = 1_000;

function toAiProviderError(error: LlmError, lang: Lang): AiProviderError {
  if (error.status === 504) return new AiProviderError(msg("assist.aiTimeout", lang));
  // Solo el código: el resto del mensaje puede traer datos de la cuenta y va al log de debug.
  const detail = /^HTTP \d{3}/.exec(error.message)?.[0] ?? error.providerId;
  return new AiProviderError(msg("assist.aiUnavailable", lang, { detail }));
}

/**
 * Llama a la IA y reintenta si no responde; `waits` es cuánto se espera en cada intento. Una respuesta que llega pero no
 * es JSON se devuelve vacía: ahí la IA sí contestó y cada rol ya sabe seguir.
 */
async function callLlmJson(
  system: string,
  user: string,
  opts: OrchestratorOptions,
  label: string,
  image?: { base64: string; mimeType: string },
  waits: number[] = [opts.llmTimeoutMs, opts.llmTimeoutMs],
  /** Intento que va sin razonamiento. */
  directAttempt?: number,
): Promise<Record<string, unknown>> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await completeJson(
        [
          { role: "system", content: system },
          { role: "user", content: user },
        ],
        { timeoutMs: waits[attempt - 1] ?? opts.llmTimeoutMs, label, ...(image ? { image } : {}), ...(attempt === directAttempt ? { direct: true } : {}) },
      );
    } catch (error) {
      debugLog(label, { stage: "error", attempt, message: error instanceof Error ? error.message : String(error) });
      if (!(error instanceof LlmError)) return {};
      if (attempt >= waits.length) throw toAiProviderError(error, opts.lang);
      await new Promise((resolve) => setTimeout(resolve, PROVIDER_RETRY_DELAY_MS));
    }
  }
}

function buildStrategistUserPrompt(ctx: StrategistContextWithPlan, chunkSize: number): string {
  const historyLine = ctx.history
    .slice(-5)
    .map(
      (h: StrategistContext["history"][number], i: number) =>
        `  ${i + 1}. ${h.step.action} ${h.ok ? "OK" : `FAIL: ${h.error?.slice(0, 120) ?? ""}`}`,
    )
    .join("\n");
  const victoryLines = ctx.victory
    ? [
      "Condición de victoria configurada:",
      `- textIncludes: ${JSON.stringify(ctx.victory.textIncludes ?? [])}`,
      `- selectorVisible: ${JSON.stringify(ctx.victory.selectorVisible ?? [])}`,
      `- urlIncludes: ${JSON.stringify(ctx.victory.urlIncludes ?? [])}`,
      `- mustAll: ${String(ctx.victory.mustAll ?? false)}`,
    ].join("\n")
    : "Condición de victoria: (no configurada)";

  const fatigue = buildSelectorFatigueHint(ctx.history);
  const fatigueBlock = fatigue ? `${fatigue}\n` : "";
  const planProgressHint = buildPlanProgressHint(ctx);
  const modalHint = buildModalFocusHint(ctx.snapshot);

  return [
    `Objetivo: ${ctx.goal}`,
    `baseUrl: ${ctx.baseUrl}`,
    `Máximo de pasos en esta respuesta: ${chunkSize}`,
    "",
    victoryLines,
    "",
    "Mapa semántico actual (accessibility tree simplificado):",
    ctx.snapshot.treeMarkdown,
    planProgressHint,
    modalHint,
    fatigueBlock,
    historyLine ? `Historial reciente:\n${historyLine}` : "Historial: (vacío)",
  ].join("\n");
}

function buildCodeHintsBlock(codeHints: CodeHints | undefined): string {
  if (!codeHints) return "";
  const testIds = new Set<string>();
  const ariaLabels = new Set<string>();
  const formLines: string[] = [];

  for (const component of codeHints.components ?? []) {
    for (const testId of component.testIds ?? []) testIds.add(testId);
    for (const ariaLabel of component.ariaLabels ?? []) ariaLabels.add(ariaLabel);
  }

  for (const form of codeHints.forms ?? []) {
    const inputs = (form.inputs ?? [])
      .map((input) => {
        const stableSelector = input.testId
          ? `[data-testid="${input.testId}"]`
          : input.ariaLabel
            ? `[aria-label="${input.ariaLabel}"]`
            : input.name
              ? `[name="${input.name}"]`
              : input.placeholder
                ? `[placeholder="${input.placeholder}"]`
                : undefined;
        return stableSelector
          ? `${stableSelector}${input.type ? ` (${input.type})` : ""}`
          : undefined;
      })
      .filter((input): input is string => !!input);
    if (inputs.length === 0) continue;
    const submit = form.submitTestId
      ? ` submit=[data-testid="${form.submitTestId}"]`
      : form.submitLabel
        ? ` submit="${form.submitLabel}"`
        : "";
    formLines.push(`- ${form.name}: ${inputs.join(", ")}${submit}`);
  }

  const lines = [
    "SELECTORES CONOCIDOS DEL CÓDIGO FUENTE (manifest MCP):",
    testIds.size > 0 ? `data-testid disponibles: ${Array.from(testIds).sort().join(", ")}` : "",
    ariaLabels.size > 0 ? `aria-labels disponibles: ${Array.from(ariaLabels).sort().join(", ")}` : "",
    formLines.length > 0 ? `Formularios detectados:\n${formLines.join("\n")}` : "",
    "Prioriza estos selectores y sus agrupaciones de formulario sobre selectores genéricos o derivados solo del accessibility tree.",
  ].filter(Boolean);

  return lines.length > 1 ? lines.join("\n") : "";
}

function buildHealerUserPrompt(ctx: HealerContext): string {
  const history = ctx.history ?? [];
  const historyLines = history
    .slice(-8)
    .map((h, i) => {
      const status = h.ok ? "OK" : `FAIL: ${(h.error ?? "").slice(0, 120)}`;
      return `  ${i + 1}. [${status}] ${JSON.stringify(h.step)}`;
    })
    .join("\n");
  const fatigue = buildSelectorFatigueHint(history);
  const modalHint = buildModalFocusHint(ctx.snapshot);
  const codeHintsBlock = buildCodeHintsBlock(ctx.codeHints);

  return [
    `Objetivo: ${ctx.goal}`,
    `baseUrl: ${ctx.baseUrl}`,
    `Paso fallido: ${JSON.stringify(ctx.failedStep)}`,
    `Error: ${ctx.error.slice(0, 600)}`,
    "",
    historyLines ? `Historial de pasos previos (NO los repitas si están OK):\n${historyLines}` : "Historial: (vacío)",
    ...(codeHintsBlock ? ["", codeHintsBlock] : []),
    ...(fatigue ? ["", fatigue] : []),
    ...(modalHint ? ["", modalHint] : []),
    "",
    "Mapa semántico actual:",
    ctx.snapshot.treeMarkdown,
  ].join("\n");
}

/**
 * Directiva de idioma de salida (GHOST-58): el texto cara-al-usuario de la IA
 * (`reasoning`/`evidence`/`summary`/`rationale`/`hint`) sigue el idioma del
 * usuario. El texto extraído de la app objetivo NO se traduce — es data del
 * usuario, no copy de Ghostly. Se anexa al system prompt en el borde API (no en
 * el runner) para no tocar los prompts puros ni sus tests.
 */
function languageDirective(lang: Lang): string {
  const target = lang === "es" ? "español" : "inglés (English)";
  return [
    "",
    `IDIOMA DE SALIDA (OBLIGATORIO): todo el texto dirigido al usuario — reasoning, evidence, summary, rationale, hint — DEBE estar en ${target}, sin importar el idioma de este prompt.`,
    "NO traduzcas el texto extraído de la app objetivo (aria-label, placeholder, toasts, mensajes de la página): citalo textualmente en su idioma original.",
  ].join("\n");
}

export type OrchestratorOptions = {
  llmTimeoutMs: number;
  chunkSize: number;
  codeHints?: CodeHints;
  lang: Lang;
};

export function createStrategist(opts: OrchestratorOptions): StrategistFn {
  return async (ctx: StrategistContext) => {
    const withPlan = ctx as StrategistContextWithPlan;
    const user = buildStrategistUserPrompt(withPlan, opts.chunkSize);
    debugLog("strategist", {
      stage: "context",
      goal: ctx.goal,
      baseUrl: ctx.baseUrl,
      historyCount: ctx.history.length,
      snapshotNodeCount: ctx.snapshot.nodeCount,
      snapshotUrl: ctx.snapshot.url,
    });
    const raw: Record<string, unknown> = await callLlmJson(
      STRATEGIST_SYSTEM + languageDirective(opts.lang),
      user,
      opts,
      "strategist",
    );
    const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
    const steps = applyStepFilters(
      coerceStepsArray(rawSteps).slice(0, opts.chunkSize),
      ctx.snapshot.treeMarkdown,
      withPlan,
    );
    const hasMore =
      typeof raw.hasMore === "boolean" ? raw.hasMore : steps.length === opts.chunkSize;
    const safe = safeParseRunInput(
      {
        baseUrl: ctx.baseUrl,
        steps: steps.length > 0 ? steps : [{ action: "snapshot" as const }],
        defaultTimeoutMs: 30_000,
      },
      { enforceSameOrigin: true, maxSteps: opts.chunkSize, maxTimeoutMs: 120_000 },
    );
    const validSteps = safe.success ? safe.data.steps : [];
    const chunk: PlannedChunk = {
      steps: validSteps.map((step) => ({ step })),
      hasMore,
    };
    debugLog("strategist", {
      stage: "chunk",
      hasMore: chunk.hasMore,
      stepCount: chunk.steps.length,
      steps: chunk.steps.map((s) => s.step),
    });
    return chunk;
  };
}

export function createHealer(opts: OrchestratorOptions): HealerFn {
  return async (ctx: HealerContext) => {
    const user = buildHealerUserPrompt({ ...ctx, ...(opts.codeHints ? { codeHints: opts.codeHints } : {}) });
    debugLog("healer", {
      stage: "context",
      goal: ctx.goal,
      baseUrl: ctx.baseUrl,
      failedStep: ctx.failedStep,
      error: ctx.error.slice(0, 300),
      snapshotNodeCount: ctx.snapshot.nodeCount,
    });
    const raw: Record<string, unknown> = await callLlmJson(
      HEALER_SYSTEM + languageDirective(opts.lang),
      user,
      opts,
      "healer",
    );
    const rawSteps = Array.isArray(raw.steps) ? raw.steps : [];
    const steps = applyStepFilters(coerceStepsArray(rawSteps).slice(0, 3), ctx.snapshot.treeMarkdown);
    const rationale = typeof raw.rationale === "string" ? raw.rationale : undefined;
    const result: HealerResult = { steps, ...(rationale ? { rationale } : {}) };
    debugLog("healer", {
      stage: "result",
      stepCount: result.steps.length,
      steps: result.steps,
      rationale: result.rationale,
    });
    return result;
  };
}

/**
 * Adjunta el screenshot del dossier (si el runner lo capturó Y el provider
 * del usuario soporta imágenes) a la request del LLM. El dossier de texto
 * (`buildJudgeUserPrompt`) es SIEMPRE autosuficiente — la imagen es evidencia
 * EXTRA, nunca la única fuente (spec §4.3 "híbrido según provider"). Gating
 * por capacidad vive acá, no en el runner: el runner nunca decide nada sobre
 * providers/LLMs.
 */
function buildJudgeImageAttachment(dossier: JudgeDossier): { base64: string; mimeType: string } | undefined {
  if (!dossier.screenshot) return undefined;
  const config = resolveLlmConfig();
  if (!providerSupportsImages(config.providerId)) return undefined;
  return { base64: dossier.screenshot.toString("base64"), mimeType: "image/png" };
}

/**
 * El juez real (spec §4.3, Fase 3b — GHOST-30): factory con el mismo patrón
 * de inyección que `createStrategist`/`createHealer` — envuelve el LLM del
 * usuario (`UserLlmSettings`, resuelto vía `resolveLlmConfig()`/
 * `runWithLlmConfigAsync`, exactamente igual que strategist/healer) con el
 * prompt de sistema del juez (`JUDGE_SYSTEM_PROMPT`, spec §4.3 reglas 1-5) y
 * el dossier serializado a texto (`buildJudgeUserPrompt`, ambos PUROS y
 * probados en el runner con LLM mocks — ver `judge-prompt.test.ts`).
 *
 * Validación de la respuesta (Zod + reintento único ante output malformado,
 * degradando a `inconclusive`) vive en `validateJudgeVerdict` (runner,
 * `judge.ts`) — mismo patrón que el sanitizador del healer. Esta función solo
 * hace el wiring: arma el prompt, gatea el screenshot por capacidad del
 * provider, llama al LLM, y delega la validación.
 */
export function createJudge(opts: OrchestratorOptions): JudgeFn {
  return async (dossier: JudgeDossier) => {
    const user = buildJudgeUserPrompt(dossier);
    const image = buildJudgeImageAttachment(dossier);
    debugLog("judge", {
      stage: "context",
      goal: dossier.goal,
      reason: dossier.reason,
      recentActionsCount: dossier.recentActions.length,
      pageErrorsCount: dossier.pageErrors.length,
      hasScreenshot: Boolean(dossier.screenshot),
      imageAttached: Boolean(image),
    });
    const verdict = await validateJudgeVerdict(() =>
      callLlmJson(JUDGE_SYSTEM_PROMPT + languageDirective(opts.lang), user, opts, "judge", image),
    );
    debugLog("judge", {
      stage: "verdict",
      verdict: verdict.verdict,
      confidence: verdict.confidence,
      evidenceCount: verdict.evidence.length,
    });
    return verdict;
  };
}

/** El 99,8 % de las respuestas medidas llega antes: pasado esto conviene volver a preguntar en vez de seguir esperando. */
const QUICK_WAIT_MS = 20_000;

/**
 * Puerta a la IA para el núcleo v3: el runner arma los textos y valida la respuesta.
 * Ante una pantalla confusa un modelo puede razonar sin parar, y con la misma pregunta se cuelga igual: el segundo
 * intento del planificador va sin razonar. El de la revisión no, porque de ella depende aprobar.
 */
export function createAsk(opts: OrchestratorOptions) {
  let slow = false;
  return async (role: "planner" | "judge", system: string, user: string): Promise<Record<string, unknown>> => {
    const full = opts.llmTimeoutMs;
    const waits = slow || full <= QUICK_WAIT_MS ? [full, full] : [QUICK_WAIT_MS, QUICK_WAIT_MS, full];
    const started = Date.now();
    const answer = await callLlmJson(system + languageDirective(opts.lang), user, opts, role, undefined, waits, role === "planner" ? 2 : undefined);
    // Solo respondió con la espera larga: es un modelo lento, no una demora suelta.
    if (Date.now() - started > 2 * QUICK_WAIT_MS) slow = true;
    return answer;
  };
}
