import { z } from "zod";
import type { CoreStep, StepResult } from "./act.js";
import { isSensitive } from "./plan.js";
import { findControl, plain, targetOf, type Control, type Target } from "./screen.js";
import { shows, type Change, type Expectation } from "./verify.js";

/** Un paso guardado. Una contraseña nunca se guarda: `at` dice en qué parte del objetivo está escrita. */
type SavedStep = { do: "click" | "check" | "uncheck"; target: Target } | { do: "fill" | "choose"; target: Target; value?: string; at?: [number, number] } | { do: "press"; key: string };
const typesValue = (s: SavedStep): s is Extract<SavedStep, { do: "fill" | "choose" }> => s.do === "fill" || s.do === "choose";
/** Una corrida aprobada, para repetirla sin volver a planear (S9). */
export type Recipe = { version: 1; steps: SavedStep[]; expect: Expectation[]; look: SavedStep[] };

const MAX_STEPS = 80;
const text = z.string().min(1).max(2_000);
const target = z.object({
  kind: z.enum(["button", "link", "field", "select", "check", "radio", "file"]).optional(),
  name: z.string().max(2_000), row: text.optional(), loose: z.literal(true).optional(), place: text.optional(), testId: text.optional(),
}).strict();
const step = z.union([
  z.object({ do: z.enum(["click", "check", "uncheck"]), target }).strict(),
  z.object({ do: z.enum(["fill", "choose"]), target, value: z.string().max(10_000).optional(), at: z.tuple([z.number().int().min(0), z.number().int().min(1)]).optional() }).strict(),
  z.object({ do: z.literal("press"), key: z.string().min(1).max(40) }).strict(),
]);
const recipeSchema = z.object({
  version: z.literal(1),
  steps: z.array(step).min(1).max(MAX_STEPS),
  expect: z.array(z.object({ kind: z.enum(["added", "removed", "modified", "present", "absent"]), values: z.array(text).min(1).max(50) }).strict()).max(50),
  look: z.array(step).max(MAX_STEPS),
}).strict();

export const inGoal = (goal: string, value: string): boolean => {
  const all = plain(goal).replace(/\.(?=\s|$)/g, "");
  return plain(value) === "" || ` ${all} `.includes(` ${plain(value)} `) || shows(goal, value);
};

/**
 * Solo se puede repetir a ciegas lo que sale del objetivo. Una fila, un valor o un
 * número tomado de la pantalla ("el más barato", "sumale 5") mañana puede ser otro.
 */
const fromGoal = (goal: string, s: SavedStep): boolean => {
  if (s.do === "press") return true;
  if (s.target.row && !inGoal(goal, s.target.row)) return false;
  return !("value" in s) || s.value === undefined || inGoal(goal, s.value);
};
const expectFromGoal = (goal: string, e: Expectation): boolean => e.values.every((v) => !/\d/.test(v) || inGoal(goal, v));

const words = (t: string) => plain(t).split(" ").filter(Boolean);
/** El control se eligió por un dato de la pantalla ("Comprar Cinta" entre varios "Comprar …") y el objetivo no lo nombra. */
function chosenByData(goal: string, r: StepResult, control: Control, touched: Set<string>): boolean {
  const { name, kind, place } = control;
  // Dos iguales que solo se distinguen por la sección donde están.
  if (place && !inGoal(goal, place) && r.before.controls.some((c) => c !== control && c.kind === kind && plain(c.name) === plain(name) && c.place !== place)) return true;
  if (inGoal(goal, name)) return false;
  if (kind === "check" && r.before.controls.filter((c) => c.kind === "check").length > 1) return true;
  // Su nombre está en los datos que cambiaron y el objetivo no lo dice: se eligió mirando la pantalla.
  if (words(name).some((w) => w.length > 2 && touched.has(w) && !inGoal(goal, w))) return true;
  if (kind === "radio" || words(name).some((w) => /\d/.test(w) && !inGoal(goal, w))) return true;
  if (r.before.lists.some((l) => l.rows.some((row) => row.cells.some((c) => plain(c) === plain(name))))) return true;
  const mine = words(name);
  return r.before.controls.some((c) => {
    if (c.kind !== kind || c.name === name) return false;
    const other = words(c.name);
    if (mine[0] !== other[0] && mine.at(-1) !== other.at(-1)) return false;
    return !mine.some((w) => !other.includes(w) && inGoal(goal, w));
  });
}

const NO_ACTION = new Set(["missing", "ambiguous", "covered", "disabled"]);

function save(goal: string, r: StepResult, touched: Set<string>): SavedStep | undefined {
  const s = r.step;
  if (s.do === "press") return s;
  if (!("target" in s) || s.do === "hover" || !r.control) return undefined;
  // "El segundo" de varios iguales depende del orden de hoy.
  if (s.target.nth !== undefined) return undefined;
  let target: Target = s.target.known ? targetOf(r.before, r.control) : s.target;
  if (target.nth !== undefined) return undefined;
  const lands = (t: Target) => {
    const match = findControl(r.before, t);
    return "control" in match && match.control.id === r.control?.id;
  };
  if (r.control.row) {
    // El identificador interno de una fila cambia con los datos: se guarda lo que nombra el objetivo.
    const cell = r.control.row.split(" | ").find((c) => /\p{L}/u.test(c) && inGoal(goal, c));
    if (!cell) return undefined;
    target = { kind: r.control.kind, name: r.control.name, row: cell };
    if (!lands(target)) return undefined;
  } else {
    if (!("value" in s) && chosenByData(goal, r, r.control, touched)) return undefined;
    if (/\d/.test(target.testId ?? "")) {
      const { testId: _, ...rest } = target;
      target = rest;
      if (!lands(target)) return undefined;
    }
  }
  if (!("value" in s)) return { do: s.do, target };
  if (!isSensitive(s, r.control)) return { do: s.do, target, value: s.value };
  const at = goal.indexOf(s.value);
  return at < 0 || s.value === "" ? undefined : { do: s.do, target, at: [at, s.value.length] };
}

/** Arma la receta de una corrida aprobada, o nada si no se puede repetir con seguridad. */
export function buildRecipe(goal: string, results: StepResult[], expect: Expectation[], look: StepResult[], changes: Change[] = []): Recipe | undefined {
  const data = changes.flatMap((c) => (c.kind === "modified" ? [...c.from, ...c.to] : c.kind === "text" ? c.to : c.kind === "field" ? [c.to] : c.row));
  const touched = new Set([...data, ...expect.flatMap((e) => e.values)].flatMap(words));
  const pack = (list: StepResult[]): SavedStep[] | undefined => {
    const out: SavedStep[] = [];
    for (const r of list) {
      if (NO_ACTION.has(r.status) && r.sent.length === 0) continue;
      const saved = r.status === "done" ? save(goal, r, touched) : undefined;
      if (!saved || !fromGoal(goal, saved)) return undefined;
      out.push(saved);
    }
    return out;
  };
  const steps = pack(results);
  if (!steps || steps.length === 0 || steps.length > MAX_STEPS || !expect.every((e) => expectFromGoal(goal, e))) return undefined;
  const secrets = results.flatMap((r) => ("value" in r.step && isSensitive(r.step, r.control) ? [r.step.value] : []));
  if (expect.some((e) => e.values.some((v) => secrets.includes(v)))) return undefined;
  return { version: 1, steps, expect, look: pack(look) ?? [] };
}

/** Lee una receta guardada. Lo guardado pudo cambiarse por fuera: se controla igual que al escribirlo, y ante la duda se descarta entera. */
export function readRecipe(raw: unknown, goal: string): Recipe | undefined {
  const parsed = recipeSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const recipe = parsed.data as Recipe;
  const usable = (s: SavedStep) => fromGoal(goal, s) && (!typesValue(s) || (s.value !== undefined) !== (s.at !== undefined && s.at[0] + s.at[1] <= goal.length));
  return [...recipe.steps, ...recipe.look].every(usable) && recipe.expect.every((e) => expectFromGoal(goal, e)) ? recipe : undefined;
}

export const toCoreStep = (goal: string, s: SavedStep): CoreStep =>
  typesValue(s) ? { do: s.do, target: s.target, value: s.at ? goal.slice(s.at[0], s.at[0] + s.at[1]) : (s.value ?? ""), ...(s.at ? { secret: true as const } : {}) } : s;
