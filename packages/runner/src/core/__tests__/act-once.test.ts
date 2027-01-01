import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Actor, type CoreStep } from "../act.js";
import { sameSite } from "../network.js";
import { compareFields, type Edited } from "../reopen.js";
import { readScreen } from "../screen.js";

/** Cada envío sale una sola vez y sobre el control que se nombró. */
let browser: Browser;
let server: Server;
let base = "";
let html = "";
let posts: string[] = [];
beforeAll(async () => {
  browser = await chromium.launch();
  server = createServer((req, res) => {
    if (req.method === "GET") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<title>t</title>${req.url === "/" ? html : "<p>other</p>"}`);
    posts.push(req.url ?? "");
    if (req.url === "/drop") return void req.socket.destroy();
    res.writeHead(200, { "access-control-allow-origin": "*" }).end("{}");
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
});
afterAll(async () => {
  await browser.close();
  server.closeAllConnections();
  server.close();
});
beforeEach(() => void (posts = []));
async function open(markup: string): Promise<Actor> {
  html = markup.replaceAll("PORT", new URL(base).port);
  const page = await (await browser.newContext()).newPage();
  const actor = new Actor(page, { baseUrl: base, findMs: 600, actMs: 1_500 });
  await page.goto(base);
  return actor;
}
const click = (name: string, extra: object = {}): CoreStep => ({ do: "click", target: { name, ...extra } });
async function perform(markup: string, step: CoreStep) {
  const actor = await open(markup);
  const result = await actor.perform(step);
  await new Promise((ok) => setTimeout(ok, 2_200));
  return { actor, result };
}

describe("no envía dos veces", { timeout: 30_000 }, () => {
  it.each([
    ["un rato después del clic", `<button onclick="setTimeout(()=>fetch('/save',{method:'POST'}),900)">Save</button>`, "/save"],
    ["bastante después del clic", `<button onclick="setTimeout(()=>fetch('/late',{method:'POST'}),1900)">Save</button>`, "/late"],
    ["a una API en otro dominio", `<button onclick="fetch('http://localhost:PORT/api',{method:'POST',mode:'no-cors'})">Save</button>`, "/api"],
    ["como aviso sin respuesta", `<button onclick="navigator.sendBeacon('/beacon','x')">Save</button>`, "/beacon"],
  ])("%s", async (_name, markup, url) => {
    await perform(markup, click("Save"));
    expect(posts).toEqual([url]);
  });

  it("una casilla que cambia cuando responde la app", async () => {
    const { result } = await perform(`<label><input type="checkbox" id="c">Active</label><script>c.onclick=e=>{e.preventDefault();fetch('/toggle',{method:'POST'}).then(()=>setTimeout(()=>c.checked=true,50))}</script>`, { do: "check", target: { name: "Active" } });
    expect(posts).toEqual(["/toggle"]);
    expect(result.status).toBe("done");
  });

  it("un campo que manda solo y se vacía", async () => {
    await perform(`<label>Code <input id="i"></label><ul id="l"></ul><script>i.oninput=()=>{if(i.value.length===4){fetch('/add',{method:'POST',body:i.value});l.innerHTML+='<li>'+i.value+'</li>';i.value=''}}</script>`, { do: "fill", target: { name: "Code" }, value: "AB12" });
    expect(posts).toEqual(["/add"]);
  });

  it("no aprieta el Siguiente de un formulario mientras busca una fila", async () => {
    const { result } = await perform(`<table><tr><td>Item</td><td>1</td></tr></table><p id="n">0</p><button onclick="fetch('/order',{method:'POST'});n.textContent=+n.textContent+1">Next</button>`, click("Edit", { row: "Missing" }));
    expect(posts).toEqual([]);
    expect(result.status).toBe("missing");
  });
});

describe("solo usa lo que se nombró", { timeout: 30_000 }, () => {
  it("el identificador de prueba no pisa la fila", async () => {
    const { result } = await perform(`<table><tr><td>Alice</td><td><button data-testid="del" onclick="fetch('/alice',{method:'POST'})">Delete</button></td></tr></table>`, click("Delete", { row: "Bob", testId: "del", kind: "button" }));
    expect(posts).toEqual([]);
    expect(result.status).toBe("missing");
  });

  it("Ana no es Ana Maria: la busca en la página siguiente", async () => {
    const { result } = await perform(`<table><tbody id="b"><tr><td>Ana Maria</td><td><button onclick="fetch('/maria',{method:'POST'})">Delete</button></td></tr></tbody></table><button onclick="b.innerHTML='<tr><td>Ana</td><td><button onclick=&quot;fetch(\\'/ana\\',{method:\\'POST\\'})&quot;>Delete</button></td></tr>'">Next</button>`, click("Delete", { row: "Ana", kind: "button" }));
    expect(posts).toEqual(["/ana"]);
    expect(result.status).toBe("done");
  });

  it.each([["−", "+"], ["★", "✕"], ["Delete account", "Delete"], ["C", "C++"], ["Zoom -", "Zoom +"]])("hay %s y se pidió %s", async (have, want) => {
    const { result } = await perform(`<button onclick="fetch('/clicked',{method:'POST'})">${have}</button>`, click(want, { kind: "button" }));
    expect(posts).toEqual([]);
    expect(result.status).toBe("missing");
  });
  const row = (cells: string[], url: string) => `<tr>${cells.map((c) => `<td>${c}</td>`).join("")}<td><button onclick="fetch('/${url}',{method:'POST'})">Delete</button></td></tr>`;
  it.each([
    ["Ana", [["Ana García", "Eva"], ["Bob", "Ana"]], []],
    ["Margin | 5", [["Margin", "-5"], ["Other", "1"]], []],
    ["Ana García", [["Ana García<br>ana@x.com", "1"], ["Bob<br>bob@x.com", "2"]], ["/0"]],
  ])("fila %s", async (wanted, rows, sent) => {
    await perform(`<table>${rows.map((r, i) => row(r, String(i))).join("")}</table>`, click("Delete", { row: wanted }));
    expect(posts).toEqual(sent);
  });

  it("pasa de página aunque la app lea su lista con POST", async () => {
    await perform(`<table><tbody id="b"></tbody></table><button onclick="load(2)">Next</button><script>const load=(n)=>fetch('/rows',{method:'POST'}).then(()=>b.innerHTML='<tr><td>'+(n===1?'Ana':'Luis')+'</td><td><button onclick="fetch(\\'/del\\',{method:\\'POST\\'})">Delete</button></td></tr>');load(1)</script>`, click("Delete", { row: "Luis" }));
    expect(posts).toEqual(["/rows", "/rows", "/del"]);
  });

  it.each([
    ["un enlace del menú", `<a href="#" onclick="load(1);return false">List</a>`],
    ["un ingreso que lleva a otra pantalla", `<button onclick="fetch('/login',{method:'POST'}).then(()=>{history.pushState({},'','/list');setTimeout(()=>load(1),50)})">List</button>`],
  ])("pasa de página en una lista que se abrió con %s", async (_name, way) => {
    const actor = await open(`${way}<table><tbody id="b"></tbody></table><button onclick="load(2)">Next</button><script>const load=(n)=>fetch('/rows',{method:'POST'}).then(()=>b.innerHTML='<tr><td>'+(n===1?'Ana':'Luis')+'</td><td><button onclick="fetch(\\'/del\\',{method:\\'POST\\'})">Delete</button></td></tr>')</script>`);
    await actor.perform(click("List"));
    expect((await actor.perform(click("Delete", { row: "Luis" }))).status).toBe("done");
    expect(posts.filter((p) => p !== "/login")).toEqual(["/rows", "/rows", "/del"]);
  });

  it("no repite al pasar de página un envío que se hizo antes con un botón", async () => {
    const actor = await open(`<table><tr><td>Ana</td></tr></table><button onclick="fetch('/order',{method:'POST'})">Save</button><button onclick="fetch('/order',{method:'POST'})">Next</button>`);
    await actor.perform(click("Save"));
    await actor.perform(click("Delete", { row: "Zed" }));
    expect(posts).toEqual(["/order"]);
  });

  it("no manda un cambio al pasar de página, aunque la app use una sola dirección para todo", async () => {
    await perform(`<table><tr><td>Ana</td></tr></table><button onclick="fetch('/api',{method:'POST',body:JSON.stringify({query:'mutation { buy }'})})">Next</button><script>fetch('/api',{method:'POST',body:JSON.stringify({query:'{ rows }'})})</script>`, click("Delete", { row: "Zed" }));
    expect(posts).toEqual(["/api"]);
  });

  it("dice a qué se parece", async () => {
    const { result } = await perform(`<button>Delete account</button>`, click("Delete"));
    expect(result.detail).toContain('"Delete account"');
  });
});

describe("dice lo que pasó", { timeout: 60_000 }, () => {
  it("un envío que se cortó no está hecho", async () => {
    const { result } = await perform(`<button onclick="fetch('/drop',{method:'POST'}).catch(()=>{})">Save</button>`, click("Save"));
    expect(result.status).toBe("rejected");
  });

  it("sigue en la página anterior si la ventana nueva se cierra sola", async () => {
    const { actor } = await perform(`<button onclick="const w=window.open('/p');setTimeout(()=>w.close(),700)">Print</button>`, click("Print"));
    expect((await actor.perform(click("Print"))).control?.name).toBe("Print");
  });

  it("no muestra una contraseña que se hizo visible", async () => {
    const actor = await open(`<label>Senha <input id="s" type="password" value="Sup3r-Segredo"></label><button onclick="s.type='text'">Ver</button>`);
    await actor.look();
    const { after } = await actor.perform(click("Ver"));
    expect(JSON.stringify(after)).not.toContain("Sup3r");
  });

  it("lee una tabla larga en poco tiempo", async () => {
    const actor = await open(`<table>${Array.from({ length: 1_000 }, (_, i) => `<tr><td>r${i}</td><td>b</td><td>c</td><td>d</td><td><button>Edit</button></td></tr>`).join("")}</table>`);
    const started = Date.now();
    expect((await readScreen(actor.page)).screen.lists[0]?.rows).toHaveLength(1_000);
    expect(Date.now() - started).toBeLessThan(6_000);
  });
});

it("un dato recortado que nadie tocó cuenta como perdido", () => {
  const edited = { fields: [{ name: "Address", was: "Calle Falsa 123, piso 4" }, { name: "Price", was: "50" }, { name: "Name", was: "Ana", typed: "Anna" }] } as unknown as Edited;
  expect(compareFields(edited, [{ name: "Address", value: "Calle Falsa" }, { name: "Price", value: "50.00" }, { name: "Name", value: "Anna" }])?.lost.map((l) => l.name)).toEqual(["Address"]);
});

it("los hermanos de un dominio compartido son sitios de otra gente", () => {
  expect(sameSite("https://evil.co.uk/x", "https://shop.co.uk")).toBe(false);
  expect(sameSite("https://other.vercel.app", "https://mine.vercel.app")).toBe(false);
  for (const host of ["supabase.co", "a.run.app", "azurestaticapps.net", "ondigitalocean.app", "s3.amazonaws.com", "lovable.app"]) expect([host, sameSite(`https://other.${host}`, `https://mine.${host}`)]).toEqual([host, false]);
  for (const host of ["shop.co.uk", "tienda.com.ar", "shop.com"]) expect([host, sameSite(`https://${host}/x`, `https://www.${host}`)]).toEqual([host, true]);
  expect(sameSite("https://api.shop.co.uk", "https://app.shop.co.uk")).toBe(true);
  expect(sameSite("https://api.x.com", "https://app.x.com")).toBe(true);
});
