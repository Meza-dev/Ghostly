import { describe, expect, it } from "vitest";
import { readPlan } from "../plan.js";
import type { Control, Screen } from "../screen.js";

const control = (id: number, kind: Control["kind"], name: string, extra: Partial<Control> = {}): Control => ({ id, kind, name, ...extra });
const screen: Screen = {
  url: "http://x/", title: "", headings: [], lists: [], text: [], covered: false,
  controls: [control(1, "field", "Email", { testId: "email" }), control(2, "select", "Rubro", { options: ["Uno"] }), control(3, "button", "Editar", { row: "Ana" }), control(4, "button", "Editar", { row: "Luis" })],
};
const steps = (raw: unknown[]) => {
  const read = readPlan({ steps: raw, more: false, expect: [] }, screen);
  return "plan" in read ? read.plan.steps : read.error;
};

describe("readPlan", () => {
  it("convierte números en controles, sin pedirle selectores a la IA", () => {
    expect(steps([{ do: "fill", on: 1, value: "a@b.c" }, { do: "click", on: 4 }])).toEqual([
      { do: "fill", target: { kind: "field", name: "Email", testId: "email" }, value: "a@b.c" }, { do: "click", target: { kind: "button", name: "Editar", row: "Luis" } },
    ]);
  });
  it("tolera las variantes que escriben los modelos chicos", () => {
    expect(steps([{ do: "click", name: "Edit", row: "Ana" }, { do: "fill", on: "[2]", value: "Uno" }, { do: "fill", on: 1, value: 15 }, { name: "Edit", row: "Luis" }, { on: 1, value: "x" }])).toMatchObject([
      { do: "click", target: { name: "Edit", row: "Ana" } }, { do: "choose", target: { name: "Rubro" } }, { do: "fill", value: "15" },
      { do: "click", target: { name: "Edit", row: "Luis" } }, { do: "fill", target: { name: "Email" }, value: "x" },
    ]);
  });
  it("explica lo que no puede usar en vez de descartarlo", () => {
    expect(steps([{ do: "click", on: 9 }])).toBe("El control [9] no existe en esta pantalla");
    expect(steps([{ do: "check", on: 1 }])).toBe('"check" no se puede usar en [1] "Email"');
    expect(steps([{ do: "volar" }])).toContain("Formato inválido");
    expect(readPlan({ steps: [], more: true }, screen)).toHaveProperty("error");
  });
});
