import type { Step } from "../../../../packages/runner/src/schema.js";
import type { MessageKey } from "../i18n/en";

/**
 * Etiqueta de un campo editable. `key` cuando se derivó del `type` del input
 * (texto nuestro ⇒ traducible); `text` cuando salió del selector
 * (aria-label/placeholder/name/id de la app del usuario ⇒ NO traducible).
 */
export type FieldLabel = { key: MessageKey } | { text: string };

/** Campo `fill` editable derivado de un run ya ejecutado, listo para el modal "Cambiar datos". */
export type EditableFillField = {
  /** Posición del step dentro de `rerunnableSteps` — clave determinista para overridear. */
  replayIndex: number;
  /** Etiqueta legible derivada del selector — se resuelve con `t()` en el render. */
  label: FieldLabel;
  sensitive: boolean;
  /** Solo presente cuando el campo NO es sensible (nunca se expone un valor previo sensible). */
  currentValue?: string;
};

/** Misma regla que usa el runner (pipeline.ts) para decidir si un selector es sensible. */
const SENSITIVE_SELECTOR_RE = /pass|password|secret|token|api[_-]?key/i;

const ARIA_LABEL_RE = /\[aria-label=["']([^"']+)["']\]/i;
const PLACEHOLDER_RE = /\[placeholder=["']([^"']+)["']\]/i;
const NAME_RE = /\[name=["']([^"']+)["']\]/i;
const ID_RE = /#([A-Za-z0-9_-]+)/;
const TYPE_RE = /input\[type=["']?([a-z]+)["']?\]|\[type=["']?([a-z]+)["']?\]/i;

/** Keys i18n por `input[type]` — el texto vive en i18n, se resuelve en el render. */
const TYPE_LABEL_KEYS: Record<string, MessageKey> = {
  email: "field.email",
  tel: "field.tel",
  password: "field.password",
  text: "field.text",
  number: "field.number",
  search: "field.search",
  url: "field.url",
  date: "field.date",
};

const MAX_LABEL_LENGTH = 40;

function humanize(raw: string): string {
  const spaced = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return raw;
  return spaced
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(" ");
}

function truncateSelector(selector: string, max = MAX_LABEL_LENGTH): string {
  return selector.length > max ? `${selector.slice(0, max - 1)}…` : selector;
}

/**
 * Deriva una etiqueta legible parseando el selector CSS del step (no hay atributos
 * aria/placeholder estructurados en los eventos persistidos — ver ADR-2 del diseño).
 * Prioridad: aria-label > placeholder > name > #id > input[type] > selector crudo truncado.
 */
function deriveFieldLabel(selector: string): FieldLabel {
  const ariaMatch = ARIA_LABEL_RE.exec(selector);
  if (ariaMatch?.[1]) return { text: ariaMatch[1] };

  const placeholderMatch = PLACEHOLDER_RE.exec(selector);
  if (placeholderMatch?.[1]) return { text: placeholderMatch[1] };

  const nameMatch = NAME_RE.exec(selector);
  if (nameMatch?.[1]) return { text: humanize(nameMatch[1]) };

  const idMatch = ID_RE.exec(selector);
  if (idMatch?.[1]) return { text: humanize(idMatch[1]) };

  const typeMatch = TYPE_RE.exec(selector);
  const type = (typeMatch?.[1] ?? typeMatch?.[2])?.toLowerCase();
  const typeKey = type ? TYPE_LABEL_KEYS[type] : undefined;
  if (typeKey) return { key: typeKey };

  return { text: truncateSelector(selector) };
}

/**
 * Un step `fill` es sensible cuando su valor ya fue redactado por el runner
 * (`redactStepForEvent`, señal autoritativa) o cuando su selector matchea la
 * misma heurística que usa el runner para detectar passwords/secrets/tokens.
 */
function isSensitiveFillStep(step: Extract<Step, { action: "fill" }>): boolean {
  return step.value === "[REDACTED]" || SENSITIVE_SELECTOR_RE.test(step.selector);
}

/** Extrae los campos `fill` editables de los steps reconstruidos de un run ya ejecutado. */
export function deriveEditableFillFields(rerunnableSteps: Step[]): EditableFillField[] {
  const fields: EditableFillField[] = [];
  rerunnableSteps.forEach((step, index) => {
    if (step.action !== "fill") return;
    const sensitive = isSensitiveFillStep(step);
    fields.push({
      replayIndex: index,
      label: deriveFieldLabel(step.selector),
      sensitive,
      ...(sensitive ? {} : { currentValue: step.value }),
    });
  });
  return fields;
}

function getInitialGotoFromBaseUrl(baseUrl: string): string {
  try {
    const parsed = new URL(baseUrl);
    const path = parsed.pathname && parsed.pathname !== "" ? parsed.pathname : "/";
    return `${path}${parsed.search}${parsed.hash}`;
  } catch {
    return "/";
  }
}

/**
 * Reconstruye la secuencia de steps para el replay literal ("Cambiar datos"),
 * reemplazando solo el `value` de los `fill` overrideados. Garantiza que la
 * secuencia sea autocontenida anteponiendo un `goto` inicial si falta.
 */
export function buildOverriddenSteps(
  rerunnableSteps: Step[],
  overrides: Record<number, string>,
  baseUrl: string,
): Step[] {
  const overridden = rerunnableSteps.map((step, index) => {
    if (step.action !== "fill") return step;
    const overrideValue = overrides[index];
    if (overrideValue === undefined) return step;
    return { ...step, value: overrideValue };
  });

  if (overridden.length > 0 && overridden[0]?.action === "goto") {
    return overridden;
  }

  const firstGoto: Step = { action: "goto", url: getInitialGotoFromBaseUrl(baseUrl) };
  return [firstGoto, ...overridden];
}

/** Appendea una instrucción adicional al goal existente ("Añadir instrucciones"). */
export function appendInstructionsToGoal(baseGoal: string, extra: string): string {
  const trimmed = extra.trim();
  return trimmed ? `${baseGoal}\n\nInstrucción adicional: ${trimmed}` : baseGoal;
}

/** Datos con los que se abre el formulario de una nueva corrida asistida. */
export type RunDraft = {
  goal: string;
  startUrl: string;
  projectId: string;
  victory?: { textIncludes?: string[]; selectorVisible?: string[]; urlIncludes?: string[]; mustAll?: boolean };
};

/** El núcleo v3 repite desde el objetivo, no desde una lista de pasos con selectores. */
export function ranOnCoreV3(events: ReadonlyArray<{ type: string; payload: unknown }>): boolean {
  return events.some((e) => e.type === "run_end" && (e.payload as { engine?: unknown } | null)?.engine === "v3");
}

/** Los pasos tal como llegaron en un plan ya escrito (MCP). Vacío si la corrida no salió de uno. */
export function writtenPlanOf(events: ReadonlyArray<{ type: string; payload: unknown; stepIndex?: number }>): Step[] {
  const chunk = events.find((e) => e.type === "plan_chunk" && (e.payload as { written?: unknown } | null)?.written === true);
  const steps = (chunk?.payload as { steps?: unknown } | undefined)?.steps;
  if (!Array.isArray(steps)) return [];
  // El plan se guarda antes de saber qué campos son contraseñas; el paso ya hecho sí lo sabe.
  const done = new Map<number, Step>();
  for (const e of events) {
    const step = (e.payload as { step?: Step } | null)?.step;
    if ((e.type === "step_success" || e.type === "step_failure") && e.stepIndex !== undefined && step) done.set(e.stepIndex, step);
  }
  return (steps as Array<Step & { description?: string }>).map(({ description: _description, ...raw }, i) => {
    const step = raw as Step;
    const real = done.get(i);
    return step.action === "fill" && real?.action === "fill" && real.selector === step.selector ? { ...step, value: real.value } : step;
  });
}

/** Las contraseñas se guardan tapadas: para repetir, la persona tiene que volver a escribirlas. */
export function hasHiddenValue(goal: string): boolean {
  return /\[REDACTED\]|\[oculto\]|… \(recortado: /.test(goal);
}
