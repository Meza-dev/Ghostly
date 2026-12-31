import { z } from "zod";
import type { CoreStep, StepResult } from "./act.js";
import { findControl, plain, type Target } from "./screen.js";
import { shows, type Expectation } from "./verify.js";

/** Un paso guardado. Una contraseña nunca se guarda: `at` dice en qué parte del objetivo está escrita. */
type SavedStep = { do: "click" | "check" | "uncheck"; target: Target } | { do: "fill" | "choose"; target: Target; value?: string; at?: [number, number] } | { do: "press"; key: string };
const typesValue = (s: SavedStep): s is Extract<SavedStep, { do: "fill" | "choose" }> => s.do === "fill" || s.do === "choose";
/** Una corrida aprobada, para repetirla sin volver a planear (S9). */
export type Recipe = { version: 1; steps: SavedStep[]; expect: Expectation[]; look: SavedStep[] };

const MAX_STEPS = 80;
const text = z.string().min(1).max(2_000);
const target = z.object({
  kind: z.enum(["button", "link", "field", "select", "check", "radio", "file"]).optional(),
  name: z.string().max(2_000), row: text.optional(), place: text.optional(), testId: text.optional(), nth: z.number().int().min(0).max(1_000).optional(),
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

const inGoal = (goal: string, value: string): boolean => {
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

const NO_ACTION = new Set(["missing", "ambiguous", "covered", "disabled"]);

function save(goal: string, r: StepResult): SavedStep | undefined {
  const s = r.step;
  if (s.do === "press") return s;
  if (s.do === "open" || !r.control) return undefined;
  let target: Target = s.target;
  if (r.control.row) {
    // El identificador interno de una fila cambia con los datos: se guarda lo que nombra el objetivo.
    const cell = r.control.row.split(" | ").find((c) => plain(c) !== "" && inGoal(goal, c));
    if (!cell) return undefined;
    target = { kind: r.control.kind, name: r.control.name, row: cell };
    const match = findControl(r.before, target);
    if (!("control" in match) || match.control.id !== r.control.id) return undefined;
  }
  if (!("value" in s)) return { do: s.do, target };
  if (!r.control.secret) return { do: s.do, target, value: s.value };
  const at = goal.indexOf(s.value);
  return at < 0 || s.value === "" ? undefined : { do: s.do, target, at: [at, s.value.length] };
}

/** Arma la receta de una corrida aprobada, o nada si no se puede repetir con seguridad. */
export function buildRecipe(goal: string, results: StepResult[], expect: Expectation[], look: StepResult[]): Recipe | undefined {
  const pack = (list: StepResult[]): SavedStep[] | undefined => {
    const out: SavedStep[] = [];
    for (const r of list) {
      if (NO_ACTION.has(r.status) && r.sent.length === 0) continue;
      const saved = r.status === "done" ? save(goal, r) : undefined;
      if (!saved || !fromGoal(goal, saved)) return undefined;
      out.push(saved);
    }
    return out;
  };
  const steps = pack(results);
  if (!steps || steps.length === 0 || steps.length > MAX_STEPS || !expect.every((e) => expectFromGoal(goal, e))) return undefined;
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
  typesValue(s) ? { do: s.do, target: s.target, value: s.at ? goal.slice(s.at[0], s.at[0] + s.at[1]) : (s.value ?? "") } : s;
