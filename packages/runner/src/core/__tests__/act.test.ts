import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Actor } from "../act.js";
import { alreadyThere } from "../screen.js";

let browser: Browser;
let server: Server;
let base = "";
let html = "";
let posts: string[] = [];
let status = 200;
beforeAll(async () => {
  browser = await chromium.launch();
  server = createServer((req, res) => {
    if (req.method === "GET") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<title>t</title>${html}`);
    posts.push(req.url ?? "");
    setTimeout(() => res.writeHead(status).end("{}"), 50);
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await browser.close();
  server.close();
});
beforeEach(() => {
  posts = [];
  status = 200;
});
const open = async (markup: string) => {
  html = markup;
  const page = await (await browser.newContext()).newPage();
  const actor = new Actor(page, { baseUrl: base, findMs: 600, actMs: 1500 });
  await page.goto(base);
  return actor;
};
const click = (name: string, row?: string) => ({ do: "click" as const, target: { name, ...(row ? { row } : {}) } });

describe("Actor", () => {
  it("completa un campo llamado Email y confirma con un botón confirm-ok sin descartar nada", async () => {
    const a = await open(`<label>Email <input></label><button data-testid="confirm-ok" onclick="fetch('/save',{method:'POST'}).then(()=>out.textContent='Listo')">OK</button><p id="out"></p>`);
    expect(await a.perform({ do: "fill", target: { name: "Email" }, value: "a@b.test" })).toMatchObject({ status: "done", sent: [] });
    expect(await a.perform(click("OK"))).toMatchObject({ status: "done", appeared: ["Listo"], sent: [{ method: "POST", status: 200 }] });
    expect(posts).toEqual(["/save"]);
  });

  it("permite repetir el mismo paso", async () => {
    const a = await open(`<button onclick="n.textContent=+n.textContent+1">Sumar</button><p id="n">0</p>`);
    expect((await a.perform(click("Sumar"))).status).toBe("done");
    expect((await a.perform(click("Sumar"))).appeared).toEqual(["2"]);
  });

  it("no repite un clic que ya envió datos, aunque la pantalla no cambie", async () => {
    const a = await open(`<button onclick="fetch('/save',{method:'POST'})">Guardar</button>`);
    expect((await a.perform(click("Guardar"))).status).toBe("done");
    expect(posts).toHaveLength(1);
  });

  it("no se queda esperando el script de un worker compartido, que nunca termina", async () => {
    const a = await open(`<script>new SharedWorker("/w.js")</script><button onclick="location.href='/?'+Date.now()">Recargar</button>`);
    await a.perform(click("Recargar"));
    const start = Date.now();
    expect((await a.perform(click("Recargar"))).status).toBe("done");
    expect(Date.now() - start).toBeLessThan(3_500);
  }, 20_000);

  it("marca una vez una opción de menú que solo cambia de dibujo, y la muestra elegida", async () => {
    const a = await open(`<div role="option" class="item" style="cursor:pointer" onclick="this.classList.toggle('checked')">bug</div>`);
    const result = await a.perform(click("bug"));
    expect(result).toMatchObject({ status: "done", after: { controls: [{ name: "bug", chosen: true }] } });
    const b = await open(`<div role="option" class="item" onclick="this.classList.toggle('on')">bug</div>`);
    expect((await b.perform(click("bug"))).status).toBe("done");
    expect(await b.page.locator(".on").count()).toBe(1);
  });

  it("explica qué campo no deja enviar el formulario, aunque el navegador solo lo muestre en un globo", async () => {
    const form = `<form action="/save" method="post"><label>Name <input name="n" value="Ana"></label><label>Color <input name="c" required></label><button>Save</button></form>`;
    const a = await open(form);
    const result = await a.perform(click("Save"));
    expect(result.status).toBe("rejected");
    expect(result.detail).toContain('"Color": ');
    expect(result.detail).not.toContain('"Name"');
    expect(result.before.controls.map((c) => c.needed ?? false)).toEqual([false, true, false]);
  });

  it("explica qué falta cuando la app revisa el formulario ella y pinta el error, pero no confunde un botón de ayuda", async () => {
    const a = await open(`<form novalidate onsubmit="return false"><label>Name <input required></label><label>Days <input required value="3"></label><button onclick="if (!this.form.checkValidity()) err.textContent='Check the form'">Save</button><button type="button" onclick="err.textContent='Tip'">Help</button></form><p id="err"></p>`);
    const saved = await a.perform(click("Save"));
    expect(saved).toMatchObject({ status: "rejected", sent: [] });
    expect(saved.detail).toContain('"Name"');
    expect(saved.detail).not.toContain('"Days"');
    const quiet = await open(`<form novalidate onsubmit="return false"><label>Name <input required></label><button>Save</button></form>`);
    expect(await quiet.perform(click("Save"))).toMatchObject({ status: "rejected" });
    expect(await a.perform(click("Help"))).toMatchObject({ status: "done", appeared: ["Tip"] });
  });
  it("elige de una lista cuando el campo no se escribe, aunque el clic lo reciba su caja; si no está la opción, dice cuáles hay", { timeout: 20_000 }, async () => {
    const markup = `<label>Genre</label><div onclick="list.hidden=false" style="cursor:pointer;width:200px"><input id="g" aria-label="Genre" readonly value="Essay" style="pointer-events:none"></div><div id="list" hidden>${["Novel", "Poetry"].map((v) => `<button onclick="g.value='${v}';list.hidden=true">${v}</button>`).join("")}</div>`;
    const a = await open(markup);
    const chosen = await a.perform({ do: "fill", target: { name: "Genre" }, value: "Novel" });
    expect(chosen).toMatchObject({ status: "done" });
    expect(chosen.after.controls.find((c) => c.name === "Genre")?.value).toBe("Novel");
    const other = await (await open(markup)).perform({ do: "fill", target: { name: "Genre" }, value: "Drama" });
    expect(other.status).toBe("unusable");
    expect(other.detail).toContain('"Novel", "Poetry"');
  });
  it("escribe con teclado: ve las sugerencias que aparecen al soltar la tecla, y deja el valor completo en cualquier campo", async () => {
    const a = await open(`<label>Label <input id="q" onkeyup="out.innerHTML='<button>urgent (existing)</button>'"></label><div id="out"></div>`);
    const typed = await a.perform({ do: "fill", target: { name: "Label" }, value: "urgent" });
    expect(typed.after.controls.map((c) => c.name)).toEqual(["Label", "urgent (existing)"]);
    const b = await open(`<label>Notes <textarea></textarea></label><div contenteditable="true" aria-label="Body" style="height:20px"></div><label>Day <input type="date"></label><label>Code <input oninput="if(this.value.length>2)document.getElementById('x').focus()"></label><input id="x" aria-label="Other">`);
    for (const [name, value] of [["Notes", "One\ntwo!"], ["Body", "Hi there."], ["Day", "2026-12-31"], ["Code", "ABCD"]] as const) {
      const r = await b.perform({ do: "fill", target: { name }, value });
      expect(r.status).toBe("done");
      expect(r.after.controls.find((c) => c.name === name)?.value).toBe(value.replace("\n", " "));
    }
  });

  it("un nombre pedido después de otro paso es el que aparece, no el que ya estaba en el menú", async () => {
    const actor = await open(`<nav><a href="#old">House</a></nav><input aria-label="Find" oninput="setTimeout(()=>{if(document.querySelector('button'))return;const b=document.createElement('button');b.textContent='House, press enter to select';b.onclick=()=>{b.textContent='Picked'};document.body.append(b)},100)">`);
    const known = alreadyThere(await actor.look(), "House");
    await actor.perform({ do: "fill", target: { name: "Find" }, value: "Hou" });
    expect((await actor.perform({ do: "click", target: { name: "House", known } })).status).toBe("done");
    expect((await actor.look()).controls.map((c) => c.name)).toContain("Picked");
    // Si no aparece ninguno nuevo, era el que ya estaba.
    const same = await open(`<a href="#old">House</a><input aria-label="Find">`);
    expect((await same.perform({ do: "click", target: { name: "House", known: alreadyThere(await same.look(), "House") } })).after.url).toContain("#old");
  });
  it("un botón que cambia de nombre al escribir no es el que se pidió", async () => {
    const actor = await open(`<button onclick="this.textContent='Closed'" id="c">Close</button><button onclick="this.textContent='Sent'">Comment</button><textarea aria-label="Text" oninput="c.textContent='Close with Comment'"></textarea>`);
    const known = alreadyThere(await actor.look(), "Comment");
    await actor.perform({ do: "fill", target: { name: "Text" }, value: "Hi" });
    await actor.perform({ do: "click", target: { name: "Comment", known } });
    expect((await actor.look()).controls.map((c) => c.name)).toEqual(expect.arrayContaining(["Close with Comment", "Sent"]));
  });
  it("marca una casilla escondida detrás de su dibujo, con clic o con marcar", async () => {
    for (const step of [click("Done"), { do: "check", target: { name: "Done" } } as const]) {
      const a = await open(`<label style="display:inline-block;padding:4px"><input type="checkbox" aria-label="Done" style="position:absolute;left:-9999px"><span>☐</span></label>`);
      expect(await a.perform(step)).toMatchObject({ status: "done", after: { controls: [{ checked: true }] } });
    }
  }, 20_000);

  it("informa un clic sin efecto, y no lo repite", async () => {
    const a = await open(`<button onclick="window.n=(window.n||0)+1">Nada</button>`);
    expect(await a.perform(click("Nada"))).toMatchObject({ status: "no-effect", detail: '"Nada" no produjo ningún cambio' });
    expect(await a.page.evaluate(() => (window as unknown as { n: number }).n)).toBe(1);
  });

  it("distingue inexistente, repetido, deshabilitado y opción que no está", async () => {
    const a = await open(`<ul><li>Ana <button>Ver</button></li><li>Luis <button>Ver</button></li></ul><button disabled>Guardar</button><label>Rubro <select><option>Uno</option></select></label>`);
    expect((await a.perform(click("Borrar"))).status).toBe("missing");
    expect(await a.perform(click("Ver"))).toMatchObject({ status: "ambiguous", detail: expect.stringContaining('fila "Luis"') });
    expect((await a.perform(click("Guardar"))).status).toBe("disabled");
    expect(await a.perform({ do: "choose", target: { name: "Rubro" }, value: "Tres" })).toMatchObject({ status: "missing", detail: expect.stringContaining("Opciones: Uno") });
  }, 15_000);

  it("separa un rechazo de la app (4xx) de una falla de la app (5xx)", async () => {
    const markup = `<button onclick="fetch('/save',{method:'POST'}).then(()=>out.textContent='respuesta')">Guardar</button><p id="out"></p>`;
    status = 422;
    expect((await (await open(markup)).perform(click("Guardar"))).status).toBe("rejected");
    status = 500;
    expect(await (await open(markup)).perform(click("Guardar"))).toMatchObject({ status: "app-error", detail: "La app respondió 500 a POST /save" });
  });

  it("desmarca una casilla que dice su estado con aria-pressed con un solo clic, y no toca la que ya está así", async () => {
    const a = await open(`<button role="checkbox" aria-pressed="true" onclick="this.setAttribute('aria-pressed', this.getAttribute('aria-pressed') !== 'true')">Enabled</button>`);
    const step = { do: "uncheck" as const, target: { name: "Enabled" } };
    for (let i = 0; i < 2; i += 1) expect((await a.perform(step)).after.controls[0]?.checked).toBe(false);
  });

  it("un pedido rechazado que no lleva lo escrito no es un rechazo de ese campo", async () => {
    status = 400;
    const field = (body: string) => `<label>Email <input oninput="fetch('/save',{method:'POST',body:${body}})"></label>`;
    const fill = { do: "fill" as const, target: { name: "Email" }, value: "a@b.test" };
    expect((await (await open(field("'refresh'"))).perform(fill)).status).toBe("done");
    expect((await (await open(field("this.value"))).perform(fill)).status).toBe("rejected");
  });

  it("acepta la confirmación del navegador y deja registrado lo que decía", async () => {
    const a = await open(`<button onclick="if(confirm('¿Borrar a Ana?'))out.textContent='Borrado'">Borrar</button><p id="out"></p>`);
    expect(await a.perform(click("Borrar"))).toMatchObject({ status: "done", dialog: "¿Borrar a Ana?", appeared: ["Borrado"] });
  });

  it("recorre las páginas de la lista hasta encontrar la fila", async () => {
    const a = await open(`<table><tr><th>N</th><th></th></tr><tbody id="b"></tbody></table><button onclick="show(2)">2</button><button onclick="show(3)">3</button>
      <script>const show=(p)=>b.innerHTML='<tr><td>Fila '+p+'</td><td><button onclick="document.title=\\'ok\\';this.textContent=\\'hecho\\'">Editar</button></td></tr>';show(1)</script>`);
    expect(await a.perform(click("Editar", "Fila 3"))).toMatchObject({ status: "done", control: { row: "Fila 3" } });
  });

  it("espera a un control que aparece tarde", async () => {
    const a = await open(`<div id="d"></div><script>setTimeout(()=>d.innerHTML='<button onclick="this.remove()">Tarde</button>',500)</script>`);
    expect((await a.perform(click("Tarde"))).status).toBe("done");
  });
});
