import { describe, expect, it } from "vitest";
import type { StepResult } from "../act.js";
import type { Screen } from "../screen.js";
import { extras, redone, sentAgain, sentValues, rowStillOld, stillOld, suggestions, checkExpectations, checkValues, describeChange, diffViews, shows, viewKey, type Expectation, type SentValue, type View } from "../verify.js";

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

describe("sentValues, con sugerencias al escribir", () => {
  const control = (name: string, value = "", row?: string) => ({ id: 1, kind: "field" as const, name, value, ...(row ? { row } : {}) });
  const at = (...lists: string[][]): Screen => ({ ...screen, url: "http://x/", lists: lists.map((l) => ({ columns: [], rows: l.map((c, id) => ({ id, cells: [c] })) })) });
  const base = ["Milk", "Rice"];
  const act = (step: object, name: string, before: Screen, after: Screen, body?: string, row?: string) =>
    ({ step, status: "done", control: control(name, "", row), before, after, appeared: [], sent: body === undefined ? [] : [{ method: "POST", url: "http://x/api", status: 200, body, document: false }] }) as unknown as StepResult;
  const typed = act({ do: "fill", value: "Coffee" }, "Product", at(base), at(base, ["Coffee", "Coffee beans"]));
  const note = act({ do: "fill", value: "Coffee" }, "Note", at(base, ["Coffee", "Coffee beans"]), at(base));
  const save = act({ do: "click" }, "Save", at(base), at(base), '{"product_id":"","note":"Coffee"}');
  const added = (row: string[]) => diffViews(view([hammer]), view([hammer, row]));
  it("si no se eligió ninguna y lo escrito no viajó, otro campo con el mismo texto no lo prueba", () => {
    const sent = sentValues([typed, note, save]);
    expect(sent.map((s) => [s.field, s.delivered])).toEqual([["Product", false], ["Note", true]]);
    expect(checkValues(sent, added(["Coffee", "", "2"]), []).map((c) => c.result)).toEqual(["not-shown", "found"]);
    expect(checkValues(sent, added(["Coffee", "Coffee", "2"]), []).map((c) => c.result)).toEqual(["found", "found"]);
  });
  it("reconoce las sugerencias que muestran lo escrito, y no el resultado de un buscador", () => {
    expect(suggestions(typed)).toEqual(["Coffee", "Coffee beans"]);
    expect(suggestions(note)).toEqual([]);
    expect(suggestions(act({ do: "fill", value: "Milk" }, "Search", at(base), at(["Milk"])))).toEqual([]);
  });
  it("si se eligió una, lo escrito era para buscarla", () => {
    const pick = act({ do: "click" }, "Coffee beans", at(base, ["Coffee", "Coffee beans"]), at(base));
    expect(sentValues([typed, pick, save])).toEqual([]);
  });
  it("un buscador que achica la lista no es un dato", () => {
    expect(sentValues([act({ do: "fill", value: "Mi" }, "Search", at(base), at(["Milk"])), save])).toEqual([]);
  });
});

describe("stillOld", () => {
  const url = "http://x/issues/4";
  const page = (...headings: string[]) => view([], { key: viewKey(url), url, headings });
  const renamed = (previous: string): SentValue[] => [{ ...(sent({ Title: "Setup guide" }, previous)[0] as SentValue), by: { before: { ...screen, url } } as StepResult }];
  const old = (previous: string, from: View, to: View) => stillOld(renamed(previous), [{ from, to }]).map((x) => x.heading);
  it("nota que el título de la ficha volvió al valor de antes, aunque el historial muestre el nuevo", () => {
    expect(old("Install guide", page("Install guide #4"), page("Install guide #4"))).toEqual(["Install guide #4"]);
  });
  it("no acusa si el título cambió, si no mostraba ese dato o si el campo estaba vacío", () => {
    expect(old("Install guide", page("Install guide #4"), page("Setup guide #4"))).toEqual([]);
    expect(old("Install guide", page("Issue"), page("Issue"))).toEqual([]);
    const shared = [{ ...(renamed("Install guide")[0] as SentValue), by: { before: { ...screen, url, controls: [{ id: 1, kind: "field", name: "Name", value: "Install guide" }] } } as StepResult }];
    expect(stillOld(shared, [{ from: page("Install guide"), to: page("Install guide") }])).toEqual([]);
    expect(old("", page("Install guide #4"), page("Install guide #4"))).toEqual([]);
  });
});

describe("viewKey", () => {
  const key = (path: string) => viewKey(`http://x${path}`);
  it("distingue las pantallas de una app que usa siempre la misma dirección y cambia los parámetros", () => {
    const keys = ["/", "/?controller=Board&project_id=1", "/?controller=Task&task_id=1", "/?controller=Task&task_id=2", "/admin.php?page=users", "/admin.php?page=posts"].map(key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(key("/?task_id=1&controller=Task")).toBe(key("/?controller=Task&task_id=1"));
  });
  it.each(["/list?page=2", "/list?offset=20&limit=10", "/list?sort=name&order=asc", "/list?q=hammer", "/list?search=", "/list?csrf_token=abc", "/list#top"])("%s es la misma lista, vista de otra forma", (path) => expect(key(path)).toBe("/list"));
  it("conserva la ruta que va después del #, sin sus parámetros", () => expect(key("/app#/users?page=2")).toBe("/app#/users"));
});

describe("diffViews", () => {
  it("separa agregado, quitado y modificado, y no informa lo que no cambió", () => {
    const changes = diffViews(view([hammer, tape]), view([["Hammer", "$15.75", "40"], ["Wrench", "$29.90", "16"]]));
    expect(changes.map(describeChange)).toEqual([
      '[/products] Se modificó "Hammer": Price: "$14.50" → "$15.75"', "[/products] Se agregó: Name: Wrench | Price: $29.90 | Stock: 16", "[/products] Se quitó: Name: Tape | Price: $6.25 | Stock: 120",
    ]);
    expect(diffViews(view([hammer, tape]), view([tape, hammer]))).toEqual([]);
  });
  it("no da por quitada la única fila que queda, aunque ya no se lea como lista", () => {
    const after = view([], { lists: [], text: ["$14.50", "40"], names: ["Hammer"] });
    expect(diffViews(view([hammer, tape]), after).filter((c) => c.kind === "removed").map(describeChange)).toEqual(["[/products] Se quitó: Name: Tape | Price: $6.25 | Stock: 120"]);
  });
  it("reconoce cada lista aunque aparezca otra antes", () => {
    const list = (...rows: string[]) => ({ columns: [], rows: rows.map((r) => [r, "House"]) });
    const [a, b] = [list("Fix the tap", "Paint"), list("Fix the tap", "Paint", "Clean")];
    expect(diffViews(view([], { lists: [a] }), view([], { lists: [list("Garden"), b] })).map(describeChange)).toEqual(["[/products] Se agregó: Clean | House", "[/products] Se agregó: Garden | House"]);
  });
  it("no confunde filas nuevas con las que ya estaban, aunque todas empiecen con una casilla", () => {
    const row = (title: string, age: string) => ["[ ]", title, "opened by", age, "demo"];
    const changes = diffViews(view([row("Dark mode", "1 minute ago"), row("Login", "1 minute ago")]), view([row("Wishlist", "now"), row("Dark mode", "2 minutes ago"), row("Login", "2 minutes ago")]));
    expect(changes.map((c) => [c.kind, "row" in c ? c.row[1] : "to" in c ? c.to[1] : ""])).toEqual([["modified", "Dark mode"], ["modified", "Login"], ["added", "Wishlist"]]);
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
  // Una pantalla nueva con la misma ruta puede ser la misma lista con otro filtro: lo que ya se leía no prueba nada.
  it("en una ruta ya vista solo acepta lo que no se leía antes del envío", () => {
    const at = (query: string, text: string[]): Screen => ({ ...screen, url: `http://x/${query}`, text });
    const save = (before: string[]): StepResult => ({ step: { do: "click", target: { kind: "button", name: "Save" } }, status: "done", detail: "", sent: [{ method: "POST", url: "http://x/", status: 200 }], appeared: [], before: at("?new=1", before), after: at("?task=6", ["Lima"]) }) as unknown as StepResult;
    const check = (before: string[]) => {
      const by = save(before);
      const typed = sent({ City: "Lima" }).map((s) => ({ ...s, by }));
      return checkValues(typed, [], [view([], { key: viewKey(by.after.url), url: by.after.url, lists: [], text: ["Lima"] })], [by])[0]?.result;
    };
    expect(check([])).toBe("found");
    expect(check(["Lima"])).toBe("not-shown");
  });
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
  it("acepta lo que muestra la ficha a la que llevó el envío, no lo que se ve en una pantalla ya conocida o en su dirección", () => {
    const at = (url: string): Screen => ({ ...screen, url });
    const step = (from: string, to: string) => ({ step: { do: "click", target: { name: "Save" } }, status: "done", detail: "", sent: [], appeared: [], before: at(from), after: at(to) }) as StepResult;
    const by = step("http://x/issues/new", "http://x/issues/5");
    const notes = sent({ Notes: "Heavy duty" }).map((s) => ({ ...s, by }));
    const page = (path: string) => [{ ...view([]), key: path.split("?")[0]!, url: `http://x${path}`, text: ["Notes: Heavy duty"] }];
    expect(checkValues(notes, [], page("/issues/5"), [by])[0]?.result).toBe("found");
    expect(checkValues(notes, [], page("/issues/5"), [step("http://x/", "http://x/issues/5"), by])[0]?.result).toBe("not-shown");
    expect(checkValues(notes, [], page("/issues/5?notes=Heavy+duty"), [by])[0]?.result).toBe("not-shown");
    expect(checkValues(notes, [], page("/issues"), [by])[0]?.result).toBe("not-shown");
  });
  it("escribir el nombre de lo que se borra es una confirmación", () => {
    expect(checkValues(sent({ Confirm: "Tape" }), diffViews(view([hammer, tape]), view([hammer])), [])[0]?.result).toBe("found");
  });
  it("acepta un valor que ya era el mismo", () => {
    expect(checkValues([{ field: "Name", value: "Hammer", previous: "Hammer", group: 0, delivered: true }], [], [view([hammer])])[0]?.result).toBe("found");
  });
});

describe("lo que no es un dato del registro", () => {
  const url = "http://x/books/1";
  const at = (step: object, control: object, before: Partial<Screen> = {}, sent: object[] = []) => ({ step, status: "done", control, before: { ...screen, url, ...before }, after: { ...screen, url }, appeared: [], sent }) as unknown as StepResult;
  const save = at({ do: "click" }, { kind: "button", name: "Save" }, {}, [{ method: "PATCH", url, status: 200, body: '{"genre":"Essay"}', document: false }]);
  it("los datos del acceso escritos otra vez en un aviso que se cerró", () => {
    const login = { controls: [{ id: 1, kind: "field" as const, name: "Password", secret: true }] };
    const typed = (value: string) => at({ do: "fill", value }, { kind: "field", name: "Email" });
    const enter = at({ do: "fill", value: "a@b.test" }, { kind: "field", name: "Email" }, login);
    expect(sentValues([enter, typed("a@b.test"), save])).toEqual([]);
    expect(sentValues([enter, typed("c@d.test"), save])).toMatchObject([{ value: "c@d.test", delivered: false }]);
  });
  it("la casilla que habilita el campo que se completó", () => {
    const enable = at({ do: "check" }, { kind: "check", name: "Genre", checked: false });
    const genre = at({ do: "fill", value: "Essay" }, { kind: "field", name: "Select an item...", place: "Genre" });
    expect(sentValues([enable, genre, save]).map((s) => s.value)).toEqual(["Essay"]);
    expect(sentValues([enable, save]).map((s) => s.field)).toEqual(["Genre"]);
  });
});

describe("rowStillOld", () => {
  const list = { ...screen, url: "http://x/tickets" };
  const form = (on: string): Screen => ({ ...screen, url: "http://x/tickets/3", controls: ["Open", "Closed"].map((name, id) => ({ id, kind: "radio" as const, name, checked: name === on })) });
  const at = (step: object, control: object, before: Screen, after: Screen, sent: object[] = []) => ({ step, status: "done", control, before, after, appeared: [], sent }) as unknown as StepResult;
  const open = at({ do: "click" }, { id: 1, kind: "link", name: "3. Cannot sign in", row: "[ ] | 3. Cannot sign in | Open" }, list, form("Open"));
  const choose = at({ do: "click" }, form("Open").controls[1] as object, form("Open"), form("Closed"));
  const save = at({ do: "click" }, { id: 2, kind: "button", name: "Save" }, form("Closed"), form("Open"), [{ method: "POST", url: "http://x/tickets/3/update", status: 302, document: true }]);
  const all = [open, choose, save];
  const after = (...row: string[]) => [{ from: view([["[ ]", "3. Cannot sign in", "Open"]]), to: view([["[ ]", "4. Refund", "Open"], ["[ ]", ...row]]) }];
  it("la fila del registro sigue con la opción de antes, aunque un historial diga que cambió", () => {
    expect(rowStillOld(all, sentValues(all), after("3. Cannot sign in", "Open"))).toEqual([expect.objectContaining({ was: "Open" })]);
  });
  it("no avisa si la fila muestra la nueva, ya no está, o antes no mostraba la de antes", () => {
    expect(rowStillOld(all, sentValues(all), after("3. Cannot sign in", "Closed"))).toEqual([]);
    expect(rowStillOld(all, sentValues(all), after("3. Cannot sign in", "Closed", "Open"))).toEqual([]);
    expect(rowStillOld(all, sentValues(all), after("5. Laptop", "Open"))).toEqual([]);
  });
});

describe("una casilla que lleva el título de su campo", () => {
  const url = "http://x/books/2";
  const box = (value: string) => view([], { key: viewKey(url), url, fields: [{ name: "In Print: Enabled", value }, { name: "Pages", value: "96" }] });
  const step = { step: { do: "uncheck" }, status: "done", control: { id: 1, kind: "check", name: "Enabled", place: "In Print", checked: true }, before: { ...screen, url }, after: { ...screen, url }, appeared: [], sent: [] } as unknown as StepResult;
  const save = { ...step, step: { do: "click" }, control: { id: 2, kind: "button", name: "Save" }, sent: [{ method: "PATCH", url, status: 200, body: "{}", document: false }] } as unknown as StepResult;
  it("se comprueba por ese nombre", () => {
    expect(checkValues(sentValues([step, save]), [], [box("sin marcar")], [step, save])[0]?.result).toBe("found");
    expect(checkValues(sentValues([step, save]), [], [box("marcado")], [step, save])[0]?.result).toBe("different");
  });
  it("lo esperado, dicho con otras palabras, queda para la revisión; otro campo no cuenta", () => {
    const changes = diffViews(box("marcado"), box("sin marcar"));
    const check = (...values: string[]) => checkExpectations([{ kind: "modified", values }], changes, [box("sin marcar")], screen)[0]?.result;
    expect(check("Salt and Stone", "In Print: no")).toBe("partial");
    expect(check("Salt and Stone", "not in print")).toBe("partial");
    expect(check("Salt and Stone", "Genre: Poetry")).toBe("unmet");
  });
});

describe("checkExpectations", () => {
  const after = view([hammer]);
  const changes = diffViews(view([hammer, tape]), after);
  it.each([["removed", ["Tape"], true], ["removed", ["Hammer"], false], ["added", ["Tape"], false], ["present", ["Hammer", "40"], true], ["present", ["Hammer", "120"], false], ["absent", ["Tape"], true], ["removed", ["Tape", "agotado"], "partial"]] as const)(
    "%s %j → %s", (kind, values, ok) => expect(checkExpectations([{ kind, values: [...values] }], changes, [after], screen)[0]?.result).toBe(ok === true ? "met" : ok || "unmet"));

  const order = diffViews(view([hammer]), view([hammer, ["Hose", "3", "Urgent"]]));
  it("un alta no prueba además un cambio que nadie vio", () => {
    const both = checkExpectations([{ kind: "added", values: ["Hose", "3"] }, { kind: "modified", values: ["Hose", "agotado"] }], order, [], screen);
    expect(both.map((c) => c.result)).toEqual(["met", "unmet"]);
  });
  it("un número esperado que no se ve no se da por bueno, salvo que se haya enviado", () => {
    const expected = [{ kind: "modified" as const, values: ["Hose", "19"] }];
    expect(checkExpectations(expected, order, [], screen)[0]?.result).toBe("unmet");
    expect(checkExpectations(expected, order, [], screen, ["19"])[0]?.result).toBe("partial");
  });
});

describe("lo que se ve en la ficha de un registro", () => {
  const expected = [{ kind: "present" as const, values: ["Choose a logo", "Blue or green?"] }];
  const check = (headings: string[], text: string[]) => checkExpectations(expected, [], [], { ...screen, headings, text })[0]?.result;
  it("el nombre en el título y el dato en otra parte no se descarta, pero tampoco se da por probado", () => {
    expect(check(["Task #3", "Choose a logo"], ["Blue or green?"])).toBe("partial");
    expect(check(["Task #3", "Choose a logo"], ["Red"])).toBe("unmet");
    expect(check(["All tasks"], ["Choose a logo", "Blue or green?"])).toBe("unmet");
  });
});

describe("redone", () => {
  const form = () => ({ before: { ...screen, url: "http://x/products" } }) as unknown as StepResult;
  const [first, remove, second] = [form(), form(), form()];
  const pipe = ["Pipe", "$29.90", "16"];
  const add = (by: StepResult, group: number) => sent({ Name: "Pipe", Price: "29.90" }).map((s) => ({ ...s, group, by }));
  const at = (step: number, ...rows: string[][]) => ({ at: step, url: "http://x/products?ok=1", lists: [{ rows }] });
  const now = (...rows: string[][]) => diffViews(view([hammer]), view([hammer, ...rows]));
  const steps = [first, remove, second];
  it("avisa si hubo que borrar una repetida, o borrar y cargar de nuevo", () => {
    expect(redone(add(first, 0), [at(-1, hammer), at(0, hammer, pipe, pipe), at(1, hammer, pipe)], now(pipe), steps)).toEqual(["Pipe"]);
    expect(redone([...add(first, 0), ...add(second, 1)], [at(0, hammer, pipe), at(1, hammer)], now(pipe), steps)).toEqual(["Pipe"]);
  });
  it("no avisa por un alta normal, por dos altas iguales a propósito ni por reintentar una que no entró", () => {
    expect(redone(add(first, 0), [at(0, hammer, pipe)], now(pipe), steps)).toEqual([]);
    expect(redone([...add(first, 0), ...add(second, 1)], [at(0, hammer, pipe), at(2, hammer, pipe, pipe)], now(pipe, pipe), steps)).toEqual([]);
    expect(redone([...add(first, 0), ...add(second, 1)], [at(0, hammer), at(2, hammer, pipe)], now(pipe), steps)).toEqual([]);
  });
});

describe("sentAgain", () => {
  const by = (url: string, controls: Record<string, string>) => ({ before: { ...screen, url, controls: Object.entries(controls).map(([name, value], id) => ({ id, kind: "field", name, value })) } }) as unknown as StepResult;
  const at = (group: number, form: StepResult, o: Record<string, [string, string]>): SentValue[] => Object.entries(o).map(([field, [previous, value]]) => ({ field, value, previous, group, delivered: true, by: form }));
  const add = by("http://x/orders", {});
  it("dos altas que comparten un dato no son una corrección", () => {
    const orders = [...at(0, add, { Customer: ["Choose…", "Carlos"], Product: ["", "Mouse"] }), ...at(1, add, { Customer: ["Choose…", "Carlos"], Product: ["", "Headset"] })];
    expect(sentAgain(orders)).toEqual([]);
  });
  it("volver a cargar en la ficha lo que la app guardó mal o perdió, sí", () => {
    const edit = by("http://x/orders/1", { Product: "Mouse", Note: "Gift" });
    const first = at(0, add, { Product: ["", "Mouse"], Note: ["", "Gift"], Price: ["", "29.90"] });
    expect(sentAgain([...first, ...at(1, edit, { Note: ["", "Gift"] })])).toMatchObject([{ kept: "" }]);
    expect(sentAgain([...first, ...at(1, edit, { Price: ["29", "29.90"] })])).toMatchObject([{ kept: "29" }]);
  });
});

describe("extras", () => {
  const clicked = (row?: string): StepResult => ({ step: { do: "click", target: { name: "Delete" } }, control: { id: 1, kind: "button", name: "Delete", ...(row ? { row } : {}) } }) as unknown as StepResult;
  const asked = (name: string) => name === "Tape";
  const pipe = ["Pipe", "$9", "1"];
  it("cuenta los registros iguales contra las veces que se enviaron", () => {
    const twice = diffViews(view([hammer]), view([hammer, pipe, pipe]));
    expect(extras(twice, [], sent({ Name: "Pipe" }), [], asked).repeated).toEqual(['"Pipe" quedó 2 veces y se envió 1']);
    const again = [...sent({ Name: "Pipe" }), ...sent({ Name: "Pipe" }).map((s) => ({ ...s, group: 1 }))];
    expect(extras(twice, [], again, [], asked).repeated).toEqual([]);
    expect(extras(twice, [], [], [], asked).repeated).toEqual([]);
  });
  it("avisa si se creó otro registro con el nombre de uno que ya estaba, salvo que se esperara agregarlo", () => {
    const twin = view([hammer, tape, ["Tape", "", "0"]]);
    const made = diffViews(view([hammer, tape]), twin);
    const again = (...expect: Expectation[]) => extras(made, [twin], sent({ Name: "Tape" }), [], asked, expect).again;
    expect(again({ kind: "modified", values: ["Hammer", "Tape"] })).toEqual(["Tape"]);
    expect(again({ kind: "added", values: ["Tape"] })).toEqual([]);
    const other = view([hammer, tape, pipe]);
    expect(extras(diffViews(view([hammer, tape]), other), [other], sent({ Name: "Pipe" }), [], asked, [{ kind: "modified", values: ["Hammer"] }]).again).toEqual([]);
  });
  it("no toma como repetida la misma fila en dos listas de la pantalla", () => {
    const two = (...rows: string[][]) => view([], { lists: [{ columns: ["Name", "Price", "Stock"], rows }, { columns: ["Name", "Price", "Stock"], rows }] });
    expect(extras(diffViews(two(hammer), two(hammer, pipe)), [], sent({ Name: "Pipe" }), [], asked).repeated).toEqual([]);
  });
  it("avisa la fila que se fue junto con la que se tocó, salvo que el objetivo la nombre o se haya borrado todo", () => {
    const left = view([pipe]);
    const gone = diffViews(view([hammer, tape, pipe]), left);
    expect(extras(gone, [left], [], [clicked("Tape | $6.25 | 120")], asked).alsoGone).toEqual(["Hammer"]);
    expect(extras(gone, [left], [], [clicked("Tape | $6.25 | 120")], () => true).alsoGone).toEqual([]);
    expect(extras(gone, [left], [], [clicked()], asked).alsoGone).toEqual([]);
  });
  it("no acusa si la lista entera dejó de estar o quedó a medio leer", () => {
    const touched = [clicked("Tape | $6.25 | 120")];
    const none = view([], { lists: [], text: ["404 Not Found"] });
    expect(extras(diffViews(view([hammer, tape]), none), [none], [], touched, asked).alsoGone).toEqual([]);
    // Queda uno solo y la app lo dibuja de otra forma: la lista que quedó es otra, pero su nombre sigue a la vista.
    const alone = view([["5", "Stock"]], { names: ["#1", "Hammer"] });
    const numbered = ["#1 Hammer", "$12.50", "85"];
    expect(extras(diffViews(view([numbered, tape]), alone), [alone], [], touched, asked).alsoGone).toEqual([]);
    const without = view([["5", "Stock"]], { names: ["#3"] });
    expect(extras(diffViews(view([numbered, tape]), without), [without], [], touched, asked).alsoGone).toEqual(["#1 Hammer"]);
    const half = view([pipe], { partial: true });
    expect(extras(diffViews(view([hammer, tape, pipe]), half), [half], [], touched, asked).alsoGone).toEqual([]);
  });
});
