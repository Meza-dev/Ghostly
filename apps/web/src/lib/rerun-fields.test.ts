import { describe, expect, it } from "vitest";
import { hasHiddenValue, ranOnCoreV3, writtenPlanOf } from "./rerun-fields";

describe("repetir una corrida del núcleo v3", () => {
  it("reconoce el motor por el cierre de la corrida", () => {
    expect(ranOnCoreV3([{ type: "run_end", payload: { ok: true, engine: "v3" } }])).toBe(true);
    expect(ranOnCoreV3([{ type: "run_end", payload: { ok: true } }])).toBe(false);
    expect(ranOnCoreV3([])).toBe(false);
  });
  it("detecta que falta la contraseña porque se guardó tapada", () => {
    expect(hasHiddenValue('Sign in with password "[REDACTED]" and open Reports')).toBe(true);
    expect(hasHiddenValue("Open Reports")).toBe(false);
  });
});

it("recupera los pasos de un plan escrito, sin sus descripciones, y nada si la corrida no salió de uno", () => {
  const goto = { action: "goto", url: "/" };
  const own = { type: "plan_chunk", payload: { steps: [{ action: "click", selector: "#x" }] } };
  expect(writtenPlanOf([{ type: "plan_chunk", payload: { written: true, steps: [{ ...goto, description: "Ir a /" }] } }, own])).toEqual([goto]);
  expect(writtenPlanOf([own])).toEqual([]);
});

it("el plan recupera lo que se tapó por precaución, y lo que sigue tapado se detecta", () => {
  const fill = (selector: string, value: string) => ({ action: "fill", selector, value });
  const plan = { type: "plan_chunk", payload: { written: true, steps: [fill("#name", "[oculto]"), fill("#pass", "[oculto]")] } };
  const steps = writtenPlanOf([plan, { type: "step_success", stepIndex: 0, payload: { step: fill("#name", "Ana") } }, { type: "step_success", stepIndex: 1, payload: { step: fill("#pass", "[oculto]") } }]);
  expect(steps).toEqual([fill("#name", "Ana"), fill("#pass", "[oculto]")]);
  expect(hasHiddenValue(JSON.stringify(steps))).toBe(true);
  expect(hasHiddenValue(JSON.stringify(steps.slice(0, 1)))).toBe(false);
});
