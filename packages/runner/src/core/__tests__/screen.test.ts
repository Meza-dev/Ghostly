import { chromium, type Browser, type Page } from "playwright";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { describeScreen, findControl, readScreen, targetOf, type Screen } from "../screen.js";
import { fieldsOf } from "../verify.js";

let browser: Browser;
let page: Page;
beforeAll(async () => {
  browser = await chromium.launch();
  page = await browser.newPage();
});
afterAll(() => browser.close());

const show = async (html: string): Promise<Screen> => {
  await page.setContent(html);
  return (await readScreen(page)).screen;
};
const names = (s: Screen) => s.controls.map((c) => `${c.kind}:${c.name}`);

describe("readScreen", () => {
  it("nombra los controles como los lee una persona, sin data-testid", async () => {
    const s = await show(`<form><label for="a">Nombre</label><input id="a" value="Ana">
      <label>Correo <input type="email"></label><input placeholder="Buscar"><p>Teléfono</p><input name="tel">
      <label><input type="checkbox" checked> Activo</label><button aria-label="Cerrar">✕</button><a href="/x">Ver</a></form>`);
    expect(names(s)).toEqual(["field:Nombre", "field:Correo", "field:Buscar", "field:Teléfono", "check:Activo", "button:Cerrar", "link:Ver"]);
    expect(s.controls[0]?.value).toBe("Ana");
    expect(s.controls[1]?.format).toBe("email");
    expect(s.controls[4]?.checked).toBe(true);
  });

  it("nunca muestra el contenido de un campo secreto", async () => {
    const s = await show(`<label>Clave <input type="password" value="hunter2"></label><label>API token <input value="abc123"></label>`);
    expect(JSON.stringify(s)).not.toMatch(/hunter2|abc123/);
    expect(s.controls.map((c) => c.value)).toEqual(["[oculto]", "[oculto]"]);
  });

  it("lee una tabla y distingue los botones iguales por su fila", async () => {
    const s = await show(`<table><thead><tr><th>Nombre</th><th>Ciudad</th><th></th></tr></thead><tbody>
      <tr><td>Ana</td><td>Rosario</td><td><button>Editar</button></td></tr><tr><td>Luis</td><td>Salta</td><td><button>Editar</button></td></tr></tbody></table>`);
    expect(s.lists).toEqual([{ columns: ["Nombre", "Ciudad", ""], rows: [{ id: 1, cells: ["Ana", "Rosario", ""] }, { id: 2, cells: ["Luis", "Salta", ""] }] }]);
    expect(findControl(s, { name: "Editar" })).toMatchObject({ problem: "ambiguous" });
    expect(findControl(s, { name: "Editar", row: "Luis" })).toMatchObject({ control: { id: 2, row: "Luis | Salta" } });
  });

  it("lee tarjetas repetidas como filas, y no confunde los campos de un formulario con datos", async () => {
    const card = (n: string) => `<div class="card"><h3>${n}</h3><p>${n}@x.test</p><button>Quitar</button></div>`;
    const s = await show(`<div>${card("Uno")}${card("Dos")}</div><form><div class="f"><label>A <input></label></div><div class="f"><label>B <input></label></div></form>`);
    expect(s.lists.map((l) => l.rows.map((r) => r.cells))).toEqual([[["Uno", "Uno@x.test"], ["Dos", "Dos@x.test"]]]);
  });

  it("lee un tablero armado como tabla: cada tarjeta es una fila de su columna", async () => {
    const card = (n: number, name: string, color = "red") => `<div class="card ${color}"><div>#${n}</div><div><a href="/${n}">${name}</a></div></div>`;
    const board = (...columns: string[][]) => `<table><tr><th>To do 2</th><th>Doing 1</th><th>Done</th></tr><tr>${columns.map((c) => `<td><div class="list">${c.join("")}</div><div class="folded" hidden>x</div></td>`).join("")}</tr></table>`;
    const lists = (s: Screen) => s.lists.map((l) => [l.columns.join(), ...l.rows.map((r) => r.cells.join("|"))]);
    expect(lists(await show(board([card(1, "Paint"), card(2, "Sweep", "blue")], [card(3, "Wash")], [])))).toEqual([["To do", "#1|Paint", "#2|Sweep"], ["Doing", "#3|Wash"]]);
    expect(lists(await show(board([card(1, "Paint")], [card(3, "Wash")], [card(2, "Sweep")])))).toEqual([["To do", "#1|Paint"], ["Doing", "#3|Wash"], ["Done", "#2|Sweep"]]);
  });
  it("no toma por tablero una tabla con una sola fila, aunque sus celdas tengan la misma envoltura", async () => {
    const s = await show(`<table><tr><th>Name</th><th>City</th><th></th></tr><tr>${["Ana", "Lima", '<a href="/1">Edit</a>'].map((c) => `<td><div class="cell"><span>${c}</span></div></td>`).join("")}</tr></table>`);
    expect(s.lists.map((l) => [l.columns, l.rows.map((r) => r.cells)])).toEqual([[["Name", "City", ""], [["Ana", "Lima", "Edit"]]]]);
  });
  it("si una sección plegable tiene una tabla, lee la tabla y no la sección como una fila", async () => {
    const s = await show(`<section class="fold"><div>Notes</div><p><a href="/n">Two lines</a></p></section><section class="fold"><div>Steps</div><table><tr><th>Title</th><th>Who</th></tr><tr><td><a href="/1">Draft</a></td><td>Ana</td></tr></table></section>`);
    expect(s.lists.map((l) => [l.columns, l.rows.map((r) => r.cells)])).toEqual([[["Title", "Who"], [["Draft", "Ana"]]]]);
  });

  it("lee y usa un formulario que está en una página interna, dentro de un diálogo", async () => {
    const form = `<form><label>Task <input></label><select aria-label='Group'><option>None</option><option>Home</option></select><button type=button onclick='document.title=this.form[0].value+this.form[1].value'>Save</button><div style='height:900px'></div><button type=button>Far</button></form><table><tr><th>Step</th></tr><tr><td>First</td></tr></table>`;
    await show(`<button>Behind</button><div style="position:fixed;inset:0;background:#0008"><div style="margin:60px;background:#fff"><iframe style="width:500px;height:300px" srcdoc="${form}"></iframe><button>Close</button></div></div>`);
    await page.waitForFunction(() => document.querySelector("iframe")?.contentDocument?.querySelector("table"));
    const { screen: s, elementOf } = await readScreen(page);
    expect(names(s)).toEqual(["field:Task", "select:Group", "button:Save", "button:Far", "button:Close"]);
    expect(s.lists.map((l) => l.rows.map((r) => r.cells))).toEqual([[["First"]]]);
    const el = async (name: string) => elementOf(s.controls.find((c) => c.name === name) as Screen["controls"][number]);
    await (await el("Task")).fill("Paint", { timeout: 2000 });
    await (await el("Group")).selectOption("Home", { timeout: 2000 });
    await (await el("Save")).click({ timeout: 2000 });
    expect(await page.frames()[1]?.title()).toBe("PaintHome");
  });
  it("ofrece lo que quedó más abajo en un menú con su propio desplazamiento", async () => {
    const s = await show(`<div style="position:fixed;top:0;height:100px;width:200px;overflow-y:auto"><a href="/a">Top</a><div style="height:96px"></div><a href="/b">Bottom</a></div><div style="position:fixed;top:100px;height:60px;width:200px;background:#ccc">Footer</div>`);
    expect(names(s)).toEqual(["link:Top", "link:Bottom"]);
    const menu = (height: number) => `<ul style="position:fixed;top:0;height:${height}px;width:200px;overflow:hidden;margin:0"><li style="height:${height}px"><a href="/a">Top</a></li><li><a href="/b">Bottom</a></li></ul><div style="position:fixed;top:${height}px;height:60px;width:200px;background:#ccc">Footer</div>`;
    expect(names(await show(menu(120)))).toEqual(["link:Top", "link:Bottom"]);
    expect(names(await show(menu(40)))).toEqual(["link:Top"]);
  });
  it("lee una tabla dentro de un contenedor sin caja propia, y ofrece abrir la fila que se abre con un clic", async () => {
    const row = (name: string) => `<tr style="cursor:pointer"><td><button role="checkbox" aria-pressed="${name === "Ana"}"></button></td><td>${name}</td><td>Chile</td></tr>`;
    const s = await show(`<div style="display:contents"><table><tr><th></th><th>Name</th><th>Country</th></tr>${row("Ana")}${row("Luis")}</table></div>`);
    expect(s.lists[0]?.rows.map((r) => r.cells.filter((c) => c && !c.startsWith("[")))).toEqual([["Ana", "Chile"], ["Luis", "Chile"]]);
    expect(s.controls.filter((c) => c.kind === "link").map((c) => c.name)).toEqual(["Ana", "Luis"]);
    expect(s.controls.filter((c) => c.kind === "check").map((c) => c.checked)).toEqual([true, false]);
    const keyed = await show(`<table><thead><tr><th>Name</th><td><button>Add</button></td></tr></thead><tbody><tr tabindex="0"><td>Ana</td><td><button>x</button></td></tr></tbody></table>`);
    expect(keyed.lists.map((l) => [l.columns[0], l.rows.length])).toEqual([["Name", 1]]);
    expect(names(keyed)).toContain("link:Ana");
    const linked = await show(`<table>${["Ana", "Luis"].map((n) => `<tr style="cursor:pointer"><td>1</td><td><a href="/x">${n}</a></td></tr>`).join("")}</table>`);
    expect(names(linked)).toEqual(["link:Ana", "link:Luis"]);
  });
  it("nombra una casilla suelta por el texto de su derecha, pero no la de una fila", async () => {
    const s = await show(`<div><div><button role="checkbox" style="width:20px;height:20px"></button><button>In Print</button></div><div><textarea></textarea></div></div><table>${["Ana", "Luis"].map((n) => `<tr><td><button role="checkbox" style="width:20px;height:20px"></button></td><td>${n}</td></tr>`).join("")}</table>`);
    expect(s.controls.filter((c) => c.kind === "check").map((c) => c.name)).toEqual(["In Print", "(sin nombre)", "(sin nombre)"]);
  });
  it("una casilla \"Enabled\" dice de qué es si tiene un título arriba", async () => {
    const s = await show(`<div><div class="title"><button>In Print</button></div><div><button role="checkbox" aria-pressed="true">Enabled</button></div></div>
      <form><div><label>Password <input type="password"></label></div><div><label><input type="checkbox">Remember me</label></div></form>`);
    expect(s.controls.filter((c) => c.kind === "check").map((c) => [c.place, c.name])).toEqual([["In Print", "Enabled"], [undefined, "Remember me"]]);
  });
  it("lee la lista de un panel flotante colgado de cajas sin tamaño", async () => {
    const s = await show(`<div style="height:0"><div style="height:0"><div style="position:fixed;top:0;right:0;width:400px;height:300px"><table><tr><th>Name</th><th>City</th></tr><tr><td>Ana</td><td>Salta</td></tr></table></div></div></div>`);
    expect(s.lists[0]?.rows[0]?.cells).toEqual(["Ana", "Salta"]);
    expect((await show(`<button data-tooltip="iyepWPoHXpSiyNGlYYeKV" style="width:20px;height:20px"></button><button title="ClearSelection" style="width:20px;height:20px"></button>`)).controls.map((c) => c.name)).toEqual(["(sin nombre)", "ClearSelection"]);
  });
  it("un botón con otros botones adentro muestra un dato: lleva el nombre del campo que tiene arriba", async () => {
    const s = await show(`<div><div><button>Author</button></div><div><button id="v"></button></div></div><div><button>Other</button></div>
      <script>v.append("Alice Moreno"); const x = document.createElement("button"); x.textContent = "x"; x.title = "Clear"; v.append(x)</script>`);
    expect(s.controls.find((c) => c.name.startsWith("Alice Moreno"))).toMatchObject({ kind: "button", place: "Author" });
    expect(fieldsOf(s)).toEqual([{ name: "Author", value: "Alice Moreno" }]);
  });
  it("nombra un campo por el título de su recuadro y un ícono por su dibujo, nunca por una clave inventada", async () => {
    const field = (title: string, input: string) => `<div><div><button>${title}</button></div><div><div><div>${input}</div></div></div></div>`;
    const s = await show(field("Pages", "<input>") + field("Genre", `<input readonly placeholder="Select an item...">`) + `<button data-tooltip="tsCZAPsME-xrzTExe3dwe"><i data-icon="check">x</i></button><button data-tooltip="tsCZAPsME-xrzTExe3dwe" style="width:20px;height:20px"><i data-icon="check"></i></button>`);
    const fields = s.controls.filter((c) => c.kind === "field");
    expect(fields.map((c) => c.name)).toEqual(["Pages", "Select an item..."]);
    expect(fields[1]?.place).toBe("Genre");
    expect(s.controls.at(-1)?.name).toBe("icono check");
    expect(names(await show(`<div><span>3 Items</span><a href="/new" style="display:inline-block;width:20px;height:20px"><i data-icon="add"></i></a></div>`))).toEqual(["link:icono add"]);
  });
  it("ofrece lo que pasa por debajo de una barra pegada al borde, pero no lo que tapa otra cosa", async () => {
    const s = await show(`<div style="height:650px"></div><button style="display:block;height:40px">Under bar</button><div style="height:900px"></div><div style="position:fixed;bottom:0;left:0;width:100%;height:80px;background:#ccc"><button>Save</button></div>`);
    expect(names(s)).toEqual(["button:Under bar", "button:Save"]);
    const box = await show(`<button>Hidden</button><div style="height:900px"></div><div style="position:fixed;top:0;left:0;width:400px;height:300px;background:#ccc"><button>In box</button></div>`);
    expect(names(box)).toEqual(["button:In box"]);
  });
  it("no ofrece una lista escondida aunque su etiqueta se vea, pero sí una casilla que se marca por su etiqueta", async () => {
    const s = await show(`<label for="p">Product</label><input aria-label="Product"><select id="p" style="display:none"><option>Milk</option></select><label>Paid <input type="checkbox" style="display:none"></label>`);
    expect(names(s)).toEqual(["field:Product", "check:Paid"]);
  });
  it("nombra un botón que es solo un dibujo por su ayuda o por su ícono", async () => {
    const s = await show(`<button title="" data-original-title="Clear filter"><i class="fa-solid fa-xmark"></i></button><a href="#"><i class="fa-solid fa-fw fa-wrench">.</i></a><button><svg width="9" height="9"><use href="/all.svg#trash-can"></use></svg></button><button><img width="9" height="9"></button>`.replace(">.<", "><"));
    await page.addStyleTag({ content: "i { display: inline-block; width: 9px; height: 9px }" });
    expect(names((await readScreen(page)).screen)).toEqual(["button:Clear filter", "link:icono wrench", "button:icono trash can", "button:(sin nombre)"]);
    expect(s.covered).toBe(false);
  });
  it("una celda a todo el ancho es un título de grupo o un aviso, no un registro; si tiene un botón, sí", async () => {
    const table = (rows: string) => `<table><tr><th>Item</th><th>Amount</th></tr>${rows}</table>`;
    const s = await show(table(`<tr><td colspan="2">Ungrouped</td></tr><tr><td>Candles</td><td>1</td></tr><tr><td colspan="2">Details <button>Open</button></td></tr>`));
    expect(s.lists.map((l) => l.rows.map((r) => r.cells))).toEqual([[["Candles", "1"], ["Details"]]]);
    expect(s.text).toEqual(["Ungrouped"]);
    expect((await show(table(`<tr><td colspan="2">No data</td></tr>`))).lists).toEqual([]);
  });
  it("con un diálogo abierto solo ofrece lo que se puede usar, aunque el diálogo no esté marcado como tal", async () => {
    const s = await show(`<button>Eliminar</button><div style="height:3000px"></div><button>Abajo</button>
      <div style="position:fixed;inset:0;background:#0008"><div style="background:#fff"><p>¿Eliminar a Ana?</p><button>Cancelar</button><button data-testid="confirm-ok">Confirmar</button></div></div>`);
    expect(s.covered).toBe(true);
    expect(names(s)).toEqual(["button:Cancelar", "button:Confirmar"]);
    expect(s.text).toContain("¿Eliminar a Ana?");
  });

  it("incluye lo que quedó fuera de la ventana cuando nada lo tapa", async () => {
    expect(names(await show(`<div style="height:3000px"></div><button>Abajo</button>`))).toEqual(["button:Abajo"]);
  });

  it("reconoce elementos clickeables sin rol", async () => {
    expect(names(await show(`<div style="cursor:pointer"><span>Abrir panel</span></div><div>Texto</div>`))).toEqual(["button:Abrir panel"]);
  });

  it("numera los controles y muestra opciones en el texto para la IA", async () => {
    const text = describeScreen(await show(`<label>Rubro <select><option>Uno</option><option selected>Dos</option></select></label><button disabled>Guardar</button>`));
    expect(text).toContain('[1] lista "Rubro" = "Dos" opciones: "Uno", "Dos"');
    expect(text).toContain('[2] botón "Guardar" deshabilitado');
  });
});

describe("findControl", () => {
  it("encuentra el mismo control después de que la página se vuelve a dibujar", async () => {
    const html = (extra: string) => `<ul>${extra}<li>Ana <button>Ver</button></li><li>Luis <button>Ver</button></li></ul>`;
    const before = await show(html(""));
    const luis = targetOf(before, before.controls[1]!);
    const after = await show(html("<li>Zoe <button>Ver</button></li>"));
    expect(findControl(after, luis)).toMatchObject({ control: { id: 3, row: "Luis" } });
  });

  it("el número que elige la IA siempre lleva a ese control, aunque otros se llamen igual", async () => {
    const s = await show(`<div><a href="/2">House</a></div><section aria-label="Top" role="region"><a href="/9">House</a></section><ul><li><a href="/2">House</a> <a href="/t1">Paint</a></li><li><a href="/2">House</a> <a href="/t2">Paint</a></li></ul>`);
    expect(s.controls.filter((c) => c.name === "House")).toHaveLength(4);
    for (const c of s.controls) expect(findControl(s, targetOf(s, c))).toEqual({ control: c });
    expect(targetOf(s, s.controls[0]!)).toMatchObject({ loose: true });
  });
  it("lee como texto un editor que está en modo lectura", async () => {
    const s = await show(`<div role="textbox" contenteditable="false" aria-label="Editor"><p>Ask Tom first</p></div><div role="textbox" contenteditable="true" aria-label="Comment">draft</div>`);
    expect(names(s)).toEqual(["field:Comment"]);
    expect(s.text).toEqual(["Ask Tom first"]);
  });
  it("encuentra la fila aunque se haya marcado o desmarcado su casilla", async () => {
    const screen = { url: "", title: "", headings: [], lists: [], text: [], covered: false, controls: [{ id: 1, kind: "link" as const, name: "Abrir", row: "[ ] | Ana | 3" }] };
    expect(findControl(screen, { name: "Abrir", row: "[x] | Ana | 3" })).toHaveProperty("control");
  });
  it("ignora tildes y mayúsculas, y prefiere el nombre exacto", async () => {
    const s = await show(`<button>Crear pedido</button><button>Crear pedido urgente</button><button>Más opciones</button>`);
    expect(findControl(s, { name: "crear PEDIDO" })).toMatchObject({ control: { id: 1 } });
    expect(findControl(s, { name: "mas opciones" })).toMatchObject({ control: { id: 3 } });
    expect(findControl(s, { name: "Guardar" })).toMatchObject({ problem: "missing" });
  });

  it("devuelve el elemento real del control elegido", async () => {
    await page.setContent(`<button>Uno</button><button>Dos</button>`);
    const { screen, elementOf } = await readScreen(page);
    expect(await (await elementOf(screen.controls[1]!)).textContent()).toBe("Dos");
  });
});
