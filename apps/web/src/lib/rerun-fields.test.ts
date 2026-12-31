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
