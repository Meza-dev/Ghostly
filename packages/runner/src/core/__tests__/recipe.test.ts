import { describe, expect, it } from "vitest";
import type { CoreStep, StepResult } from "../act.js";
import { buildRecipe, readRecipe, toCoreStep } from "../recipe.js";
import type { Control, Screen } from "../screen.js";

const goal = 'Entrar con "ana" y contraseña "s3cr3t". Cambiar el precio de Hammer a 15.';
const c = (id: number, kind: Control["kind"], name: string, extra: Partial<Control> = {}): Control => ({ id, kind, name, ...extra });
const controls = [
  c(1, "field", "User"), c(2, "field", "Password", { secret: true }), c(3, "button", "Edit", { row: "Hammer | $14.50", rowId: 1, testId: "edit-7" }),
  c(4, "button", "Edit", { row: "Tape | $6.25", rowId: 2, testId: "edit-8" }), c(5, "field", "Price"),
];
const screen: Screen = { url: "http://x/", title: "", headings: [], lists: [], text: [], covered: false, controls };
const did = (step: CoreStep, control?: Control, status: StepResult["status"] = "done"): StepResult => ({ step, status, detail: "", ...(control ? { control } : {}), sent: [], appeared: [], before: screen, after: screen });
const on = (i: number) => controls[i - 1]!;
const target = (i: number) => ({ kind: on(i).kind, name: on(i).name, ...(on(i).row ? { row: on(i).row } : {}), ...(on(i).testId ? { testId: on(i).testId } : {}) });
const good = [
  did({ do: "fill", target: target(1), value: "ana" }, on(1)), did({ do: "fill", target: target(2), value: "s3cr3t" }, on(2)),
  did({ do: "click", target: target(3) }, on(3)), did({ do: "fill", target: target(5), value: "15" }, on(5)),
];

describe("recetas", () => {
  it("guarda los pasos sin la contraseña y los reconstruye con el objetivo", () => {
    const recipe = buildRecipe(goal, good, [{ kind: "modified", values: ["Hammer", "15"] }], []);
    expect(JSON.stringify(recipe)).not.toContain("s3cr3t");
    const back = readRecipe(JSON.parse(JSON.stringify(recipe)), goal);
    expect(back?.steps.map((s) => toCoreStep(goal, s))[1]).toMatchObject({ value: "s3cr3t" });
    // La fila se guarda por lo que dice el objetivo, no por un identificador que cambia con los datos.
    expect(back?.steps[2]).toEqual({ do: "click", target: { kind: "button", name: "Edit", row: "Hammer" } });
  });
  it("no guarda lo que depende de los datos de hoy", () => {
    expect(buildRecipe(goal, [did({ do: "click", target: target(4) }, on(4))], [], [])).toBeUndefined();
    expect(buildRecipe(goal, [did({ do: "fill", target: target(5), value: "19.5" }, on(5))], [], [])).toBeUndefined();
    expect(buildRecipe(goal, good, [{ kind: "modified", values: ["Hammer", "Stock 22"] }], [])).toBeUndefined();
  });
  it("no guarda un botón elegido entre varios por los datos de hoy", () => {
    const pick = (name: string, others: string[], ask: string, extra: Partial<CoreStep & { target: object }> = {}) => {
      const all = [name, ...others].map((n, i) => c(i + 1, "button", n));
      const view: Screen = { ...screen, controls: all };
      const step = { do: "click", target: { kind: "button", name }, ...extra } as CoreStep;
      return buildRecipe(ask, [{ ...did(step, all[0]), before: view, after: view }], [], []);
    };
    expect(pick("Buy Tape", ["Buy Hammer"], "Buy the cheapest product")).toBeUndefined();
    expect(pick("Buy Tape", ["Buy Hammer"], "Buy a Tape")).toBeDefined();
    expect(pick("New product", ["New order"], "Add a product called Zoe")).toBeDefined();
    expect(pick("Tape $6", ["Hammer $9"], "Open the cheapest product")).toBeUndefined();
    expect(pick("Delete", ["Delete"], "Delete the oldest note", { target: { kind: "button", name: "Delete", nth: 0 } })).toBeUndefined();
    expect(pick("Save", ["Cancel"], "Add Zoe")).toBeDefined();
  });
  it("no guarda un control elegido por los datos aunque su nombre no se parezca a otros", () => {
    const pick = (chosen: Control, others: Control[], ask: string, row: string[]) => {
      const view: Screen = { ...screen, controls: [chosen, ...others] };
      const step: CoreStep = { do: chosen.kind === "check" ? "check" : "click", target: { kind: chosen.kind, name: chosen.name, ...(chosen.place ? { place: chosen.place } : {}) } };
      return buildRecipe(ask, [{ ...did(step, chosen), before: view, after: view }], [], [], [{ kind: "added", view: "/", columns: [], row }]);
    };
    const cheapest = "Buy the cheapest product";
    expect(pick(c(1, "link", "Tape"), [c(2, "link", "Hammer")], cheapest, ["Tape", "1"])).toBeUndefined();
    expect(pick(c(1, "link", "Duct tape"), [c(2, "link", "Claw hammer")], cheapest, ["Duct tape", "1"])).toBeUndefined();
    expect(pick(c(1, "check", "Tape"), [c(2, "check", "Hammer")], cheapest, ["1"])).toBeUndefined();
    expect(pick(c(1, "button", "Buy", { place: "Tape" }), [c(2, "button", "Buy", { place: "Hammer" })], cheapest, ["1"])).toBeUndefined();
    expect(pick(c(1, "link", "Tape"), [c(2, "link", "Hammer")], "Buy a Tape", ["Tape", "1"])).toBeDefined();
    expect(pick(c(1, "link", "Orders"), [c(2, "link", "Products")], "Place a purchase of Tape", ["Tape", "1"])).toBeDefined();
  });
  it("salta un paso que no llegó a hacerse, y no guarda corridas con tropiezos reales", () => {
    const missing = did({ do: "click", target: { name: "Otro" } }, undefined, "missing");
    expect(buildRecipe(goal, [missing, ...good], [], [])?.steps).toHaveLength(4);
    expect(buildRecipe(goal, [did({ do: "click", target: target(3) }, on(3), "rejected"), ...good], [], [])).toBeUndefined();
  });
  it.each([
    ["otra versión", { version: 2, steps: [{ do: "press", key: "Enter" }], expect: [], look: [] }],
    ["abre otra dirección", { version: 1, steps: [{ do: "open", path: "http://evil.test" }], expect: [], look: [] }],
    ["un valor que no está en el objetivo", { version: 1, steps: [{ do: "fill", target: { name: "Email" }, value: "x@evil.test" }], expect: [], look: [] }],
    ["demasiados pasos", { version: 1, steps: Array(81).fill({ do: "press", key: "Enter" }), expect: [], look: [] }],
    ["los pasos del motor anterior", [{ action: "click", selector: "#a" }]],
  ])("descarta entera una receta alterada: %s", (_, raw) => expect(readRecipe(raw, goal)).toBeUndefined());
});
