import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { safeParseRunInput } from "../../schema.js";
import { mergeExpect } from "../plan.js";
import { runCoreFlow } from "../run.js";
import { checkValues, keeps, shows, type Change, type SentValue } from "../verify.js";

/** Apps rotas que antes se aprobaban: cada una guarda mal, o no guarda, y todo "parece" haber salido bien. */
type Handler = (req: IncomingMessage, body: URLSearchParams, res: ServerResponse) => void;
const open: Array<() => void> = [];
afterEach(() => open.splice(0).forEach((close) => close()));
async function serve(handler: Handler): Promise<string> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => handler(req, new URLSearchParams(body), res));
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  open.push(() => { server.closeAllConnections(); server.close(); });
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
}
const send = (res: ServerResponse, html: string, code = 200) => void res.writeHead(code, { "content-type": "text/html; charset=utf-8" }).end(html);
const back = (res: ServerResponse) => void res.writeHead(303, { location: "/" }).end();
const table = (rows: string[], column = "Name", extra = "") => `<table><tr><th>${column}</th><th></th></tr>${rows.map((r) => `<tr><td>${r}</td><td>${extra}</td></tr>`).join("")}</table>`;
const form = (label = "Name") => `<form method="post"><label>${label} <input id="v" name="v"></label><button id="add">Add</button></form>`;
const steps = (value: string) => [{ action: "goto", url: "/" }, { action: "fill", selector: "#v", value }, { action: "click", selector: "#add" }];

async function run(url: string, goal: string, ai: { plans?: unknown[]; judge?: unknown[]; steps?: unknown[] }) {
  const input = safeParseRunInput({ baseUrl: url, defaultTimeoutMs: 3_000, steps: ai.steps ?? [{ action: "goto", url: "/" }] });
  if (!input.success) throw input.error;
  const next = (list: unknown[]) => (list.length > 1 ? list.shift() : list[0]) as Record<string, unknown>;
  return runCoreFlow({ ...input.data, assist: { v2: true, goal, ...(ai.steps ? { isFullPlan: true } : {}) } }, ai.plans ? { ask: async (role) => next(role === "judge" ? ai.judge ?? [{ verdict: "ok", summary: "s" }] : ai.plans ?? []) } : {});
}

describe("no aprueba una app rota", { timeout: 60_000 }, () => {
  it.each([["José Peña", "JOSE PENA", "Name"], ["2027-03-04", "2027-04-03", "Due date"], ["-50", "50", "Balance"], ["C++ 10%", "C 10", "Code"]])("guardó otra cosa parecida: %s → %s", async (value, kept, label) => {
    const rows = ["Old entry", "Older entry"];
    const url = await serve((req, _b, res) => (req.method === "POST" ? (rows.push(kept), back(res)) : send(res, table(rows, label) + form(label))));
    expect((await run(url, `add ${value}`, { steps: steps(value) })).ok).toBe(false);
  });

  it("aprueba si la app solo cambió las mayúsculas", async () => {
    const rows = ["Old entry", "Older entry"];
    const url = await serve((req, b, res) => (req.method === "POST" ? (rows.push((b.get("v") ?? "").toUpperCase()), back(res)) : send(res, table(rows) + form())));
    expect((await run(url, "add José Peña", { steps: steps("José Peña") })).ok).toBe(true);
  });

  it("solo lo agregó en la pantalla", async () => {
    const url = await serve((_q, _b, res) => send(res, `${table(["Ana", "Eva"])}<label>Name <input id="v"></label><button id="add" onclick="document.querySelector('table').insertRow().insertCell().textContent=v.value">Add</button>`));
    expect((await run(url, "add Zoe", { steps: steps("Zoe") })).ok).toBe(false);
    expect((await run(url, "add Zoe", { steps: [...steps("Zoe"), { action: "waitForSelector", selector: "text=Zoe" }] })).ok).toBe(false);
  });

  it("el envío no tuvo respuesta", async () => {
    const url = await serve((req, _b, res) => (req.method === "POST" ? void req.socket.destroy() : send(res, `${table(["Ana", "Eva"])}<label>Name <input id="v"></label><p id="m"></p><button id="add" onclick="fetch('/x',{method:'POST',body:v.value}).catch(()=>m.textContent='Error: could not save')">Add</button>`)));
    expect((await run(url, "add Zoe", { steps: steps("Zoe") })).ok).toBe(false);
  });

  it("una cuenta que se hace en la pantalla y se comprueba sigue aprobando", async () => {
    const url = await serve((_q, _b, res) => send(res, `<h1>Double</h1><label>Number <input id="v"></label><p id="m"></p><button id="add" onclick="m.textContent='Result '+v.value*2">Go</button>`));
    expect((await run(url, "double 21", { steps: [...steps("21"), { action: "waitForSelector", selector: "text=Result 42" }] })).ok).toBe(true);
  });

  it("al agregar se perdió otro registro", async () => {
    let rows = ["Ana", "Luis", "Eva"];
    const url = await serve((req, b, res) => (req.method === "POST" ? ((rows = ["Ana", "Eva", b.get("v") ?? ""]), back(res)) : send(res, table(rows) + form())));
    const result = await run(url, "add Zoe", { steps: steps("Zoe") });
    expect(result.ok).toBe(false);
    expect(result.verdictReason).toContain("Luis");
  });

  it("la ficha de lo que se borró responde 404, y eso lo confirma", async () => {
    let there = true;
    const url = await serve((req, _b, res) => {
      if (req.method === "POST") return (there = false), back(res);
      if (req.url === "/") return send(res, table([...(there ? ['<a id="go" href="/old">old site</a>'] : []), "webshop", "blog"]));
      send(res, there ? `<h1>old site</h1><form method="post"><label>Repository name <input id="v" name="v"></label><button id="add">Delete</button></form>` : "<h1>Not found</h1>", there ? 200 : 404);
    });
    const [go, ...rest] = steps("old site");
    expect((await run(url, "delete the repository old site", { steps: [go, { action: "click", selector: "#go" }, ...rest] })).ok).toBe(true);
  });

  it("se borró y la app nunca respondió", { timeout: 60_000 }, async () => {
    const url = await serve((req, _b, res) => (req.method === "POST" ? undefined : send(res, table(["Ana", "Luis", "Eva"], "Name", `<button onclick="fetch('/del',{method:'POST'});this.closest('tr').remove()">Delete</button>`))));
    expect((await run(url, "delete Luis", { steps: [{ action: "goto", url: "/" }, { action: "click", selector: "tr:has-text('Luis') button" }] })).ok).toBe(false);
  });

  it("sin IA, la lista que no volvió a cargar no prueba que se borró", async () => {
    let broken = false;
    const nav = '<nav><a href="/a">Home</a><a href="/b">Orders</a><a href="/c">Help</a></nav>';
    const url = await serve((req, _b, res) => {
      if (req.method === "POST") return (broken = true), back(res);
      send(res, nav + (broken ? "<p>Something went wrong</p>" : table(["Ana", "Luis", "Eva"], "Name", '<form method="post"><button>Delete</button></form>')));
    });
    expect((await run(url, "delete Luis", { steps: [{ action: "goto", url: "/" }, { action: "click", selector: "tr:has-text('Luis') button" }] })).ok).toBe(false);
  });

  it.each([["el último de la lista", ["Ana", "Luis", "Eva", "Tom", "Sol"], "Sol"], ["un dato de un vecino", ["Ana</td><td>100", "Luis</td><td>200"], "Ana"]])("al agregar se perdió %s", async (_n, start, lost) => {
    let rows = start;
    const url = await serve((req, b, res) => (req.method === "POST" ? ((rows = [...rows.filter((r) => r !== "Sol").map((r) => r.replace("100", "")), b.get("v") ?? ""]), back(res)) : send(res, table(rows) + form())));
    const result = await run(url, "add Zoe", { steps: steps("Zoe") });
    expect(result.ok).toBe(false);
    expect(result.verdictReason).toContain(lost);
  });

  it("sin IA aprueba una búsqueda y un predeterminado que pasa a otro", async () => {
    const search = await serve((req, _b, res) => send(res, `${table(req.url?.includes("zoe") ? ["Zoe", "Zoe B"] : ["Ana", "Eva"])}<form><label>Find <input id="v" name="q"></label><button id="add">Search</button></form>`));
    expect((await run(search, "find zoe", { steps: steps("zoe") })).ok).toBe(true);
    let main = "Ana";
    const url = await serve((req, _b, res) => (req.method === "POST" ? ((main = "Bob"), back(res)) : send(res, `<table><tr><th>Name</th><th>Use</th><th></th></tr>${["Ana", "Bob", "Eva"].map((n) => `<tr><td>${n}</td><td>${n === main ? "Default" : "Other"}</td><td><form method="post"><button>Make default</button></form></td></tr>`).join("")}</table>`)));
    expect((await run(url, "make Bob the default", { steps: [{ action: "goto", url: "/" }, { action: "click", selector: "tr:has-text('Bob') button" }] })).ok).toBe(true);
  });

  it("la portada de antes de iniciar sesión puede ser otra", async () => {
    const rows = ["Ana", "Eva"];
    let inside = false;
    const url = await serve((req, b, res) => {
      if (req.method === "POST") return b.has("p") ? ((inside = true), back(res)) : (rows.push(b.get("v") ?? ""), back(res));
      send(res, inside ? table(rows) + form() : `${table(["Easy to install", "Lightweight", "Open source"])}<form method="post"><label>Password <input type="password" id="p" name="p"></label><button id="in">Sign in</button></form>`);
    });
    const [go, ...rest] = steps("Zoe");
    expect((await run(url, "add Zoe", { steps: [go, { action: "fill", selector: "#p", value: "secret1" }, { action: "click", selector: "#in" }, ...rest] })).ok).toBe(true);
  });

  it("al editar un dato se vació otro", async () => {
    let row = ["Ana", "ana@x.com", "Lima"];
    const url = await serve((req, b, res) => (req.method === "POST" ? ((row = ["Ana", "", b.get("v") ?? ""]), back(res)) : send(res, `<table><tr><th>Name</th><th>Email</th><th>City</th></tr>${[row, ["Eva", "eva@x.com", "Salta"]].map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table>${form("City")}`)));
    const result = await run(url, "change the city of Ana to Quito", { steps: steps("Quito") });
    expect(result.ok).toBe(false);
    expect(result.verdictReason).toContain("Email");
  });

  it("al guardar un formulario se vació un campo que nadie tocó", async () => {
    let now = ["14.50", "Fibreglass handle"];
    const url = await serve((req, b, res) => (req.method === "POST" ? ((now = [b.get("v") ?? "", ""]), back(res)) : send(res, `<h1>Hammer</h1><form method="post"><label>Price <input id="v" name="v" value="${now[0]}"></label><label>Notes <input name="n" value="${now[1]}"></label><button id="add">Save</button></form>`)));
    const result = await run(url, "set the price of Hammer to 15.75", { steps: steps("15.75") });
    expect(result.ok).toBe(false);
    expect(result.verdictReason).toContain("Notes");
  });

  it.each([[true, "urgent"], [false, ""]])("una etiqueta elegida en un menú tiene que quedar: %s", async (ok, label) => {
    const rows = [["Old", "low"], ["Older", "low"]];
    const page = () => `<table><tr><th>Title</th><th>Label</th></tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table><form method="post"><label>Title <input id="v" name="v"></label><button type="button" id="l" onclick="this.style.color='red'">urgent</button><button id="add">Add</button></form>`;
    const url = await serve((req, b, res) => (req.method === "POST" ? (rows.push([b.get("v") ?? "", label]), back(res)) : send(res, page())));
    const [go, fill, add] = steps("Broken link");
    expect((await run(url, "add Broken link with the urgent label", { steps: [go, fill, { action: "click", selector: "#l" }, add] })).ok).toBe(ok);
  });

  it.each([500, 200])("la lista dejó de cargar después de borrar: %i", async (code) => {
    let broken = false;
    const url = await serve((req, _b, res) => {
      if (req.method === "POST") {
        broken = true;
        return send(res, "ok");
      }
      if (broken) return send(res, "<h1>Something went wrong</h1>", code);
      send(res, table(["Ana", "Luis", "Eva"], "Name", `<button onclick="fetch('/del',{method:'POST'}).then(()=>this.closest('tr').remove())">Delete</button>`));
    });
    const plan = { steps: [{ do: "click", on: { name: "Delete", row: "Luis" } }], more: false, expect: [{ kind: "removed", values: ["Luis"] }] };
    expect((await run(url, "delete Luis", { plans: [plan] })).ok).toBe(false);
  });

  it("un plan posterior no borra lo que ya se esperaba", async () => {
    const rows = ["Ana", "Luis"];
    const url = await serve((req, b, res) => (req.method === "POST" ? (rows.push(b.get("v") ?? ""), back(res)) : send(res, table(rows) + form())));
    const first = { steps: [{ do: "fill", on: { name: "Name" }, value: "Zoe" }, { do: "click", on: { name: "Add" } }], more: false, expect: [{ kind: "added", values: ["Zoe"] }, { kind: "removed", values: ["Luis"] }] };
    const rest = { steps: [], more: false, expect: [{ kind: "present", values: ["Ana"] }] };
    const result = await run(url, "add Zoe and delete Luis", { plans: [first, rest], judge: [{ verdict: "missing", reason: "Luis" }, { verdict: "ok", summary: "s" }] });
    expect(rows).toEqual(["Ana", "Luis", "Zoe"]);
    expect(result.ok).toBe(false);
  });
});

it("una clave escrita en un campo de texto no sale en ningún lado", { timeout: 30_000 }, async () => {
  const rows = ["Old entry", "Older entry"];
  const url = await serve((req, b, res) => (req.method === "POST" ? (rows.push(b.get("v") ?? ""), back(res)) : send(res, table(rows, "API token") + form("API token"))));
  const byHand = await run(url, "add the token", { steps: steps("sk-LIVE-abc123") });
  const planned = await run(url, "add the token sk-LIVE-xyz789", { plans: [{ steps: [{ do: "fill", on: { name: "API token" }, value: "sk-LIVE-xyz789" }, { do: "click", on: { name: "Add" } }], more: false, expect: [{ kind: "added", values: ["sk-LIVE-xyz789"] }] }] });
  expect([byHand.ok, planned.ok, rows.length]).toEqual([true, true, 4]);
  // Las filas de la app son datos suyos: se mira lo que se informa de los pasos y las comprobaciones.
  for (const r of [byHand, planned]) expect(JSON.stringify([r.events.filter((e) => e.type !== "recon"), r.finalPlan, r.steps, r.verdictReason, r.recipe?.steps])).not.toMatch(/sk-LIVE-(abc123|xyz789)/);
});

it("tapa una clave corta sin romper los selectores", { timeout: 30_000 }, async () => {
  const url = await serve((req, _b, res) => (req.method === "POST" ? back(res) : send(res, `<form method="post"><label>PIN <input id="pin" name="a"></label><label>Private key <input id="password" name="b"></label><button id="add">Save</button></form>`)));
  const result = await run(url, "save the codes", { steps: [{ action: "goto", url: "/" }, { action: "fill", selector: "#pin", value: "731" }, { action: "fill", selector: "#password", value: "password" }, { action: "click", selector: "#add" }] });
  expect(JSON.stringify(result.events.map((e) => e.payload))).not.toContain('\\"731\\"');
  expect(JSON.stringify(result.finalPlan)).toContain("#password");
  expect(JSON.stringify(result.finalPlan)).not.toContain('"value":"password"');
});

it("tapa una clave corta también en lo que la app muestra", { timeout: 60_000 }, async () => {
  const rows: string[] = [];
  const pin = await serve((req, b, res) => (req.method === "POST" ? (rows.push(b.get("v") ?? ""), back(res)) : send(res, table(rows) + form("PIN"))));
  const result = await run(pin, "save the code", { steps: steps("731") });
  expect(rows).toEqual(["731"]);
  expect(JSON.stringify(result.events.map((e) => e.payload))).not.toMatch(/(?<![\w])731(?![\w])/);
});

it("sin IA no aprueba un número que quedó con el signo cambiado", { timeout: 30_000 }, async () => {
  const rows = ["10"];
  const url = await serve((req, b, res) => (req.method === "POST" ? (rows.push(`-${b.get("v")}`), back(res)) : send(res, table(rows, "Amount") + form("Amount"))));
  const result = await run(url, "add 50", { steps: steps("50") });
  expect([result.ok, result.verdictReason]).toEqual([false, expect.stringContaining("signo")]);
});

it("tapa entera una clave que empieza igual que otra, y deja sanas las rutas y el sitio", { timeout: 30_000 }, async () => {
  let now = "";
  const url = (await serve((req, b, res) => (req.method === "POST" ? ((now = b.get("b") ?? ""), back(res)) : send(res, `<p>Now: ${now}</p><form method="post"><label>Old password <input id="a" name="a"></label><label>New password <input id="b" name="b"></label><label>Token <input id="c" name="c"></label><button id="add">Save</button></form>`)))).replace("127.0.0.1", "localhost");
  const result = await run(url, "change it", { steps: [{ action: "goto", url: "/" }, { action: "fill", selector: "#a", value: "Winter20" }, { action: "fill", selector: "#b", value: "Winter2027!" }, { action: "fill", selector: "#c", value: "localhost" }, { action: "click", selector: "#add" }] });
  const text = JSON.stringify(result.events.map((e) => e.payload));
  expect(text).not.toMatch(/Winter20|27!/);
  expect(now).toBe("Winter2027!");
  expect(text).toContain("http://localhost:");
});

it("buscar una fila no aprieta un Siguiente que guarda", { timeout: 60_000 }, async () => {
  const sent: string[] = [];
  const url = await serve((req, _b, res) => (req.method === "POST" ? (sent.push(req.url ?? ""), send(res, "ok")) : send(res, `<table><tr><th>Name</th><th></th></tr><tr><td>Ana</td><td><a href="/x">Open</a></td></tr></table><button onclick="fetch('/order',{method:'POST',body:'confirm=1'})">Next</button>`)));
  await run(url, "open Zed", { plans: [{ steps: [{ do: "click", on: { name: "Open", row: "Zed" } }], more: false, expect: [{ kind: "present", values: ["Picked"] }] }, { steps: [], more: false }] });
  expect(sent).toEqual([]);
});

it("relee en la pestaña principal una app que cambia de pantalla solo con el #", { timeout: 60_000 }, async () => {
  const rows = ["Ana"];
  const url = await serve((req, b, res) => {
    if (req.method === "POST") return rows.push(b.get("v") ?? ""), send(res, "ok");
    if (req.url === "/rows") return void res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(rows));
    send(res, `<div id="x"></div><script>
      const save=()=>fetch('/',{method:'POST',body:new URLSearchParams({v:v.value})}).then(()=>location.hash='#/done');
      const draw=async()=>{
        if(!sessionStorage.s&&location.hash!=='#/login') return location.replace('#/login');
        if(!sessionStorage.s) return x.innerHTML='<h1>Welcome</h1><button id="in" onclick="sessionStorage.s=1;location.hash=&quot;#/list&quot;">Enter</button>';
        if(location.hash==='#/done') return x.innerHTML='<h1>Done</h1>';
        const list=await (await fetch('/rows')).json();
        x.innerHTML='<h1>People</h1><table><tr><th>Name</th></tr>'+list.map((r)=>'<tr><td>'+r+'</td></tr>').join('')+'</table><label>Name <input id="v"></label><button id="add" onclick="save()">Add</button>';
      };
      addEventListener('hashchange',draw);draw()</script>`);
  });
  const [go, ...rest] = steps("Zoe");
  expect((await run(url, "add Zoe", { steps: [go, { action: "click", selector: "#in" }, ...rest] })).ok).toBe(true);
  expect(rows).toEqual(["Ana", "Zoe"]);
});

it("un plan nuevo corrige lo esperado sobre lo mismo, pero no lo quita", () => {
  const added = { kind: "added", values: ["Zoe", "Lima"] } as const;
  expect(mergeExpect([{ ...added, values: [...added.values] }], [{ kind: "modified", values: ["Zoe"] }])).toEqual([{ kind: "modified", values: ["Zoe"] }]);
  expect(mergeExpect([{ kind: "removed", values: ["Zoe"] }], [{ kind: "added", values: ["Zoe"] }])).toHaveLength(2);
  expect(mergeExpect([{ kind: "present", values: ["a"] }], [{ kind: "present", values: ["b"] }])).toHaveLength(2);
  expect(mergeExpect([{ kind: "added", values: ["Pedro", "Active"] }], [{ kind: "added", values: ["Juan", "Active"] }])).toHaveLength(2);
  expect(mergeExpect([{ kind: "present", values: ["Ana"] }], [{ kind: "added", values: ["Bob"] }])).toHaveLength(2);
  expect(mergeExpect([{ kind: "absent", values: ["a"] }], [{ kind: "present", values: ["b"] }])).toHaveLength(2);
});

it("distingue un dato con otro formato de un dato alterado", () => {
  for (const [text, value] of [["$1,200.50", "1200.50"], ["Balance: -$50.00", "-50"], ["(50)", "-50"], ["“Hola”  mundo", '"Hola" mundo'], ["JOSÉ", "José"], ["+011 4444-5555", "+011 4444 5555"]] as const) expect([value, keeps(text, value)]).toEqual([value, true]);
  for (const [text, value] of [["50", "-50"], ["Jose", "José"], ["10", "10%"], ["A B", "A & B"], ["Balance -3 | Total 5", "-5"], ["Bob | A-1 - 3 | 5", "-5"], ["54 11", "+54 11"]] as const) expect([value, keeps(text, value)]).toEqual([value, false]);
  expect(shows("2027-04-03", "2027-03-04")).toBe(false);
  expect(shows("Mar 4, 2027 and 03/04/2027", "2027-03-04")).toBe(true);
});

it("un número vale en su columna, no en cualquiera de la fila", () => {
  const sent: SentValue[] = [["Name", "Zoe"], ["Qty", "5"]].map(([field = "", value = ""]) => ({ field, value, previous: "", group: 0, delivered: true }));
  const change = (qty: string): Change[] => [{ kind: "added", view: "/", columns: ["Id", "Name", "Qty"], row: ["5", "Zoe", qty] }];
  expect(checkValues(sent, change("0"), []).map((v) => v.result)).toEqual(["found", "different"]);
  const short: Change[] = [{ kind: "added", view: "/", columns: ["Id", "Name", "Quantity"], row: ["5", "Zoe", "50"] }];
  expect(checkValues(sent, short, []).map((v) => v.result)).toEqual(["found", "not-shown"]);
  expect(checkValues(sent, change("-5"), []).map((v) => v.result)).toEqual(["found", "flipped"]);
  expect(checkValues(sent, change("-$5.00"), []).map((v) => v.result)).toEqual(["found", "flipped"]);
  expect(checkValues(sent, change("5.00"), []).map((v) => v.result)).toEqual(["found", "found"]);
});
