import { describe, expect, it } from "vitest";
import type { StepResult } from "../act.js";
import { compareFields, rowAfter, type Edited } from "../reopen.js";
import type { Screen } from "../screen.js";

const edited = (row: string, fields: Edited["fields"]): Edited => ({ by: {} as StepResult, url: "http://x/", path: [{ do: "click", target: { name: "Edit" } }], row, fields });
const listed = (...rows: string[]): Screen => ({ url: "http://x/", title: "", headings: [], lists: [], text: [], covered: false, controls: rows.map((row, id) => ({ id, kind: "button", name: "Edit", row })) }) as unknown as Screen;

describe("rowAfter", () => {
  const priority = edited("#2 | Fix the form | P2", [{ name: "Priority", was: "2", typed: "1" }]);
  it("encuentra la fila que cambió aunque el valor nuevo también figure en otras", () => {
    expect(rowAfter(priority, listed("#1 | Write the page | P1", "#2 | Fix the form | P1"))).toBe("#2 | Fix the form | P1");
  });
  it("no elige si dos filas se parecen igual", () => {
    expect(rowAfter(priority, listed("#1 | Fix the form | P1", "#1 | Fix the form | P 1"))).toBeUndefined();
  });
  it("sigue a la fila que cambió de nombre", () => {
    const renamed = edited("Ana | 3", [{ name: "Name", was: "Ana", typed: "Eva" }]);
    expect(rowAfter(renamed, listed("Luis | 3", "Eva | 3"))).toBe("Eva | 3");
  });
});

describe("compareFields", () => {
  const record = edited("Ana", [{ name: "Name", was: "Ana", typed: "Eva" }, { name: "Notes", was: "Likes tea" }]);
  it("avisa solo lo que nadie tocó y cambió", () => {
    expect(compareFields(record, [{ name: "Name", value: "Eva" }, { name: "Notes", value: "" }])?.lost).toEqual([{ name: "Notes", was: "Likes tea", now: "" }]);
    expect(compareFields(record, [{ name: "Name", value: "Eva" }, { name: "Notes", value: "Likes tea" }])?.lost).toEqual([]);
  });
  it("no concluye nada si el formulario no se abrió o llegó vacío", () => {
    expect(compareFields(record, [])).toBeUndefined();
    expect(compareFields(record, [{ name: "Name", value: "" }, { name: "Notes", value: "" }])).toBeUndefined();
  });
});
