import { z } from "zod";
import type { CoreStep, StepResult } from "./act.js";
import { describeTypedValue } from "../assist/redaction.js";
import { alreadyThere, describeScreen, newControls, targetOf, type Control, type Screen, type Target } from "./screen.js";
import { shows, viewKey, type Expectation } from "./verify.js";

const EXPECT_RULES = `"expect": lo que tiene que verse en los datos de la app cuando TODO el objetivo esté cumplido. Una entrada por registro:
{"kind":"added","values":["Ana Gómez","ana@x.com"]}   se agrega un registro que muestra esos valores
{"kind":"removed","values":["Ana Gómez"]}            desaparece ese registro
{"kind":"modified","values":["Ana Gómez","Salta"]}   ese registro cambia y pasa a mostrar esos valores
{"kind":"present","values":["Ana Gómez","Salta"]}    para objetivos que piden revisar un dato: los valores que AFIRMA el objetivo, aunque la pantalla muestre otros
{"kind":"absent","values":["Ana Gómez"]}             tiene que no estar
Poné valores cortos, copiados del objetivo o de la pantalla, sin frases explicativas. No incluyas usuario ni contraseña.`;

export const PLANNER_SYSTEM_PROMPT = `Planificás pruebas de aplicaciones web. Recibís un OBJETIVO y la PANTALLA actual, con cada control numerado entre corchetes. Un programa ejecuta tus pasos y comprueba los datos; vos solo decidís qué hacer.

Respondé SOLO este JSON:
{"steps": [...], "more": true, "expect": [...], "blocked": ""}

"steps": acciones en orden. Formas válidas:
{"do":"fill","on":3,"value":"texto"}            completar un campo
{"do":"choose","on":4,"value":"texto exacto de la opción"}   elegir en una lista
{"do":"check","on":5} / {"do":"uncheck","on":5}  casillas
{"do":"click","on":6}                           botones, enlaces y opciones
{"do":"press","key":"Enter"}                    teclado
"on" es el número de un control de ESTA pantalla. Para un control que recién va a aparecer después de un paso anterior, y solo si conocés su texto, "on" lleva su nombre: {"do":"click","on":{"name":"Guardar"}} o {"do":"click","on":{"name":"Editar","row":"texto que identifica la fila"}}. Con "row" el programa también busca la fila en las otras páginas de la lista.

Reglas:
1. Incluí todos los pasos que se pueden hacer con esta pantalla, también el botón que envía o guarda. Si un paso abre otra pantalla o un formulario que todavía no ves, terminá ahí con "more": true; después vas a recibir la pantalla nueva.
2. "more": false solo si con estos pasos queda hecho TODO el objetivo, cada una de sus partes.
3. Usá los datos del objetivo tal cual. No toques los campos que el objetivo no menciona, salvo uno marcado "(obligatorio)" sin el que no se puede enviar: ahí poné un valor simple y válido.
4. Mirá los pasos ya hechos: no repitas lo que ya quedó hecho, salvo que el objetivo pida hacerlo más de una vez.
5. No agregues pasos para comprobar si se guardó: eso lo hace el programa. Si el objetivo pide revisar un dato, llegá hasta la pantalla donde se ve y terminá sin tocar nada.
6. Antes de borrar o cambiar algo, asegurate de que sea exactamente lo que pide el objetivo. Si nombra algo que ya existe (una etiqueta, un cliente), elegí el existente: no crees otro igual.
7. Un control "(recién apareció)" lo abrió tu último clic. Si se llama igual que el que tocaste, usá el nuevo: el otro cierra lo que abriste.
8. "blocked": solo si el objetivo es imposible en esta app; explicá por qué. Si no, "".

${EXPECT_RULES}`;

/** Con un plan ya escrito la IA no elige pasos: solo dice qué datos tienen que cambiar. */
export const EXPECT_SYSTEM_PROMPT = `Una prueba de una aplicación web ya tiene sus pasos escritos y un programa los ejecuta. Vos decís qué tiene que verse al final en los datos según el OBJETIVO, sin corregir ni completar los pasos.

Respondé SOLO este JSON:
{"expect": [...]}

${EXPECT_RULES}`;

const onSchema = z.union([z.preprocess((v) => (typeof v === "string" ? Number(v.replace(/[[\]]/g, "")) : v), z.number().int().positive()), z.object({ name: z.string().min(1), row: z.string().min(1).nullish() })]);
const stepSchema = z.discriminatedUnion("do", [
  z.object({ do: z.enum(["click"]), on: onSchema }),
  z.object({ do: z.enum(["check"]), on: onSchema }),
  z.object({ do: z.enum(["uncheck"]), on: onSchema }),
  z.object({ do: z.enum(["fill"]), on: onSchema, value: z.coerce.string() }),
  z.object({ do: z.enum(["choose"]), on: onSchema, value: z.coerce.string() }),
  z.object({ do: z.enum(["press"]), key: z.string().min(1) }),
]);
/** Los modelos chicos a veces escriben el control directo en el paso, sin "on", o se olvidan de la acción cuando es la obvia. */
const tidyStep = (raw: unknown): unknown => {
  if (!raw || typeof raw !== "object") return raw;
  const { name, row, ...rest } = raw as Record<string, unknown>;
  const s: Record<string, unknown> = !("on" in raw) && name !== undefined ? { ...rest, on: { name, row } } : { ...(raw as Record<string, unknown>) };
  if (s.do === undefined && s.on !== undefined) s.do = "value" in s ? "fill" : "click";
  return s;
};
const expectSchema = z.array(z.object({ kind: z.enum(["added", "removed", "modified", "present", "absent"]), values: z.array(z.coerce.string().trim().min(1)).min(1) })).default([]);
const planSchema = z.object({
  steps: z.array(z.preprocess(tidyStep, stepSchema)).default([]),
  more: z.boolean().default(false),
  expect: expectSchema,
  blocked: z.string().nullish(),
});

export type Plan = { steps: CoreStep[]; more: boolean; expect: Expectation[]; blocked: string };

/** Traduce la respuesta de la IA a pasos ejecutables. Lo que no se entiende se devuelve explicado, nunca se descarta. */
export function readPlan(raw: unknown, screen: Screen): { plan: Plan } | { error: string } {
  const parsed = planSchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return { error: `Formato inválido en "${issue?.path.join(".") ?? ""}": ${issue?.message ?? ""}` };
  }
  const steps: CoreStep[] = [];
  for (const s of parsed.data.steps) {
    if (s.do === "press") {
      steps.push(s);
      continue;
    }
    let target: Target;
    let action = s.do;
    if (typeof s.on === "number") {
      const control = screen.controls[s.on - 1];
      if (!control) return { error: `El control [${s.on}] no existe en esta pantalla` };
      target = targetOf(screen, control);
      // Cada acción necesita su tipo de control; un clic sirve para cualquiera.
      if (control.kind === "select" && s.do === "fill") action = "choose";
      if (control.kind === "field" && s.do === "choose") action = "fill";
      const expected = { fill: ["field"], choose: ["select"], check: ["check", "radio"], uncheck: ["check"] }[action as string];
      if (expected && !expected.includes(control.kind)) return { error: `"${s.do}" no se puede usar en [${s.on}] "${control.name}"` };
    } else {
      // Lo que ya se ve se elige por número: un nombre, después de otro paso, habla de algo que ese paso va a mostrar.
      const known = steps.length > 0 && !s.on.row ? alreadyThere(screen, s.on.name) : [];
      target = { name: s.on.name, ...(s.on.row ? { row: s.on.row } : {}), ...(known.length > 0 ? { known } : {}) };
    }
    if ("value" in s) steps.push({ do: action as "fill" | "choose", target, value: s.value });
    else steps.push({ do: s.do as "click" | "check" | "uncheck", target });
  }
  const blocked = parsed.data.blocked?.trim() ?? "";
  if (steps.length === 0 && parsed.data.more && !blocked) return { error: 'Falta algo por hacer ("more": true) pero no hay ningún paso' };
  return { plan: { steps, more: parsed.data.more, expect: parsed.data.expect, blocked } };
}

/**
 * Lo esperado, con lo que agrega o corrige un plan nuevo. Un plan posterior mira solo lo que falta: si deja de nombrar
 * algo, no quiere decir que ya no haga falta.
 */
export function mergeExpect(had: Expectation[], next: Expectation[]): Expectation[] {
  if (next.length === 0) return had;
  // Solo lo corrige si habla de lo mismo: el primer valor es el nombre. Compartir la ciudad o el estado no alcanza.
  const related = (n: Expectation, old: Expectation) =>
    n.kind === old.kind || (n.kind === "modified" && old.kind !== "absent") || (n.kind === "added" && (old.kind === "modified" || old.kind === "present"));
  const replaces = (n: Expectation, old: Expectation) => related(n, old) && n.values.some((v) => shows(v, old.values[0] ?? "") || shows(old.values[0] ?? "", v));
  return [...had.filter((old) => !next.some((n) => replaces(n, old))), ...next];
}

const quoted = (list: string[], max: number) => list.slice(0, max).map((t) => `"${t.slice(0, 160)}"`).join(", ");

/** El campo guarda una clave o un código aunque se escriba a la vista ("API token"): lo dice su nombre o su selector. */
export const isSensitive = (step: CoreStep, control?: Control): boolean =>
  "value" in step && (step.secret === true || control?.secret === true || [step.target.name, step.target.selector, step.target.testId, control?.name, control?.testId].some((n) => n !== undefined && describeTypedValue(n, "") !== ""));
/** Un campo que no se encontró podría ser una contraseña: ante la duda, su valor no se muestra. */
export const hidesValue = (r: StepResult): boolean => isSensitive(r.step, r.control) || (!r.control && r.step.do === "fill");

export function describeStep(step: CoreStep, hide = false): string {
  if (step.do === "press") return `tecla ${step.key}`;
  if (step.do === "open") return `abrir ${step.path}`;
  if (step.do === "see") return `esperar a que se vea ${step.selector}`;
  if (step.do === "unsupported") return step.what;
  const where = step.target.row ? ` (fila "${step.target.row}")` : "";
  const verb = { click: "clic en", hover: "pasar el mouse por", check: "marcar", uncheck: "desmarcar", fill: "completar", choose: "elegir en" }[step.do];
  return `${verb} "${step.target.name}"${where}${"value" in step ? ` = "${hide || step.secret ? "[oculto]" : step.value}"` : ""}`;
}

export function describeResult(r: StepResult): string {
  const bits = [describeStep(r.step, hidesValue(r))];
  bits.push(r.status === "done" ? "hecho" : `NO SE HIZO: ${r.detail}`);
  for (const s of r.sent) bits.push(`envió ${s.method} ${new URL(s.url).pathname} (respuesta ${s.status ?? "sin respuesta"})`);
  if (r.dialog) bits.push(`el navegador preguntó "${r.dialog}" y se aceptó`);
  if (r.step.do !== "fill" && r.appeared.length > 0) bits.push(`apareció ${quoted(r.appeared, 4)}`);
  return bits.join(" → ");
}

export function buildPlannerPrompt(ctx: { goal: string; screen: Screen; otherPages: string[]; results: StepResult[]; reason: string }): string {
  // Al abrir un menú, una opción puede llamarse igual que el botón que lo abrió: se marca cuál es la nueva.
  const last = ctx.results.at(-1);
  const opened = last?.step.do === "click" && viewKey(last.before.url) === viewKey(ctx.screen.url) ? newControls(last.before, ctx.screen) : undefined;
  return [
    `OBJETIVO: ${ctx.goal}`,
    "",
    ctx.results.length > 0 ? `PASOS YA HECHOS:\n${ctx.results.map((r, i) => `${i + 1}. ${describeResult(r)}`).join("\n")}` : "PASOS YA HECHOS: ninguno",
    "",
    `POR QUÉ TE CONSULTO: ${ctx.reason}`,
    "",
    "PANTALLA ACTUAL:",
    describeScreen(ctx.screen, opened).slice(0, 24_000),
    ...(ctx.otherPages.length > 0 ? ["", 'FILAS EN OTRAS PÁGINAS DE LA LISTA (no hace falta pasar de página: usá {"do":"click","on":{"name":"...","row":"..."}}):', ...ctx.otherPages.map((r) => `- ${r}`)] : []),
  ].join("\n");
}

export const readExpect = (raw: unknown): Expectation[] => {
  const parsed = z.object({ expect: expectSchema }).safeParse(raw);
  return parsed.success ? parsed.data.expect : [];
};
export const buildExpectPrompt = (goal: string, steps: CoreStep[], screen: Screen, hides: (step: CoreStep) => boolean): string => [
  `OBJETIVO: ${goal}`,
  "",
  `PASOS ESCRITOS:\n${steps.map((s, i) => `${i + 1}. ${describeStep(s, hides(s))}`).join("\n")}`,
  "",
  `PRIMERA PANTALLA:\n${describeScreen(screen).slice(0, 10_000)}`,
].join("\n");

export const REVIEWER_SYSTEM_PROMPT = `Sos la revisión final de una prueba de una aplicación web. Un programa ya ejecutó los pasos, recargó la app y comparó los datos de antes y después. Decidí si el OBJETIVO quedó cumplido, usando solo esa evidencia.

Respondé SOLO este JSON:
{"verdict":"ok","summary":"...","reason":"..."}

"verdict":
- "ok": se cumplió cada parte del objetivo y no cambió nada que el objetivo no pidiera.
- "missing": falta hacer algo y todavía se puede hacer. En "reason" decí exactamente qué falta.
- "app-failed": los pasos fueron correctos, pero la app hizo algo mal: no guardó, guardó distinto, perdió o borró datos de más, duplicó, o dio error.
- "agent-failed": los pasos fueron equivocados o incompletos y ya no se puede arreglar.
- "goal-impossible": lo que pide o afirma el objetivo no es cierto o no existe en la app.
- "unsure": la evidencia no alcanza para decidir.

Cómo revisar:
1. Compará el objetivo con CAMBIOS EN LOS DATOS, dato por dato: nombres, números, cantidades y cuántos registros.
2. Un mensaje de éxito no prueba nada si los datos no cambiaron como se pidió.
3. Mirá también lo que NO se pidió: registros borrados de más, duplicados, u otros campos que cambiaron. Los efectos normales de la acción (un estado inicial, un total, el stock que baja al pedir) están bien.
4. Si el objetivo solo pide revisar un dato, compará el dato con lo que se ve, y confirmá que no se cambió nada.
5. Que una fila se vea en otra página o en otro orden no es un problema. CAMBIOS EN LOS DATOS ya leyó todas las páginas de cada lista: una fila que figura como quitada no está en ninguna, y una que figura agregada dos veces quedó dos veces.

"summary": una o dos frases simples para el usuario, sin términos técnicos: qué se probó y qué pasó. "reason": la evidencia concreta.`;

const reviewSchema = z.object({
  verdict: z.enum(["ok", "missing", "app-failed", "agent-failed", "goal-impossible", "unsure"]),
  summary: z.string().default(""),
  reason: z.string().default(""),
});
export type Review = z.infer<typeof reviewSchema>;
export const readReview = (raw: unknown): Review | undefined => {
  const parsed = reviewSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
};

export function buildReviewerPrompt(ctx: { goal: string; results: StepResult[]; stopped: string; changes: string[]; checks: string[]; screen: Screen; hint?: string }): string {
  const list = (items: string[], none: string) => (items.length > 0 ? items.map((t) => `- ${t}`).join("\n") : `- ${none}`);
  return [
    `OBJETIVO: ${ctx.goal}`,
    "",
    `PASOS:\n${ctx.results.map((r, i) => `${i + 1}. ${describeResult(r)}`).join("\n") || "ninguno"}`,
    `Cómo terminó: ${ctx.stopped}`,
    "",
    `CAMBIOS EN LOS DATOS (después de recargar; es todo lo que cambió en las pantallas recorridas):\n${list(ctx.changes, "ninguno")}`,
    "",
    `COMPROBACIONES DEL PROGRAMA:\n${list(ctx.checks, "ninguna")}`,
    ...(ctx.hint ? ["", ctx.hint] : []),
    "",
    `ÚLTIMA PANTALLA:\n${describeScreen(ctx.screen).slice(0, 10_000)}`,
  ].join("\n");
}
