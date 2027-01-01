import { mkdir } from "node:fs/promises";
import path from "node:path";
import { chromium, type Browser, type BrowserContext, type Route, type Video } from "playwright";
import { AiProviderError } from "../assist/ai-provider-error.js";
import type { AssistedRunResult } from "../assist/pipeline.js";
import { describeTypedValue, redactOrTruncateText, redactSecretValues } from "../assist/redaction.js";
import type { AssistedRunInput, AssistEvent, AssistEventType, Verdict } from "../assist/types.js";
import type { Step } from "../schema.js";
import type { StepOutcome } from "../run.js";
import { Actor, linesOf, nextPageControl, screenKey, type CoreStep, type StepResult } from "./act.js";
import { sameSite } from "./network.js";
import { buildExpectPrompt, buildPlannerPrompt, buildReviewerPrompt, describeStep, EXPECT_SYSTEM_PROMPT, hidesValue, isSensitive, mergeExpect, PLANNER_SYSTEM_PROMPT, readExpect, readPlan, readReview, REVIEWER_SYSTEM_PROMPT, type Plan, type Review } from "./plan.js";
import { buildRecipe, inGoal, toCoreStep, type Recipe } from "./recipe.js";
import { describeScreen, findControl, plain, type Control, type Screen } from "./screen.js";
import { compareFields, editedRecords, rowAfter, type Edited, type Reopened } from "./reopen.js";
import { checkExpectations, extras, fieldsOf, isHollow, rowStillOld, stillOld, suggestions, leftItsList, unpicked, vanished, redone, checkValues, decode, describeChange, diffViews, neighbours, readView, sameAsBefore, sentAgain, sentValues, shows, viewFromScreen, viewKey, viewTexts, type Change, type Expectation, type Glimpse, type ValueCheck, type View } from "./verify.js";

export type AskRole = "planner" | "judge";
export type CoreDeps = {
  /**
   * Única puerta a la IA. Devuelve el JSON de la respuesta, o vacío si no se entendió.
   * Sin ella solo se puede ejecutar un plan escrito: se siguen los pasos y se comprueban los datos.
   */
  ask?: (role: AskRole, system: string, user: string) => Promise<Record<string, unknown>>;
  log?: (message: string, details?: Record<string, unknown>) => void;
};
export type CoreOptions = { signal?: AbortSignal; maxAiCalls?: number; maxSteps?: number; /** Corrida aprobada antes con este mismo objetivo: se repite sin pedir un plan. */ recipe?: Recipe };
export type CoreRunResult = AssistedRunResult & {
  /** Solo si se aprobó y se puede repetir sin volver a planear. */
  recipe?: Recipe;
  /** `partial`: la app cambió y hubo que planear desde el paso que falló. */
  replay?: "complete" | "partial";
};

const DEFAULT_MAX_AI_CALLS = 20;
const DEFAULT_MAX_STEPS = 80;

/** Un selector legible para la línea de tiempo y para exportar la prueba. El motor no lo usa. */
function selectorOf(control: Control | undefined, name: string): string {
  if (control?.testId) return `[data-testid=${JSON.stringify(control.testId)}]`;
  const role = { button: "button", link: "link", field: "textbox", select: "combobox", check: "checkbox", radio: "radio", file: "button" }[control?.kind ?? "button"];
  return `role=${role}[name=${JSON.stringify(control?.name ?? name)}]`;
}
/** El control de un paso todavía no ejecutado, si ya está en pantalla. Sirve para saber si su valor es secreto. */
function controlFor(step: CoreStep, screen: Screen): Control | undefined {
  if (!("target" in step)) return undefined;
  const match = findControl(screen, step.target);
  return "control" in match ? match.control : undefined;
}
/** Un campo que todavía no se ve podría ser una contraseña: hasta saberlo, su valor no se informa. */
const hides = (step: CoreStep, screen: Screen): boolean => {
  const control = controlFor(step, screen);
  return isSensitive(step, control) || (!control && step.do === "fill");
};
function toStep(step: CoreStep, control?: Control, hide = control?.secret === true): Step {
  if (step.do === "press") return { action: "press", key: step.key };
  if (step.do === "open") return { action: "goto", url: step.path };
  if (step.do === "see") return { action: "waitForSelector", selector: step.selector, timeoutMs: step.timeoutMs };
  if (step.do === "unsupported") return step.written;
  const selector = step.target.selector ?? selectorOf(control, step.target.name);
  if (step.do === "fill") return { action: "fill", selector, value: hide ? "[oculto]" : describeTypedValue(step.target.name, step.value) };
  if (step.do === "choose") return { action: "selectOption", selector, value: step.values ?? step.value };
  return { action: step.do, selector };
}

class Stopped extends Error {}

const SEE_MS = 10_000;
/** Un paso del plan que escribió otra herramienta (submit_plan), sin cambiarle nada. */
function fromWritten(step: Step, defaultMs: number): CoreStep {
  const at = (selector: string) => ({ name: selector, selector });
  switch (step.action) {
    case "goto": return { do: "open", path: /^(https?:|\/)/i.test(step.url) ? step.url : `/${step.url}` };
    case "press": return { do: "press", key: step.key };
    case "fill": return { do: "fill", target: at(step.selector), value: step.value };
    case "selectOption": return { do: "choose", target: at(step.selector), value: [step.value].flat().join(", "), ...(Array.isArray(step.value) ? { values: step.value } : {}) };
    case "waitForSelector": return { do: "see", selector: step.selector, timeoutMs: step.timeoutMs ?? Math.min(defaultMs, SEE_MS) };
    case "snapshot": return { do: "see", selector: "body", timeoutMs: SEE_MS };
    case "setInputFiles": return { do: "unsupported", what: `subir archivos en ${step.selector}`, written: step };
    default: return { do: step.action, target: at(step.selector) };
  }
}
/** El texto de un selector que pide solo un texto, en cualquier parte: `text=Guardado`. Si además dice dónde, verlo en otro lado no alcanza. */
const textIn = (selector: string): string | undefined => /^text=["']?([^"'>]+)["']?$/i.exec(selector)?.[1];

/**
 * Ejecuta un objetivo. El código lee, actúa, espera y compara los datos; la IA
 * traduce el objetivo a pasos y da la revisión final (ver odd/tasks/ghostly-v3-core.md).
 */
export async function runCoreFlow(input: AssistedRunInput, deps: CoreDeps, opts: CoreOptions = {}): Promise<CoreRunResult> {
  const goal = input.assist?.goal;
  if (!goal) throw new Error("runCoreFlow requiere input.assist.goal");
  const started = Date.now();
  const maxMs = input.assist?.maxLoopMs ?? 300_000;
  const written = input.assist?.isFullPlan ? input.steps.map((s) => fromWritten(s, input.defaultTimeoutMs)) : undefined;
  if (!deps.ask && !written) throw new Error("runCoreFlow necesita la IA, salvo con un plan escrito");
  const maxAiCalls = deps.ask ? opts.maxAiCalls ?? DEFAULT_MAX_AI_CALLS : 0;
  const maxSteps = opts.maxSteps ?? DEFAULT_MAX_STEPS;
  const events: AssistEvent[] = [];
  const outcomes: StepOutcome[] = [];
  const results: StepResult[] = [];
  const aiCalls: Record<AskRole, number> = { planner: 0, judge: 0 };
  let seq = 0;
  /** Claves que se escribieron: una comprobación puede nombrarlas aunque el paso las haya ocultado. */
  const hidden = new Set<string>();
  const scrub = <T>(value: T): T => {
    // Un valor corto puede ser parte de otro texto: se tapa como palabra suelta, y uno de una o dos letras solo donde se lo cita.
    if (typeof value === "string") return [...hidden].sort((a, b) => b.length - a.length).reduce<string>((text, h) => (h.length < 3 ? text.replaceAll(`"${h}"`, '"[oculto]"') : h.length < 4 ? text.replace(new RegExp(`(?<![\\p{L}\\d])${h.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\d])`, "gu"), "[oculto]") : text.replaceAll(h, "[oculto]")), value) as T;
    if (Array.isArray(value)) return value.map(scrub) as T;
    return value !== null && typeof value === "object" ? (Object.fromEntries(Object.entries(value).map(([k, v]) => [k, typeof v === "string" ? scrubField(k, v) : scrub(v)])) as T) : value;
  };
  /** Una ruta de archivo, un selector o el sitio de una dirección dejan de servir si se les cambia una palabra que coincide con la clave. */
  const scrubField = (key: string, text: string): string => {
    if (/Path$/.test(key)) return text;
    if (key === "selector" && [...hidden].every((h) => /^\p{L}*$/u.test(h) || !text.includes(h))) return text;
    const site = /^https?:\/\/[^/?#]+/.exec(text)?.[0] ?? "";
    return site + scrub(text.slice(site.length));
  };
  const conceal = (step: CoreStep, control?: Control) => {
    if ("value" in step && step.value.trim() !== "" && isSensitive(step, control)) hidden.add(step.value);
  };
  const emit = (type: AssistEventType, plain: Record<string, unknown>, stepIndex?: number) => {
    const payload = hidden.size > 0 ? scrub(plain) : plain;
    events.push({ seq: seq++, type, at: new Date().toISOString(), ...(stepIndex !== undefined ? { stepIndex } : {}), payload });
    deps.log?.(`assist/${type}`, { stepIndex, ...payload });
  };
  const checkpoint = () => {
    if (opts.signal?.aborted) throw new Error("run cancelado por el usuario");
  };
  const ask = (role: AskRole, system: string, user: string) => {
    checkpoint();
    if (!deps.ask) throw new Stopped("ai-calls-exhausted");
    aiCalls[role] += 1;
    return deps.ask(role, system, user);
  };
  const callsLeft = () => maxAiCalls - aiCalls.planner - aiCalls.judge;

  const artifactsDir = input.captureScreenshotAfterEachStep || input.recordVideoOnFailure ? path.join(input.artifactsDir, `run-${started}`) : undefined;
  if (artifactsDir) await mkdir(artifactsDir, { recursive: true });
  const browser: Browser = await chromium.launch({ headless: input.headless });
  let context: BrowserContext | undefined;
  let video: Video | null = null;
  let videoPath: string | undefined;
  const onAbort = () => void browser.close().catch(() => undefined);
  opts.signal?.addEventListener("abort", onAbort, { once: true });

  let verdict: Verdict = "inconclusive";
  let reason = "";
  let stopReason = "completed";
  let recipe: Recipe | undefined;
  let replay: CoreRunResult["replay"];

  try {
    const open = async (video?: { dir: string }) => (context = await browser.newContext(video ? { recordVideo: video } : undefined)).newPage();
    // El video es un extra: si la máquina no puede grabar (falta ffmpeg), la prueba se hace igual.
    const page = input.recordVideoOnFailure && artifactsDir ? await open({ dir: artifactsDir }).catch(() => context?.close().then(() => open()) ?? open()) : await open();
    const ctx = page.context();
    video = page.video();
    page.setDefaultTimeout(input.defaultTimeoutMs);
    const actor = new Actor(page, { baseUrl: input.baseUrl });
    await page.goto(input.baseUrl, { waitUntil: "domcontentloaded", timeout: input.defaultTimeoutMs });

    // Datos de cada pantalla antes de tocar nada, leídos en otra pestaña mientras se sigue trabajando.
    const before = new Map<string, { url: string; view: Promise<View | undefined> }>();
    const remember = (screen: Screen) => {
      const key = viewKey(screen.url);
      if (before.has(key) || !sameSite(screen.url, input.baseUrl)) return;
      const seen = viewFromScreen(screen, nextPageControl(screen, new Set(["1"])) !== undefined);
      before.set(key, { url: screen.url, view: readView(ctx, screen.url, input.baseUrl).then((v) => v ?? seen) });
    };
    const baselines = () => Promise.all(Array.from(before.values(), (b) => b.view));

    let screen = await actor.look();
    remember(screen);
    emit("recon", { url: screen.url, title: screen.title, nodeCount: screen.controls.length, treeMarkdown: describeScreen(screen) });

    let expect: Expectation[] = [];
    let blocked = "";
    const asked = new Set<string>();
    const warned = new Set<string>();
    const refused = new Set<string>();
    const walked = new Set<string>();
    let nudged = false;
    /** Por pantalla, los controles que ya hicieron dar una vuelta: no se vuelven a ofrecer hasta que se guarde algo. */
    const loops = new Map<string, Set<string>>();
    /** Cuántas veces se hizo cada ida a otra página, y adónde llevó. Volver una vez para probar otro camino es normal. */
    const trips = new Map<string, { page: string; how: string; to: string; times: number }>();

    /** La lista completa de la pantalla actual, con todas sus páginas. Después de un envío se vuelve a leer. */
    const fresh = new Map<string, Promise<View | undefined>>();
    let changed = false;
    /** Relecturas a mitad de camino: muestran las filas que están en otras páginas de la lista. */
    const glimpses: Glimpse[] = [];
    const latest = () => {
      const key = viewKey(screen.url);
      const first = before.get(key);
      if (!changed || !first) return first?.view;
      if (!fresh.has(key)) {
        const at = results.length - 1;
        fresh.set(key, readView(ctx, first.url, input.baseUrl).then((v) => (v && glimpses.push({ at, url: v.url, lists: v.lists }), v)));
      }
      return fresh.get(key);
    };

    /** `spent`: controles que ya llevaron a dar una vuelta. No se le ofrecen a la IA, porque explicárselo no alcanza. */
    const plan = async (why: string, spent = new Set<string>()): Promise<Plan> => {
      const tired = loops.get(viewKey(screen.url));
      const offered = { ...screen, controls: screen.controls.filter((c) => !spent.has(plain(c.name)) && !tired?.has(plain(c.name))) };
      const tried = [...trips.values()].filter((t) => t.page === viewKey(screen.url)).map((t) => `${t.how} (llevó a ${t.to})`);
      if (tried.length > 0) why = `${why} Desde esta pantalla ya probaste: ${tried.join("; ")}. Si no sirvió, probá otro camino.`;
      let note = why + guide;
      const here = new Set(screen.lists.flatMap((l) => l.rows.map((r) => r.cells.join("|"))));
      const paged = nextPageControl(screen, new Set(["1"])) !== undefined;
      const known = paged ? await latest() : undefined;
      const otherPages = paged ? (known?.lists.flatMap((l) => l.rows) ?? []).filter((r) => !here.has(r.join("|"))).slice(0, 150).map((r) => r.filter(Boolean).join(" | ")) : [];
      for (let attempt = 0; attempt < 3; attempt += 1) {
        // La última consulta queda reservada para la revisión final.
        if (callsLeft() <= 1) throw new Stopped("ai-calls-exhausted");
        const raw = await ask("planner", PLANNER_SYSTEM_PROMPT, buildPlannerPrompt({ goal, screen: offered, otherPages, results, reason: note }));
        const read = readPlan(raw, screen);
        const again = "plan" in read ? read.plan.steps.find((s) => "target" in s && spent.has(plain(s.target.name))) : undefined;
        if ("plan" in read && !again) return read.plan;
        // Una respuesta vacía se vuelve a pedir; insistir con lo mismo, una sola vez.
        if (again && attempt > 0) break;
        note = `${why}${guide} Tu respuesta anterior no se pudo usar: ${"error" in read ? read.error : `${again ? describeStep(again, true) : ""} ya se probó y no avanza`}.`;
      }
      throw new Stopped("plan-unusable");
    };

    const execute = async (step: CoreStep): Promise<StepResult> => {
      checkpoint();
      if (Date.now() - started > maxMs) throw new Stopped("time-exhausted");
      if (results.length >= maxSteps) throw new Stopped("steps-exhausted");
      if (step.do === "click" || step.do === "press") await baselines();
      const index = results.length;
      const planned = controlFor(step, screen);
      conceal(step, planned);
      emit("step_start", { step: toStep(step, planned, hides(step, screen)), description: describeStep(step, hides(step, screen)) }, index);
      const result = await actor.perform(step);
      results.push(result);
      conceal(result.step, result.control);
      if (result.sent.length > 0) {
        changed = true;
        fresh.clear();
        walked.clear();
        loops.clear();
        trips.clear();
      }
      screen = result.after;
      remember(screen);
      let screenshotPath: string | undefined;
      if (input.captureScreenshotAfterEachStep && artifactsDir) {
        screenshotPath = path.join(artifactsDir, `step-${index}-${result.status}.png`);
        await actor.page.screenshot({ path: screenshotPath, fullPage: true }).catch(() => (screenshotPath = undefined));
      }
      const ok = result.status === "done";
      const shown = toStep(step, result.control, hidesValue(result));
      outcomes.push({ index, action: shown.action, ok, ...(ok ? {} : { error: scrub(result.detail) }), ...(screenshotPath ? { screenshotPath } : {}) });
      const description = describeStep(step, hidesValue(result));
      emit(ok ? "step_success" : "step_failure", { step: shown, description, ...(ok ? {} : { error: result.detail, status: result.status }), ...(screenshotPath ? { screenshotPath } : {}) }, index);
      return result;
    };

    const attemptOf = (r: StepResult) => JSON.stringify([r.step, r.before.controls.map((c) => [c.name, c.value])]);
    const explain = (r: StepResult) =>
      `El paso "${describeStep(r.step, hidesValue(r))}" no funcionó: ${r.detail}.${r.status === "disabled" ? " Puede ser de otra parte de la pantalla, o faltar un dato. Si el cambio no tiene su propio botón, se guarda con la tecla Enter justo después de completar el campo." : ""}${r.appeared.length > 0 ? ` La pantalla mostró: ${r.appeared.slice(0, 4).join(" / ")}.` : ""} Los pasos siguientes no se hicieron. Seguí desde la pantalla actual.`;

    /** Repite la corrida guardada. Si un paso ya no se puede hacer, devuelve ese paso. */
    const repeat = async (saved: Recipe): Promise<StepResult | undefined> => {
      const steps = saved.steps.map((s) => toCoreStep(goal, s));
      emit("plan_chunk", { steps: steps.map((s) => ({ ...toStep(s, undefined, "secret" in s), description: describeStep(s) })), hasMore: false, reason: "Se repite una corrida aprobada, sin pedir otro plan.", replay: true });
      for (const step of steps) {
        const result = await execute(step);
        if (result.status !== "done") return result;
      }
      return undefined;
    };

    /** Lo que el plan escrito esperaba ver y no apareció. */
    const unmet: string[] = [];
    /** Clics escritos que no hicieron nada: puede ser una pestaña ya abierta o un botón roto. */
    const idle: string[] = [];
    /** Pasos del plan escrito que ya no se pudieron hacer. */
    const broken: string[] = [];
    let followed = false;
    /** Lo que faltaba del plan escrito. Va solo a la IA: puede traer datos que los eventos no muestran. */
    let guide = "";
    /** Sigue el plan escrito tal como está. Devuelve por qué hay que seguir de otra forma, o nada si se hizo entero. */
    const follow = async (steps: CoreStep[]): Promise<string | undefined> => {
      emit("plan_chunk", { steps: steps.map((s) => ({ ...toStep(s, undefined, hides(s, screen)), description: describeStep(s, hides(s, screen)) })), hasMore: false, reason: "Plan escrito: se siguen sus pasos.", written: true });
      for (const [i, step] of steps.entries()) {
        const next = steps[i + 1];
        if (next?.do === "see") actor.watchFor(next.selector, next.timeoutMs);
        const result = await execute(step);
        if (result.status === "done") continue;
        if (result.status === "app-error") throw new Stopped("app-error");
        if (step.do === "see") {
          const text = textIn(step.selector)?.toLowerCase();
          // Un aviso que ya se fue cuenta si salió con el paso anterior; uno de antes, no.
          const read = [...results.slice(-2).flatMap((r) => r.appeared), ...linesOf(screen)];
          if (!text || !read.some((t) => t.toLowerCase().includes(text))) unmet.push(step.selector);
          continue;
        }
        // Un clic que no cambia nada (una pestaña ya abierta) no impide seguir con lo que está escrito, pero se informa.
        if (result.status === "no-effect" && step.do === "click" && next) {
          idle.push(`paso ${i + 1}, ${describeStep(result.step, hidesValue(result))}: ${result.detail}`);
          continue;
        }
        if (result.status === "rejected") refused.add(attemptOf(result));
        broken.push(`paso ${i + 1}, ${describeStep(result.step, hidesValue(result))}: ${result.detail}`);
        const rest = steps.slice(i).map((s) => describeStep(s, isSecret(s)));
        guide = ` Había un plan escrito y desde ahí faltaba: ${rest.join("; ")}. Hacé lo que falte de eso con los controles de esta pantalla, sin agregar nada que el objetivo no pida.`;
        return explain(result);
      }
      return undefined;
    };

    /** Planea y ejecuta hasta terminar o trabarse. Devuelve cómo terminó. */
    const work = async (firstReason: string): Promise<string> => {
      let why = firstReason;
      if (written && !followed) {
        followed = true;
        const trouble = await follow(written);
        if (!trouble) return "Se hicieron todos los pasos del plan escrito.";
        if (!deps.ask) return `El plan escrito no se pudo terminar: ${broken.join("; ")}.`;
        why = trouble;
      }
      if (opts.recipe && !replay) {
        replay = "partial";
        // El objetivo es el mismo: lo que tiene que verse al final también, aunque haya que planear una parte.
        expect = opts.recipe.expect;
        const trouble = await repeat(opts.recipe);
        if (trouble?.status === "app-error") throw new Stopped("app-error");
        if (!trouble) {
          replay = "complete";
          return "Se repitieron todos los pasos de una corrida aprobada antes.";
        }
        if (trouble.status === "rejected") refused.add(attemptOf(trouble));
        why = explain(trouble);
      }
      let spent: Set<string> | undefined;
      for (;;) {
        const next = await plan(why, spent);
        spent = undefined;
        expect = mergeExpect(expect, next.expect);
        emit("plan_chunk", { steps: next.steps.map((s) => ({ ...toStep(s, controlFor(s, screen), hides(s, screen)), description: describeStep(s, hides(s, screen)) })), hasMore: next.more, reason: why });
        if (next.blocked) {
          // La pantalla pudo terminar de cargar mientras la IA respondía: lo que dice ya no vale.
          const now = await actor.look();
          if (screenKey(now) !== screenKey(screen)) {
            screen = now;
            why = "La pantalla cambió mientras respondías: seguí con lo que falta.";
            continue;
          }
          blocked = next.blocked;
          return `La planificación dice que no se puede: ${next.blocked}`;
        }
        // Dar vueltas entre las mismas pantallas no avanza: se le avisa una vez, y a la segunda se termina.
        const walk = `${screenKey(screen)}${JSON.stringify(next.steps)}`;
        // Ir de una página a otra y volver es una vuelta aunque la página haya cambiado algún texto.
        const trip = `${screen.url} ${next.steps.map((s) => describeStep(s, false)).join(", ")}`;
        const from = screen.url;
        const how = next.steps.map((s) => describeStep(s, hides(s, screen))).join(", ");
        const signature = `${screenKey(screen)}${JSON.stringify(next.steps)}${JSON.stringify(why)}`;
        if (next.steps.length > 0 && (walked.has(walk) || (why.startsWith("Los pasos anteriores") && asked.has(signature) && !warned.has(signature)) || (trips.get(trip)?.times ?? 0) > 1)) {
          warned.add(signature);
          if (why.startsWith("Ya hiciste")) return "Se trabó: volvió a proponer un camino que no avanza.";
          // Lo mismo ya se guardó y el formulario quedó abierto, vacío: falta otro dato, no otro control.
          if (next.steps.some((s) => results.some((r) => r.status === "done" && r.sent.some((x) => (x.status ?? 500) < 400) && JSON.stringify(r.step) === JSON.stringify(s)))) {
            why = `Ya hiciste ${how} y la app lo aceptó: no lo cargues otra vez. Mirá qué otra cosa pide el objetivo y hacela; si no falta nada, respondé "steps": [] y "more": false.`;
            continue;
          }
          why = `Ya hiciste ${how} desde esta misma pantalla y volviste a ella sin avanzar: no lo repitas, eso solo abre otra página. Elegí un control distinto de ESTA pantalla: un botón de más acciones u opciones, un menú, editar u otra sección. No cierres, borres ni cambies nada que el objetivo no pida.`;
          spent = new Set(next.steps.flatMap((s) => ("target" in s ? [plain(s.target.name)] : [])));
          loops.set(viewKey(screen.url), new Set([...(loops.get(viewKey(screen.url)) ?? []), ...spent]));
          continue;
        }
        // Misma pantalla y misma respuesta: insistir no cambia nada.
        if (next.steps.length > 0 && asked.has(signature)) return `Se trabó: ${why}`;
        asked.add(signature);

        let trouble: StepResult | undefined;
        let choose = "";
        for (const [i, step] of next.steps.entries()) {
          const result = await execute(step);
          const offered = suggestions(result);
          const then = next.steps[i + 1];
          // El plan se hizo sin ver las sugerencias: si sigue de largo, puede quedar escrito algo que la app no toma.
          if (offered.length > 0 && !(then?.do === "click" && offered.some((t) => shows(t, then.target.name) || shows(then.target.name, t))) && then?.do !== "press") {
            choose = `Al ${describeStep(step, hidesValue(result))} aparecieron sugerencias: ${offered.slice(0, 5).map((t) => `"${t}"`).join(", ")}. Si es lo que pide el objetivo, elegila con un clic; si el campo es de texto libre, seguí. Los pasos siguientes no se hicieron.`;
            break;
          }
          if (result.status !== "done") {
            trouble = result;
            break;
          }
        }
        if (choose) {
          why = choose;
          continue;
        }
        if (trouble?.status === "app-error") throw new Stopped("app-error");
        if (trouble?.status === "rejected") {
          // Mismos datos, mismo rechazo: volver a probar no aporta nada nuevo.
          const attempt = attemptOf(trouble);
          if (refused.has(attempt)) return `La app rechazó dos veces el mismo envío: ${trouble.detail}.`;
          refused.add(attempt);
        }
        if (trouble) {
          why = explain(trouble);
          continue;
        }
        if (screen.url === from) walked.add(walk);
        else if (next.steps.length > 0) {
          // Las idas y vueltas entre páginas se cuentan aparte, y se avisan antes de cortar.
          asked.delete(signature);
          trips.set(trip, { page: viewKey(from), how, to: screen.title || viewKey(screen.url), times: (trips.get(trip)?.times ?? 0) + 1 });
        }
        if (!next.more) {
          // Completó un formulario y el último clic no mandó nada: el botón era otro.
          const sentAt = results.reduce((at, r, i) => (r.sent.length > 0 ? i : at), -1);
          const pending = results.slice(sentAt + 1).filter((r) => r.status === "done" && (["fill", "choose", "check", "uncheck"].includes(r.step.do) || r.control?.kind === "radio" || r.control?.kind === "check"));
          const last = results.at(-1);
          if (!nudged && pending.length > 0 && last?.step.do === "click" && viewKey(last.after.url) === viewKey((pending[0] as StepResult).before.url) && expect.some((e) => e.kind !== "present" && e.kind !== "absent")) {
            nudged = true;
            why = `Lo que se completó todavía no se envió: ${describeStep(last.step, hidesValue(last))} no mandó ningún pedido a la app. Buscá en ESTA pantalla el botón que guarda. Si la app no necesita guardar, respondé "steps": [] y "more": false.`;
            continue;
          }
          return "Se hicieron todos los pasos planeados.";
        }
        // Un formulario que se vacía para cargar otro registro se ve igual que antes de guardar.
        const saved = screen.url === from && next.steps.some((s) => s.do === "fill") && results.at(-1)?.sent.some((x) => (x.status ?? 500) < 400);
        why = `Los pasos anteriores se hicieron. ${saved ? `La app aceptó ${how}: no lo cargues otra vez. ` : ""}Esta es la pantalla nueva: seguí con lo que falta.`;
      }
    };

    const readOnly = (route: Route) => (["GET", "HEAD", "OPTIONS"].includes(route.request().method()) ? route.continue() : route.abort());
    const lookSteps = new Set<StepResult>();
    let lastLook: StepResult[] = [];
    /**
     * Hay datos que la lista no muestra, o registros que dejaron su lista (`moved`): se los busca en la app, sin poder
     * enviar nada. Devuelve lo que se vio.
     */
    const lookFor = async (missing: ValueCheck[], moved: Array<{ e: Expectation; from: Change }>, changes: Change[]) => {
      const found = new Map<ValueCheck, string>();
      const placed = new Map<Expectation, string>();
      lastLook = [];
      const home = before.get((moved[0]?.from ?? changes.find((c) => c.kind === "added" || c.kind === "modified"))?.view ?? "")?.url;
      if (missing.length + moved.length === 0 || !home) return { found, placed };
      const record = new Set(changes.flatMap((c) => (c.kind === "added" ? c.row : c.kind === "modified" ? c.to : [])).map(plain));
      const target = actor.page;
      await target.goto(home, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      screen = await actor.look();
      await target.route("**/*", readOnly);
      const collect = () => {
        const seen = viewFromScreen(screen, false);
        // El título de la página y el nombre de un enlace también son datos: la ficha puede no repetirlos en su texto.
        const lines = [...viewTexts(seen), ...screen.headings, screen.title, ...screen.controls.filter((c) => c.kind === "link").map((c) => c.name)];
        const echoed = (value: string) => shows(decode(screen.url), value);
        // El formulario de alta tiene los mismos campos, vacíos: solo se le cree al que tiene cargado este registro.
        const loaded = (field: string) => seen.fields.some((f) => f.name !== field && f.value !== "" && record.has(plain(f.value)));
        for (const v of missing) {
          const field = seen.fields.find((f) => f.name === v.field);
          if (v.mark) {
            if (field && loaded(v.field)) found.set(v, field.value);
          }
          else if (field && (shows(field.value, v.value) || loaded(v.field))) found.set(v, field.value);
          else if (!echoed(v.value) && lines.some((t) => shows(t, v.value))) found.set(v, v.value);
        }
        for (const { e } of screen.url === home ? [] : moved) {
          const row = lines.find((t) => shows(t, e.values[0] ?? ""));
          const unseen = e.values.filter((v) => !lines.some((t) => shows(t, v)));
          if (row) placed.set(e, `${row}${unseen.length > 0 ? `. Ahí no se ve ${unseen.map((u) => `"${u}"`).join(", ")}` : ""}`);
        }
      };
      const go = async (steps: CoreStep[]) => {
        for (const step of steps) {
          const result = await execute(step);
          lookSteps.add(result);
          lastLook.push(result);
          if (result.status !== "done") break;
        }
        collect();
      };
      const pending = () => found.size + placed.size < missing.length + moved.length;
      /** Enlaces que llevan a la ficha de un registro nombrado en lo esperado: se abren sin preguntarle a nadie. */
      const own = () => {
        const wanted = [...moved.map(({ e }) => e), ...(missing.length > 0 ? expect.filter((e) => e.kind === "added" || e.kind === "modified") : [])].map((e) => e.values[0] ?? "");
        const links = [screen, ...results.map((r) => r.before)].flatMap((s) => s.controls).filter((c) => c.href && sameSite(c.href, input.baseUrl));
        return new Set(wanted.flatMap((name) => links.find((c) => plain(c.name) === plain(name))?.href ?? []));
      };
      try {
        for (const href of own()) {
          await target.goto(href, { waitUntil: "domcontentloaded" }).catch(() => undefined);
          screen = await actor.look();
          collect();
        }
        if (pending() && screen.url !== home) {
          await target.goto(home, { waitUntil: "domcontentloaded" }).catch(() => undefined);
          screen = await actor.look();
        }
        if (pending() && replay === "complete" && opts.recipe && opts.recipe.look.length > 0) await go(opts.recipe.look.map((s) => toCoreStep(goal, s)));
        const list = missing.map((v) => `"${v.field}" = "${v.value}"`).join(", ");
        const gone = moved.map(({ e }) => `"${e.values[0]}"`).join(", ");
        const question = [
          "Todo lo que pide el objetivo ya se hizo.",
          moved.length > 0 ? `${gone} ya no está en esta lista: puede haber pasado a otra pestaña, filtro o estado. Abrí la que lo muestre ahora, sin cambiarlo.` : "",
          missing.length > 0 ? `Falta ver si quedó guardado ${list}, que la lista no muestra. Abrí ese registro con su control para ver el detalle o editarlo.` : "",
          'El programa lee el dato y no permite guardar nada. Solo si no hay ningún control para llegar, devolvé "steps": [] y "more": false.',
        ].filter(Boolean).join(" ");
        for (let i = 0; i < 2 && pending() && callsLeft() > 2; i += 1) {
          const next = await plan(question);
          await go(next.steps);
          if (!next.more) break;
        }
      } catch (error) {
        if (!(error instanceof Stopped)) throw error;
      } finally {
        await target.unroute("**/*", readOnly);
      }
      return { found, placed };
    };

    /**
     * Vuelve a abrir, sin poder guardar nada, los registros que se editaron en un formulario sobre la lista: es la única
     * forma de ver los datos que la lista no muestra, y los que el guardado pisó sin que nadie los toque.
     */
    const reopen = async (mine: StepResult[]) => {
      const out: Array<{ edited: Edited; result: Reopened }> = [];
      const records = editedRecords(mine).slice(-10);
      if (records.length === 0) return out;
      const target = actor.page;
      const back = target.url();
      await target.route("**/*", readOnly);
      try {
        for (const edited of records) {
          await target.goto(edited.url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
          let seen = await actor.look();
          const row = rowAfter(edited, seen);
          if (edited.row !== undefined && row === undefined) continue;
          let opened = true;
          for (const [i, step] of edited.path.entries()) {
            const again = i === 0 && row !== undefined && "target" in step && step.target ? ({ ...step, target: { kind: step.target.kind, name: step.target.name, row } } as CoreStep) : step;
            const r = await actor.perform(again);
            seen = r.after;
            if (r.status !== "done") {
              opened = false;
              break;
            }
          }
          const result = opened ? compareFields(edited, fieldsOf(seen)) : undefined;
          if (result) out.push({ edited, result });
        }
      } finally {
        await target.unroute("**/*", readOnly);
      }
      await target.goto(back, { waitUntil: "domcontentloaded" }).catch(() => undefined);
      screen = await actor.look();
      return out;
    };

    /** Campos del plan que ya se ven y son contraseñas, aunque su selector no lo diga. */
    const secretAt = new Set<string>();
    const isSecret = (s: CoreStep) => "value" in s && ((s.target.selector !== undefined && secretAt.has(s.target.selector)) || describeTypedValue(s.target.name, s.value) !== s.value);
    for (const s of written ?? []) {
      if (s.do !== "fill" || !s.target.selector) continue;
      const field = await actor.page.$(s.target.selector).catch(() => null);
      if ((await field?.getAttribute("type").catch(() => null)) === "password") secretAt.add(s.target.selector);
    }
    /** Qué datos tienen que cambiar según el objetivo. Se pregunta mientras se siguen los pasos escritos, para no sumar espera. */
    const wantedChanges = written && deps.ask
      ? ask("planner", EXPECT_SYSTEM_PROMPT, buildExpectPrompt(goal, written, screen, isSecret)).then((raw) => ({ list: readExpect(raw) }), (error: unknown) => ({ error }))
      : undefined;

    type Facts = { unseen: string[]; changes: Change[]; checks: string[]; problems: Array<{ text: string; app: boolean }>; after: View[]; /** Se ve hecho todo lo que se esperaba. */ proven: boolean };
    /** Lo que ya se había hecho y no quedó, según la revisión anterior: si hay que repetirlo, la falla no se tapa. */
    let lost: string[] = [];
    let retryFrom = 0;
    const entered = (r: StepResult, value: string) =>
      r.status === "done" && r.control?.kind !== "link" && ("value" in r.step ? plain(r.step.value ?? "") === plain(value) : "target" in r.step && r.step.target !== undefined && plain(r.step.target.name) === plain(value));
    const acceptedAfter = (at: number) => results.slice(at).some((r) => r.sent.some((s) => s.status !== undefined && s.status < 400));
    const victory = input.assist?.victory;
    /** Si un texto apareció tras algún paso o está en la pantalla. */
    const wasRead = (text: string) => [...results.flatMap((r) => r.appeared), ...linesOf(screen)].some((t) => t.toLowerCase().includes(text.toLowerCase()));
    const verify = async (): Promise<Facts> => {
      // Se mira antes de recargar nada: es la pantalla donde terminaron los pasos.
      const conditions = await Promise.all([
        ...(victory?.selectorVisible ?? []).map(async (s) => ({ text: `el elemento ${s}`, met: await actor.page.locator(s).first().isVisible().catch(() => false) })),
        ...(victory?.urlIncludes ?? []).map(async (u) => ({ text: `una dirección con "${u}"`, met: [actor.page.url(), ...results.map((r) => r.after.url)].some((x) => x.includes(u)) })),
        ...(victory?.mustAll ? victory.textIncludes ?? [] : []).map(async (t) => ({ text: `"${t}"`, met: wasRead(t) })),
      ]);
      const wanted = await wantedChanges;
      if (wanted && "error" in wanted) throw wanted.error;
      if (wanted && expect.length === 0) expect = wanted.list;
      const pairs = await Promise.all(Array.from(before, async ([key, b]) => ({ key, from: await b.view, to: await readView(ctx, b.url, input.baseUrl) })));
      /** Pantallas que antes abrían y ahora dan error. */
      const down = new Map<string, number>();
      const gone = new Set<string>();
      for (const p of pairs) {
        if (p.to || !p.from) continue;
        // La sesión puede vivir solo en la pestaña principal: se recarga ahí.
        const opened = await actor.page.goto(p.from.url, { waitUntil: "domcontentloaded" }).catch(() => undefined);
        // Cambiar solo el "#" no vuelve a pedir la página: se abre bien y no hay respuesta. Recargar sí la pide.
        const response = opened === null ? await actor.page.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined) : opened;
        const seen = await actor.look();
        // Que una ficha ya no exista es un dato (se la borró); un error o una pantalla que no abre, no.
        if (!response || (response.status() >= 400 && ![404, 410].includes(response.status()))) {
          if (response && response.status() >= 500) down.set(p.key, response.status());
          continue;
        }
        if (response.status() >= 400) gone.add(p.key);
        if (viewKey(seen.url) === p.key) p.to = viewFromScreen(seen, nextPageControl(seen, new Set(["1"])) !== undefined);
      }
      /** Se borró lo único que tenía la lista: que la pantalla quede casi vacía es lo correcto. */
      const wasAsked = (row: string[]) => expect.some((e) => e.kind === "removed" && e.values.some((x) => shows(row.join(" | "), x))) || results.some((r) => r.control?.row !== undefined && shows(r.control.row, row.find(Boolean) ?? ""));
      const onlyAsked = (v: View) => v.lists.flatMap((l) => l.rows).every(wasAsked);
      /** Se borró algo y de la lista no quedó ni lo que nadie pidió borrar: no prueba nada. */
      const gutted = (p: (typeof pairs)[number]) => p.from && p.to && p.to.lists.length === 0 && p.from.lists.some((l) => l.rows.length > 0 && l.rows.every((row) => wasAsked(row) || !viewTexts(p.to as View).concat(p.to?.names ?? []).some((t) => shows(t, row.find(Boolean) ?? "")))) && !onlyAsked(p.from);
      const hollow = () => pairs.filter((p) => p.from && p.to && isHollow(p.from, p.to));
      for (let i = 0; i < 3 && hollow().length > 0; i += 1) {
        await actor.page.waitForTimeout(700);
        await Promise.all(hollow().map(async (p) => (p.to = (await readView(ctx, (p.from as View).url, input.baseUrl)) ?? p.to)));
      }
      const after = pairs.flatMap((p) => (p.to ? [p.to] : []));
      const changes = pairs.flatMap((p) => (p.from && p.to ? diffViews(p.from, p.to) : []));
      const checks: string[] = [];
      const problems: Facts["problems"] = [];
      const bad = (text: string, app: boolean) => {
        checks.push(`MAL: ${text}`);
        problems.push({ text, app });
      };
      const mine = results.filter((r) => !lookSteps.has(r));
      const sent = sentValues(mine);
      for (const { edited, result } of await reopen(mine)) {
        for (const f of result.lost) bad(`al abrir "${result.to.find((v) => v) ?? ""}" después de guardar, "${f.name}" dice "${f.now}" y antes decía "${f.was}"; nadie lo cambió`, true);
        const listed = changes.some((c) => c.kind === "modified" && edited.fields.every((f) => !f.typed || shows(c.to.join(" | "), f.typed)));
        if ((!listed || result.lost.length > 0) && result.to.some((v, i) => v !== result.from[i])) changes.push({ kind: "modified", view: `${viewKey(edited.url)}, al abrir el registro`, columns: result.columns, from: result.from, to: result.to });
      }
      const values = checkValues(sent, changes, after, mine);
      for (const { first, kept } of sentAgain(sent)) bad(`se envió "${first.field}" = "${first.value}", ${kept ? `la app guardó "${kept}"` : "la app no lo guardó"} y hubo que corregirlo con otro envío`, true);
      const seen = [...results.flatMap((r, at): Glimpse[] => [{ at: at - 1, url: r.before.url, lists: r.before.lists.map((l) => ({ rows: l.rows.map((x) => x.cells) })) }, { at, url: r.after.url, lists: r.after.lists.map((l) => ({ rows: l.rows.map((x) => x.cells) })) }]), ...glimpses];
      for (const name of redone(sent, seen, changes, results)) {
        if (!expect.some((e) => e.kind === "removed" && e.values.some((v) => shows(name, v)))) bad(`"${name}" no quedó bien con un solo envío: quedó repetido o desapareció, y hubo que borrarlo o cargarlo otra vez`, true);
      }
      const expected = checkExpectations(expect, changes, after, screen, values.map((v) => v.value));
      // "Crear otra" dice cómo seguir cargando, no es un dato del registro.
      const asked = (v: ValueCheck) => (v.mark ? !/\b(another|otr[oa])\b/.test(plain(v.field)) && plain(v.field).split(" ").some((w) => w.length > 3 && inGoal(goal, w)) : inGoal(goal, v.value));
      for (const { sent: s, was, row } of rowStillOld(mine, sent, pairs)) bad(`se eligió "${s.value}" en lugar de "${was}" y, al recargar, "${row}" sigue diciendo "${was}"`, true);
      for (const { sent: s, heading } of stillOld(sent, pairs)) bad(`se envió "${s.field}" = "${s.value}" y, al recargar, el título sigue diciendo "${heading}"`, true);
      for (const value of lost) {
        const again = mine.find((r) => results.indexOf(r) >= retryFrom && entered(r, value));
        if (again) bad(`se puso "${value}", la app aceptó el envío y no quedó; hubo que ponerlo otra vez`, "value" in again.step);
      }
      for (const selector of unmet) bad(`el plan esperaba ver ${selector} y no apareció`, false);
      for (const step of idle) checks.push(`REVISAR: ${step}`);
      for (const { text, met } of conditions) {
        if (met) checks.push(`BIEN: se vio ${text}`);
        // Solo frena si se pidió que se cumplan todas: suelen ser avisos que ya se fueron.
        else if (victory?.mustAll) bad(`tenía que verse ${text} y no se vio`, false);
        else checks.push(`REVISAR: se esperaba ver ${text} y no se vio`);
      }
      const proven = expected.length > 0 && expected.every((e) => e.result === "met");
      // Se guardó lo mismo que ya había: que nada cambie es lo correcto.
      const already = changes.length === 0 && sameAsBefore(mine, values);
      const moved = expected.flatMap((e) => {
        const from = leftItsList(e, changes);
        return from ? [{ e, from }] : [];
      });
      const { found: shown, placed } = await lookFor(values.filter((v) => v.result === "not-shown" && v.delivered && !(v.mark && proven && !asked(v))), moved, changes);
      // Elegir "Borrar" en una lista de acciones no es un dato: si solo había que quitar algo y se quitó, no hay dónde verlo.
      const onlyGone = expected.length > 0 && proven && expect.every((x) => x.kind === "removed") && changes.every((c) => c.kind === "removed" || c.kind === "text");
      for (const v of values) {
        const opened = shown.get(v);
        if (opened !== undefined) {
          if (shows(opened, v.value)) checks.push(`BIEN: "${v.field}" quedó con "${v.value}" (visto al abrir el registro)`);
          else bad(`se envió "${v.field}" = "${v.value}" y al abrir el registro dice "${opened}"`, true);
          continue;
        }
        if (v.result === "found") checks.push(`BIEN: "${v.field}" quedó con "${v.value}"`);
        else if (v.result === "replaced") checks.push(`SIN COMPROBAR: "${v.field}" se envió con "${v.value}"${v.seen ? ` y ahora muestra "${v.seen}"` : ""}; hubo otro envío después`);
        else if (v.result === "altered") bad(`se envió "${v.field}" = "${v.value}" y la app muestra "${(v.seen ?? "").slice(0, 200)}": se parece, pero no es lo mismo`, false);
        else if (v.result === "flipped") {
          // Un gasto de 50 se muestra -50: si está bien lo dice la revisión final, y sin ella no se aprueba.
          const text = `se envió "${v.field}" = "${v.value}" y la app muestra "${(v.seen ?? "").slice(0, 200)}", con otro signo`;
          checks.push(`REVISAR: ${text}`);
          if (!deps.ask) problems.push({ text, app: false });
        }
        else if (v.result === "different") bad(`se envió "${v.field}" = "${v.value}" y la app muestra "${v.seen}"`, true);
        // Un color o un código que el objetivo no menciona no decide si se cumplió.
        else if (v.delivered && proven && (!asked(v) || onlyGone)) checks.push(`REVISAR: "${v.field}" = "${v.value}" se envió${onlyGone ? "" : " sin que el objetivo lo pida"}, y ninguna pantalla recorrida lo muestra`);
        else if (v.delivered) {
          checks.push(`SIN COMPROBAR: "${v.field}" = "${v.value}" se envió y la app lo aceptó, pero ninguna pantalla recorrida lo muestra`);
          problems.push({ text: `no se pudo comprobar "${v.field}" = "${v.value}": ninguna pantalla recorrida lo muestra`, app: false });
        }
        else bad(`"${v.field}" = "${v.value}" no quedó en ninguna pantalla`, true);
      }
      for (const check of expected) {
        const { result, unseen, ...e } = check;
        const now = placed.get(check);
        const label = { added: "se agrega", removed: "se quita", modified: "se modifica", present: "se ve", absent: "no está" }[e.kind];
        const text = `${label}: ${e.values.join(", ")}`;
        if (result === "met") checks.push(`BIEN: ${text}`);
        else if (now !== undefined) checks.push(`REVISAR: ${text}. Dejó la lista donde estaba y ahora se ve en ${screen.url.slice(new URL(screen.url).origin.length)}: ${now}`);
        else if (result === "partial" && e.kind === "present") checks.push(`REVISAR: ${text}. Está en la ficha "${e.values[0]}", pero en lugares separados: fijate si es un dato de ese registro`);
        else if (result === "partial") checks.push(`REVISAR: ${text}. El cambio está, pero la app no muestra ${unseen.map((u) => `"${u}"`).join(", ")}`);
        else bad(`no se cumple lo esperado (${text})`, false);
      }
      const more = extras(changes, after, sent, mine, (name) => inGoal(goal, name) || expect.some((e) => e.kind === "removed" && e.values.some((v) => shows(name, v))), expect);
      for (const name of more.again) bad(`se creó otro "${name}", que ya existía, y el objetivo no pide agregarlo`, false);
      for (const text of more.repeated) bad(text, true);
      // Puede ser una consecuencia normal (las subtareas de lo que se borró): no se aprueba, pero tampoco se culpa a la app.
      for (const name of more.alsoGone) bad(`también se quitó "${name}", que el objetivo no nombra`, false);
      // Lo que sale mientras solo se espera lo mandó la app por su cuenta: renovar la sesión, avisar que sigue ahí.
      const accepted = results.some((r) => r.step.do !== "see" && !r.before.controls.some((c) => c.secret) && r.sent.some((s) => s.status !== undefined && s.status < 400));
      if (accepted && already) {
        // Volver a guardar lo mismo y perder el envío se ven igual: no se aprueba ni se culpa a la app.
        const text = "el formulario ya traía esos mismos valores y los datos no cambiaron: no se puede saber si se guardó";
        checks.push(`SIN COMPROBAR: ${text}`);
        problems.push({ text, app: false });
      }
      // Si solo había que mirar, que nada cambie es lo correcto: lo que salió lo mandó la app por su cuenta.
      else if (accepted && changes.length === 0 && !(sent.length === 0 && expect.length > 0 && expect.every((e) => e.kind === "present" || e.kind === "absent"))) bad("la app aceptó el envío, pero después de recargar los datos están igual que antes", true);
      // Donde se guardó hay que volver a ver el registro, salvo que se lo haya borrado.
      const emptied = expect.some((e) => e.kind === "removed");
      // La ficha de lo que se borró ya no existe: que no cargue es lo correcto.
      const ownPage = (v: View) => changes.some((c) => c.kind === "removed" && (v.headings ?? []).some((h) => shows(h, c.row.find((x) => /\p{L}{3}/u.test(x)) ?? "\0") || (/\p{L}{3}/u.test(h) && shows(c.row.join(" | "), h))));
      // Un 404 vale si la página era del registro que se nombró; si era una lista con ese registro adentro, es la lista la que no abre.
      const named = (text: string) => /\p{L}{3}/u.test(text) && inGoal(goal, text);
      const ended = (p: (typeof pairs)[number]) => gone.has(p.key) && (sent.some((s) => /\p{L}{3}/u.test(s.value) && shows(decode(p.key), s.value)) ||
        ((p.from?.headings ?? []).some(named) && !(p.from?.lists ?? []).some((l) => l.rows.some((row) => wasAsked(row) || named(row.find((c) => /\p{L}{3}/u.test(c)) ?? "")))));
      const blank = pairs.filter((p) => gutted(p) || (!emptied && hollow().includes(p))).filter((p) => !ended(p) && !ownPage(p.from as View)).filter((p) => mine.some((r) => r.sent.length > 0 && !r.before.controls.some((c) => c.secret) && viewKey(r.before.url) === p.key)).map((p) => p.key);
      if (blank.length > 0) {
        checks.push(`SIN COMPROBAR: ${blank.join(", ")}, donde se guardó, no terminó de cargar al volver a abrirla`);
        problems.push({ text: `${blank.join(", ")}, donde se guardó, no terminó de cargar al volver a abrirla`, app: false });
      }
      const unread = pairs.filter((p) => !p.to).map((p) => p.key);
      for (const [key, status] of down) bad(`${key} abría antes de empezar y ahora la app responde ${status}`, true);
      const missed = unread.filter((key) => !down.has(key));
      if (missed.length > 0) checks.push(`SIN COMPROBAR: no se pudo volver a leer ${missed.join(", ")}`);
      const answered = results.some((r) => !r.before.controls.some((c) => c.secret) && r.sent.some((s) => s.status !== undefined && s.status < 400));
      const waiting = mine.find((r) => r.step.do !== "see" && r.sent.some((s) => s.status === undefined && !s.failed && !s.cut) && !r.sent.some((s) => s.status !== undefined && s.status < 400));
      if (waiting) bad(`la app nunca respondió al envío de "${describeStep(waiting.step, hidesValue(waiting))}"`, false);
      if (!answered) for (const value of vanished(mine, pairs)) bad(`"${value}" apareció en la pantalla, pero no salió ningún envío y al recargar ya no está`, false);
      if (!deps.ask) {
        for (const text of neighbours(pairs, sent, mine, (name) => inGoal(goal, name))) bad(`${text}, y el objetivo no lo pide`, false);
        for (const name of unpicked(mine, changes, after, (x) => inGoal(goal, x))) bad(`se eligió "${name}" y no se ve en lo que quedó guardado`, false);
        // Sin nada guardado ni nada que el plan pidiera ver, que no haya errores no prueba que haya funcionado.
        const seen = results.some((r) => r.step.do === "see" && r.status === "done") || conditions.some((c) => c.met) ||
          // Una búsqueda que la app atendió: lo escrito viajó en la dirección de la página que respondió.
          mine.some((r) => r.step.do !== "fill" && r.before.url !== r.after.url && mine.some((f) => f.step.do === "fill" && shows(decode(new URL(r.after.url).search.replace(/[=&]/g, " ")), f.step.value)));
        if (!answered && changes.length === 0 && !seen && mine.some((r) => r.step.do === "fill" && r.status === "done")) bad("se completaron datos, pero no salió ningún envío y nada cambió: no hay con qué comprobarlo", false);
      }
      if (accepted && after.length === 0) problems.push({ text: "no se pudo volver a leer ninguna pantalla", app: false });
      emit("victory_check", { horizon: 0, configured: expect.length > 0, met: problems.length === 0, checks, changes: changes.map(describeChange) });
      const unseen = [...values.filter((v) => !v.mark && (v.result === "not-shown" || v.result === "different") && !shown.has(v)).map((v) => v.value), ...expected.flatMap((e) => (e.result === "met" ? [] : e.unseen.filter((v) => v !== e.values[0])))];
      return { unseen, changes, checks, problems, after, proven };
    };

    const review = async (facts: Facts, stopped: string): Promise<Review | undefined> => {
      const wanted = victory?.textIncludes ?? [];
      const seen = wanted.filter((t) => results.some((r) => r.step.do !== "fill" && r.appeared.some((a) => a.toLowerCase().includes(t.toLowerCase()))));
      const hint = wanted.length > 0 ? `PISTA DEL USUARIO: esperaba ver ${wanted.map((t) => `"${t}"`).join(", ")}; ${seen.length > 0 ? `apareció ${seen.map((t) => `"${t}"`).join(", ")}` : "no apareció"}. Es una pista, no una prueba.` : undefined;
      const user = buildReviewerPrompt({ goal, results, stopped, changes: facts.changes.map(describeChange), checks: facts.checks, screen, ...(hint ? { hint } : {}) });
      return readReview(await ask("judge", REVIEWER_SYSTEM_PROMPT, user)) ?? (callsLeft() > 0 ? readReview(await ask("judge", REVIEWER_SYSTEM_PROMPT, user)) : undefined);
    };

    const LIMITS: Record<string, string> = {
      "ai-calls-exhausted": "Se alcanzó el límite de consultas a la IA.", "time-exhausted": "Se alcanzó el tiempo máximo.",
      "steps-exhausted": "Se alcanzó el máximo de pasos.", "plan-unusable": "La IA no devolvió un plan que se pueda ejecutar.",
    };
    let why = "Es el comienzo.";
    for (let round = 0; ; round += 1) {
      let stopped = "";
      let limit: string | undefined;
      try {
        stopped = await work(why);
      } catch (error) {
        if (!(error instanceof Stopped)) throw error;
        limit = error.message;
        stopped = LIMITS[limit] ?? limit;
      }
      if (limit === "app-error") {
        // Hecho medido: no hace falta preguntarle a nadie.
        const last = results[results.length - 1];
        verdict = "fail-app-bug";
        stopReason = "app-blocking-error";
        reason = `${last?.detail ?? "La app falló"} al ${last ? describeStep(last.step, hidesValue(last)) : "abrir la app"}.`;
        break;
      }
      const facts = await verify();
      if (!deps.ask) {
        const problems = [...broken, ...idle, ...(limit ? ["la corrida se cortó antes de terminar el plan"] : []), ...facts.problems.map((p) => p.text)];
        const byApp = facts.problems.some((p) => p.app);
        verdict = problems.length === 0 ? "success" : byApp ? "fail-app-bug" : "inconclusive";
        stopReason = limit ?? "checked";
        reason = problems.length === 0
          ? "Se hicieron todos los pasos escritos y los datos enviados quedaron guardados. Sin IA no se revisa si cambió algo que el objetivo no pedía."
          : `${stopped} Comprobación: ${problems.join("; ")}.`;
        break;
      }
      const final = await review(facts, stopped);
      checkpoint();
      const problems = facts.problems.map((p) => p.text).join("; ");
      // Un plan que se siguió entero no se completa con pasos que nadie escribió: se informa qué le falta.
      const asWritten = written !== undefined && broken.length === 0;
      if (final?.verdict === "missing" && !asWritten && round === 0 && !limit && !blocked && callsLeft() > 1) {
        why = `La revisión final dice que falta: ${final.reason || final.summary}. Hacé solo lo que falta, sin repetir lo que ya quedó hecho.`;
        lost = [...new Set(facts.unseen)].filter((v) => results.some((r, i) => !lookSteps.has(r) && entered(r, v) && acceptedAfter(i)));
        retryFrom = results.length;
        screen = await actor.look();
        continue;
      }
      stopReason = limit ?? "reviewed";
      reason = final ? [final.summary, final.reason].filter(Boolean).join(" ") : "La revisión final no devolvió una respuesta válida.";
      if (problems) reason += ` Comprobación: ${problems}.`;
      if (idle.length > 0) reason += ` Del plan escrito, sin efecto: ${idle.join("; ")}.`;
      if (broken.length > 0) reason += ` Del plan escrito ya no se pudo hacer: ${broken.join("; ")}. Desde ahí la IA siguió por su cuenta.`;
      const byAi: Record<Review["verdict"], Verdict> = {
        ok: "success", missing: "fail-agent-lost", "app-failed": "fail-app-bug", "agent-failed": "fail-agent-lost", "goal-impossible": "fail-test-broken", unsure: "inconclusive",
      };
      if (asWritten) byAi.missing = byAi["agent-failed"] = "fail-test-broken";
      verdict = final ? byAi[final.verdict] : "inconclusive";
      // Aprobar exige que el código y la IA coincidan.
      if (verdict === "success" && facts.problems.length > 0) verdict = facts.problems.some((p) => p.app) ? "fail-app-bug" : "inconclusive";
      if (verdict === "success" && written && limit) {
        verdict = "inconclusive";
        reason += ` No se aprueba porque la corrida se cortó antes de terminar el plan. ${stopped}`;
      }
      // Cortada a mitad de camino, solo se aprueba si los datos muestran que ya estaba todo hecho.
      if (verdict === "success" && !written && limit && !facts.proven) {
        verdict = "inconclusive";
        reason += ` No se aprueba porque la corrida se cortó antes de terminar. ${stopped}`;
      }
      if (verdict === "success" && !written) recipe = buildRecipe(goal, results.filter((r) => !lookSteps.has(r)), expect, lastLook, facts.changes);
      break;
    }
  } catch (error) {
    if (!(error instanceof AiProviderError)) throw opts.signal?.aborted ? new Error("run cancelado por el usuario") : error;
    verdict = "inconclusive-environment";
    reason = error.message;
    stopReason = "ai-provider-failed";
  } finally {
    opts.signal?.removeEventListener("abort", onAbort);
    await context?.close().catch(() => undefined);
    videoPath = input.recordVideoOnFailure ? await video?.path().catch(() => undefined) : undefined;
    await browser.close().catch(() => undefined);
  }

  const ok = verdict === "success";
  const verdictReason = redactOrTruncateText(redactSecretValues(scrub(reason))) || undefined;
  const finalPlan = results.filter((r) => r.status === "done").map((r) => toStep(r.step, r.control, hidesValue(r)));
  emit("judge_verdict", { reason: stopReason, verdict, confidence: verdict === "inconclusive" ? "low" : "high", summary: verdictReason });
  emit("run_end", { ok, durationMs: Date.now() - started, totalSteps: outcomes.length, failedSteps: outcomes.filter((o) => !o.ok).length, verdict, verdictReason, finalPlan, aiCalls, engine: "v3" });
  return {
    ok,
    durationMs: Date.now() - started,
    steps: outcomes,
    ...(videoPath ? { videoPath } : {}),
    events,
    ...(finalPlan.length > 0 ? { finalPlan } : {}),
    stopReason,
    verdict,
    ...(verdictReason ? { verdictReason } : {}),
    ...(recipe ? { recipe } : {}),
    ...(replay ? { replay } : {}),
  };
}
