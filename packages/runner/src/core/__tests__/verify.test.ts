import { describe, expect, it } from "vitest";
import type { Screen } from "../screen.js";
import { checkExpectation, checkValues, describeChange, diffViews, shows, type SentValue, type View } from "../verify.js";

const columns = ["Name", "Price", "Stock"];
const view = (rows: string[][], extra: Partial<View> = {}): View => ({ key: "/products", url: "http://x/products", lists: [{ columns, rows }], fields: [], text: [], partial: false, ...extra });
const hammer = ["Hammer", "$14.50", "40"];
const tape = ["Tape", "$6.25", "120"];
const sent = (o: Record<string, string>, previous = ""): SentValue[] => Object.entries(o).map(([field, value]) => ({ field, value, previous, group: 0, delivered: true }));
const screen: Screen = { url: "", title: "", headings: [], controls: [], lists: [], text: [], covered: false };

describe("shows", () => {
  it.each([["$29.90", "29.9"], ["$ 1.500,00", "1500"], ["1,234.50", "1234.5"], ["31/12/2026", "2026-12-31"], ["Córdoba Capital", "cordoba"]])("%s muestra %s", (text, value) => expect(shows(text, value)).toBe(true));
  it.each([["$29.00", "29.90"], ["150", "15"], ["Anabel", "Ana"], ["$1500", "150"]])("%s no muestra %s", (text, value) => expect(shows(text, value)).toBe(false));
});

describe("diffViews", () => {
  it("separa agregado, quitado y modificado, y no informa lo que no cambió", () => {
    const changes = diffViews(view([hammer, tape]), view([["Hammer", "$15.75", "40"], ["Wrench", "$29.90", "16"]]));
    expect(changes.map(describeChange)).toEqual([
      '[/products] Se modificó "Hammer": Price: "$14.50" → "$15.75"', "[/products] Se agregó: Name: Wrench | Price: $29.90 | Stock: 16", "[/products] Se quitó: Name: Tape | Price: $6.25 | Stock: 120",
    ]);
    expect(diffViews(view([hammer, tape]), view([tape, hammer]))).toEqual([]);
  });
  it("reconoce la misma fila aunque cambien casi todos sus datos", () => {
    expect(diffViews(view([hammer]), view([["Hammer", "$1.00", "2"]]))).toMatchObject([{ kind: "modified" }]);
  });
  it("ve dos filas iguales como dos cambios", () => {
    expect(diffViews(view([hammer]), view([hammer, tape, tape]))).toHaveLength(2);
  });
  it("ve la pérdida de un campo que nadie tocó", () => {
    const f = (value: string) => ({ fields: [{ name: "Notes", value }] });
    expect(diffViews(view([], f("Matte")), view([], f(""))).map(describeChange)).toEqual(['[/products] Cambió el campo "Notes": "Matte" → ""']);
  });
});

describe("checkValues", () => {
  const added = diffViews(view([hammer]), view([hammer, ["Wrench", "$29.00", "16"]]));
  it("acepta lo que se ve, marca lo distinto y avisa lo que la app no muestra", () => {
    expect(checkValues(sent({ Name: "Wrench", "Unit price": "29.90", Stock: "16", Notes: "Heavy" }), added, []).map((c) => c.result)).toEqual(["found", "different", "found", "not-shown"]);
  });
  it("no da por guardado un valor que solo aparece en otra fila que no cambió", () => {
    expect(checkValues(sent({ Name: "Hammer" }), [], [view([hammer])])[0]?.result).toBe("not-shown");
  });
  it("no culpa a la app si un envío posterior pudo cambiar el valor", () => {
    const [first] = sent({ Stock: "20" });
    const later = { field: "Quantity", value: "4", previous: "", group: 1, delivered: true };
    expect(checkValues([{ ...first!, field: "Stock" }, ...sent({ Name: "Wrench" }), later], added, [])[0]).toMatchObject({ result: "replaced", seen: "16" });
  });
  it("acepta un valor que ya era el mismo", () => {
    expect(checkValues([{ field: "Name", value: "Hammer", previous: "Hammer", group: 0, delivered: true }], [], [view([hammer])])[0]?.result).toBe("found");
  });
});

describe("checkExpectation", () => {
  const after = view([hammer]);
  const changes = diffViews(view([hammer, tape]), after);
  it.each([["removed", ["Tape"], true], ["removed", ["Hammer"], false], ["added", ["Tape"], false], ["present", ["Hammer", "40"], true], ["present", ["Hammer", "120"], false], ["absent", ["Tape"], true], ["removed", ["Tape", "agotado"], "partial"]] as const)(
    "%s %j → %s", (kind, values, ok) => expect(checkExpectation({ kind, values: [...values] }, changes, [after], screen).result).toBe(ok === true ? "met" : ok || "unmet"));
});
