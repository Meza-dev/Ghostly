import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { chromium } from "playwright";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { AiProviderError } from "../../assist/ai-provider-error.js";
import { safeParseRunInput } from "../../schema.js";
import { runCoreFlow, type AskRole, type CoreOptions } from "../run.js";

/** App mínima: acceso, lista y alta. `mode` decide cómo se rompe. */
let mode: "ok" | "not-saved" | "crash" | "twice" | "refuse" | "city" | "city-lost" | "color" | "archive" | "archive-loses" | "archive-link" | "archive-title" | "archive-own" | "cancel" | "slow" | "never" | "details" | "private" | "private-lost" | "short" | "clock" | "still" | "city-first" | "dialog" | "dialog-clears" | "dialog-loses" | "suggest" | "another" = "ok";
let people: string[] = [];
let saves = 0;
let reads = 0;
let city = "Salta";
let notes: string[] = [];
let server: Server;
let base = "";
beforeAll(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c)).on("end", () => {
      const page = (html: string, code = 200) => res.writeHead(code, { "content-type": "text/html; charset=utf-8" }).end(html);
      const go = (to: string, cookie?: string) => res.writeHead(303, { location: to, ...(cookie ? { "set-cookie": cookie } : {}) }).end();
      if (req.url === "/login") return req.method === "POST" ? go("/people", "s=1") : page(`<form method="post"><label>User <input name="u"></label><label>Password <input type="password" name="p"></label><button>Enter</button></form>`);
      if (!req.headers.cookie?.includes("s=1")) return go("/login");
      if (mode.startsWith("private")) {
        // El alta recuerda la última casilla: que ahí figure marcada no prueba nada del registro.
        if (req.url === "/new" && req.method === "GET") return page(`<form method="post"><label>Name <input name="name"></label><label><input type="checkbox" name="hidden"${people.length > 2 ? " checked" : ""}> Make person private</label><button>Add</button></form>`);
        if (req.method === "POST") {
          people.push(new URLSearchParams(body).get("name") ?? "");
          return go("/people/Zoe");
        }
        if (req.url === "/people/Zoe") return page(`<h1>Zoe</h1>${mode === "private" ? "<span>Private</span>" : ""}<p>No visits yet</p>`);
        return page(`<a href="/new">New</a><table><tr><th>Name</th></tr>${people.map((p) => `<tr><td>${p}</td></tr>`).join("")}</table>`);
      }
      // El campo solo toma lo que se elige de las sugerencias.
      if (mode === "suggest") {
        if (req.method === "POST") {
          const picked = new URLSearchParams(body).get("id") ?? "";
          if (picked) people.push(picked);
          return go("/people");
        }
        return page(`<table><tr><th>Name</th></tr>${people.map((p) => `<tr><td>${p}</td></tr>`).join("")}</table><form method="post"><label>Person <input id="q" oninput="s.innerHTML = this.value ? '<li><a href=&quot;#&quot; onclick=&quot;i.value=1;i.value=\\'Zoe\\';s.innerHTML=\\'\\';return false&quot;>Zoe</a></li>' : ''"></label><input type="hidden" name="id" id="i"><ul id="s"></ul><button>Add</button></form>`);
      }
      // Guarda sin recargar y deja el formulario vacío para cargar otro: la pantalla queda igual que antes.
      if (mode === "another") {
        if (req.method === "POST") {
          people.push(new URLSearchParams(body).get("name") ?? "");
          return void res.writeHead(200).end("{}");
        }
        return page(`<table><tr><th>Name</th></tr>${people.map((p) => `<tr><td>${p}</td></tr>`).join("")}</table><label>Name <input id="n"></label><button onclick="fetch('/people',{method:'POST',body:'name='+n.value}).then(()=>n.value='')">Save and add another</button>`);
      }
      // La lista no muestra las notas: solo se ven al volver a abrir el formulario, que no tiene dirección propia.
      if (mode.startsWith("dialog")) {
        if (req.method === "POST") {
          const sent = new URLSearchParams(body);
          const at = Number(sent.get("id"));
          if (mode !== "dialog-clears") notes[at] = mode === "dialog-loses" ? (notes[at] ?? "") : (sent.get("notes") ?? "");
          else notes[at] = "";
          people[at] = sent.get("name") ?? "";
          return go("/people");
        }
        return page(`<table><tr><th>Name</th><th></th></tr>${people.map((p, i) => `<tr><td>${p}</td><td><button type="button" onclick="open_(${i})">Edit</button></td></tr>`).join("")}</table><div id="d"></div>
          <script>const all = ${JSON.stringify(people.map((name, i) => ({ name, notes: notes[i] ?? "" })))};
          function open_(i) { d.innerHTML = '<form method="post"><input type="hidden" name="id" value="' + i + '"><label>Name <input name="name" value="' + all[i].name + '"></label><label>Notes <textarea name="notes">' + all[i].notes + '</textarea></label><button>Save</button></form>'; }</script>`);
      }
      // La ficha se dibuja después, y una vez guardada tarda más que la lectura ("slow") o no termina ("never").
      if (mode === "slow" || mode === "never") {
        if (req.method === "POST") {
          saves += 1;
          return go("/people");
        }
        const draw = `d.innerHTML = '<h1>Ana</h1><form method="post"><label>City <input name="city" value="${saves ? "Lima" : "Salta"}"></label><label>Owner <input name="owner" value="${saves ? "" : "Bruno"}"></label><button>Save</button></form>'`;
        reads += 1;
        return page(`<p>People</p><div id="d"></div><script>${saves === 0 || (mode === "slow" && reads > 4) ? draw : ""}</script>`);
      }
      // El botón que parece guardar solo abre más opciones: el que guarda es otro.
      if (mode === "details") {
        if (req.method === "POST") {
          people.push("Zoe");
          return go("/people");
        }
        return page(`<table><tr><th>Name</th></tr>${people.map((p) => `<tr><td>${p}</td></tr>`).join("")}</table><form method="post"><label><input type="radio" name="who">Zoe</label><button type="button" onclick="more.hidden = !more.hidden">Update details</button><p id="more" hidden>Extra options</p><button>Save</button></form>`);
      }
      // Una pantalla de la que solo se sale con "Cancel", que también manda el formulario.
      if (mode === "cancel") return req.method === "POST" ? go("/people") : page(req.url === "/edit" ? `<form method="post"><button>Cancel</button></form>` : `<button onclick="m.hidden = false">Actions</button><p id="m" hidden><a href="/edit">Edit</a></p><button onclick="this.after('Comment')">Respond</button>`);
      // Dos páginas que se enlazan y nunca se ven iguales: muestran cuántas veces se abrieron.
      if (mode === "clock") return page(`<p>Opened ${(saves += 1)} times</p><a href="${req.url === "/people" ? "/visits" : "/people"}">${req.url === "/people" ? "Visits" : "People"}</a>`);
      if (mode === "still") return page(`<a href="${req.url === "/people" ? "/visits" : "/people"}">${req.url === "/people" ? "Visits" : "People"}</a>`);
      // Pierde la ciudad al dar de alta y la guarda al editar.
      if (mode === "city-first") {
        const form = (name: string, at: string, button: string) => `<form method="post"><label>Name <input name="name" value="${name}"></label><label>City <input name="city" value="${at}"></label><button>${button}</button></form>`;
        if (req.method === "POST") {
          const sent = new URLSearchParams(body);
          if (req.url === "/people") people.push(sent.get("name") ?? "");
          city = req.url === "/people" ? "" : (sent.get("city") ?? "");
          return go("/people");
        }
        if (req.url === "/people/3") return page(form(people[2] ?? "", city, "Save"));
        return page(`<table><tr><th>Name</th><th>City</th><th></th></tr>${people.map((p, i) => `<tr><td>${p}</td><td>${i === 2 ? city : "Jujuy"}</td><td><a href="/people/${i + 1}">Edit</a></td></tr>`).join("")}</table>${form("", "", "Add")}`);
      }
      if (mode === "short") {
        // Corta el nombre al dar de alta, pero no al editar.
        if (req.method === "POST") {
          const sent = new URLSearchParams(body);
          people = ["Ana", "Luis", req.url === "/people" ? (sent.get("name") ?? "").slice(0, 3) : (sent.get("name") ?? "")];
          city = sent.get("city") ?? "";
          return go("/people");
        }
        const form = (name: string, at: string, button: string) => `<form method="post"><label>Name <input name="name" value="${name}"></label><label>City <input name="city" value="${at}"></label><button>${button}</button></form>`;
        if (req.url === "/people/3") return page(form(people[2] ?? "", city, "Save"));
        return page(`<table><tr><th>Name</th><th>City</th><th></th></tr>${people.map((p, i) => `<tr><td>${p}</td><td>${i === 2 ? city : ""}</td><td><a href="/people/${i + 1}">Edit</a></td></tr>`).join("")}</table>${form("", "", "Add")}`);
      }
      if (mode.startsWith("archive")) {
        if (req.method === "POST") {
          people = ["Ana"];
          return go("/people");
        }
        if (req.url?.startsWith("/people/")) return page(`<h1>Luis</h1><p>Status: archived</p>`);
        const old = req.url?.includes("archived") ? (people.length === 1 && mode !== "archive-loses" ? ["Luis"] : []) : people;
        // Con un solo registro no hay lista que reconocer: su nombre es nada más que un enlace.
        if (mode === "archive-link" && req.url?.includes("archived")) return page(`<div><a href="/people/9">${old[0]}</a></div>`);
        if (mode === "archive-title" && req.url?.includes("archived")) return page(`<title>${old[0]} - Archive</title><p>1 result</p>`);
        return page(`<a href="/people?archived">Archived</a><table><tr><th>Name</th><th></th></tr>${old.map((p) => `<tr><td>${mode === "archive-own" ? `<a href="/people/${p}">${p}</a>` : p}</td><td><form method="post"><button>Archive</button></form></td></tr>`).join("")}</table>`);
      }
      if (req.method === "POST") {
        saves += 1;
        if (mode === "crash") return page("<h1>Oops</h1>", 500);
        if (mode === "city" || mode === "city-lost") {
          if (mode === "city") city = new URLSearchParams(body).get("city") ?? "";
          return go("/people?ok=1");
        }
        if (mode === "refuse") return page(`<p>Invalid</p><form method="post"><label>Name <input name="name"></label><button>Add</button></form>`, 422);
        const name = new URLSearchParams(body).get("name") ?? "";
        if (mode !== "not-saved") people.push(name);
        if (mode === "twice") people.push(name);
        return go("/people?ok=1");
      }
      if (mode.startsWith("city")) return page(`<table><tr><th>Name</th><th>City</th></tr><tr><td>Ana</td><td>${city}</td></tr></table><form method="post"><label>Name <input name="name" value="Ana"></label><label>City <input name="city" value="${city}"></label><button>Save</button></form>`);
      return page(`${req.url?.includes("ok=1") ? "<p>Saved!</p>" : ""}<table><tr><th>Name</th></tr>${people.map((p) => `<tr><td>${p}</td></tr>`).join("")}</table><form method="post"><label>Name <input name="name"></label>${mode === "color" ? `<label>Color <input name="color"></label>` : ""}<button>Add</button></form>`);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => void server.close());
beforeEach(() => {
  mode = "ok";
  people = ["Ana", "Luis"];
  notes = ["Likes tea", "Allergic to nuts"];
  saves = 0;
});

const login = { steps: [{ do: "fill", on: 1, value: "admin" }, { do: "fill", on: 2, value: "s3cr3t!" }, { do: "click", on: 3 }], more: true };
const add = { steps: [{ do: "fill", on: 1, value: "Zoe" }, { do: "click", on: 2 }], more: false, expect: [{ kind: "added", values: ["Zoe"] }] };
const ok = { verdict: "ok", summary: "Se agregó a Zoe.", reason: "Fila nueva." };

async function run(answers: Partial<Record<AskRole, unknown[]>>, goal = "add Zoe", opts: CoreOptions = {}, extra: { artifactsDir?: string; recordVideoOnFailure?: boolean } = {}) {
  const prompts: string[] = [];
  const ask = async (role: AskRole, _system: string, user: string) => {
    prompts.push(`${role}\n${user}`);
    const list = answers[role] ?? [];
    const answer = list.length > 1 ? list.shift() : list[0];
    if (answer instanceof Error) throw answer;
    return answer as Record<string, unknown>;
  };
  const input = safeParseRunInput({ baseUrl: `${base}/`, steps: [{ action: "goto", url: "/" }] });
  if (!input.success) throw input.error;
  const result = await runCoreFlow({ ...input.data, ...extra, assist: { v2: true, goal } }, { ask }, opts);
  return { result, prompts, roles: prompts.map((p) => p.split("\n")[0]) };
}

describe("runCoreFlow", { timeout: 30_000 }, () => {
  it.each([["archive", "success"], ["archive-link", "success"], ["archive-title", "success"], ["archive-loses", "inconclusive"]] as const)("busca dónde quedó un registro que dejó su lista: %s → %s", async (kind, verdict) => {
    mode = kind;
    const archive = { steps: [{ do: "click", on: { name: "Archive", row: "Luis" } }], more: false, expect: [{ kind: "modified", values: ["Luis", "archivado"] }] };
    const { result, prompts } = await run({ planner: [login, archive, { steps: [{ do: "click", on: { name: "Archived" } }], more: false }], judge: [ok] }, "archive Luis");
    expect(prompts.some((p) => p.includes('"Luis" ya no está en esta lista'))).toBe(true);
    expect(result.verdict).toBe(verdict);
  });
  it("si la IA da vueltas entre las mismas pantallas, se le saca ese control y, si insiste, se corta", async () => {
    mode = "archive";
    const around = { steps: [{ do: "click", on: { name: "Archived" } }], more: true };
    const warned = (prompts: string[]) => prompts.filter((p) => p.includes("POR QUÉ TE CONSULTO: Ya hiciste")).length;
    const lost = await run({ planner: [login, around], judge: [{ ...ok, verdict: "agent-failed" }] }, "archive Luis");
    // La segunda es porque insistió con un control que ya no se le ofrecía.
    expect(warned(lost.prompts)).toBe(2);
    const offered = lost.prompts.filter((p) => p.includes("POR QUÉ TE CONSULTO: Ya hiciste")).map((p) => p.split("PANTALLA ACTUAL:")[1]);
    expect(offered.join()).not.toContain('"Archived"');
    expect(lost.result.verdict).toBe("fail-agent-lost");
  });
  it.each(["clock", "still"] as const)("reconoce la vuelta entre dos páginas y avisa antes de cortar, cambie o no su texto: %s", async (kind) => {
    mode = kind;
    const to = (name: string) => ({ steps: [{ do: "click", on: { name } }], more: true });
    const { prompts } = await run({ planner: [login, to("Visits"), to("People"), to("Visits"), to("People"), to("Visits")], judge: [{ ...ok, verdict: "agent-failed" }] });
    expect(prompts.map((p) => p.includes("POR QUÉ TE CONSULTO: Ya hiciste")).indexOf(true)).toBe(6);
    // Al volver ya sabe qué probó desde ahí y adónde lo llevó.
    expect(prompts[3]).toContain('Desde esta pantalla ya probaste: clic en "Visits" (llevó a /visits)');
  });
  it("si el último clic no mandó lo que se eligió, pide buscar el botón que guarda", async () => {
    mode = "details";
    const choose = { steps: [{ do: "click", on: { name: "Zoe" } }, { do: "click", on: { name: "Update details" } }], more: false, expect: [{ kind: "added", values: ["Zoe"] }] };
    const { result, prompts } = await run({ planner: [login, choose, { steps: [{ do: "click", on: { name: "Save" } }], more: false, expect: choose.expect }], judge: [ok] });
    expect(prompts[2]).toContain("todavía no se envió");
    expect(result.verdict).toBe("success");
  });
  it.each([["slow", "fail-app-bug", "Owner"], ["never", "fail-app-bug", "no terminó de cargar"]] as const)("si la pantalla donde se guardó vuelve vacía, la lee de nuevo y nunca aprueba sin verla: %s", async (kind, verdict, says) => {
    mode = kind;
    reads = 0;
    const edit = { steps: [{ do: "fill", on: { name: "City" }, value: "Lima" }, { do: "click", on: { name: "Save" } }], more: false, expect: [] };
    const { result, prompts } = await run({ planner: [login, edit], judge: [kind === "slow" ? { ...ok, verdict: "app-failed" } : ok] }, "change only the city to Lima");
    expect(prompts.at(-1)).toContain(says);
    expect(result.verdict).toBe(verdict);
  });
  it("volver con Cancelar y repetir el mismo camino avisa y saca ese control, en vez de cortar", async () => {
    mode = "cancel";
    const to = (name: string) => ({ steps: [{ do: "click", on: { name } }], more: true });
    const { prompts } = await run({ planner: [login, to("Actions"), to("Edit"), to("Cancel"), to("Actions"), to("Respond"), { steps: [], more: false }], judge: [{ ...ok, verdict: "agent-failed" }] });
    const warned = prompts.findIndex((p) => p.includes("POR QUÉ TE CONSULTO: Ya hiciste"));
    expect(warned).toBe(5);
    const offered = prompts[warned]?.split("PANTALLA ACTUAL:")[1];
    expect(offered).toContain('"Respond"');
    expect(offered).not.toContain('"Actions"');
  });
  it("si la máquina no puede grabar video, la prueba se hace igual", async () => {
    const launch = chromium.launch.bind(chromium);
    const spy = vi.spyOn(chromium, "launch").mockImplementationOnce(async (options) => {
      const browser = await launch(options);
      const open = browser.newContext.bind(browser);
      browser.newContext = async (o) => {
        const context = await open();
        if (o?.recordVideo) context.newPage = () => Promise.reject(new Error("Executable doesn't exist at ffmpeg"));
        return context;
      };
      return browser;
    });
    const { result } = await run({ planner: [login, add], judge: [ok] }, "add Zoe", {}, { artifactsDir: tmpdir(), recordVideoOnFailure: true });
    spy.mockRestore();
    expect(result.verdict).toBe("success");
  });
  it.each([["private", "success", "BIEN"], ["private-lost", "inconclusive", "SIN COMPROBAR"]] as const)("una casilla que pide el objetivo se comprueba en el registro: %s → %s", async (kind, verdict, line) => {
    mode = kind;
    const open = { steps: [{ do: "click", on: { name: "New" } }], more: true };
    const create = { steps: [{ do: "fill", on: { name: "Name" }, value: "Zoe" }, { do: "check", on: { name: "Make person private" } }, { do: "click", on: { name: "Add" } }], more: false, expect: [{ kind: "added", values: ["Zoe"] }] };
    const { result, prompts } = await run({ planner: [login, open, create, { steps: [], more: false }], judge: [ok] }, "add Zoe as a private person");
    expect(prompts.at(-1)).toContain(`${line}: "Make person private"`);
    expect(result.verdict).toBe(verdict);
  });
  it("si la app guardó otro dato y el agente lo corrigió después, la falla no se tapa", async () => {
    mode = "short";
    const create = { steps: [{ do: "fill", on: { name: "Name" }, value: "Zoey" }, { do: "fill", on: { name: "City" }, value: "Salta" }, { do: "click", on: { name: "Add" } }], more: true };
    const open = { steps: [{ do: "click", on: { name: "Edit", row: "Zoe" } }], more: true };
    const fix = { steps: [{ do: "fill", on: { name: "Name" }, value: "Zoey" }, { do: "click", on: { name: "Save" } }], more: false, expect: [{ kind: "added", values: ["Zoey"] }] };
    const { result, prompts } = await run({ planner: [login, create, open, fix], judge: [ok] }, "add Zoey from Salta");
    expect(prompts.at(-1)).toContain('la app guardó "Zoe" y hubo que corregirlo');
    expect(result.verdict).toBe("fail-app-bug");
  });
  it("si la app perdió un dato y la segunda vuelta lo repone, la falla no se tapa", async () => {
    mode = "city-first";
    const create = { steps: [{ do: "fill", on: { name: "Name" }, value: "Zoe" }, { do: "fill", on: { name: "City" }, value: "Salta" }, { do: "click", on: { name: "Add" } }], more: false, expect: [{ kind: "added", values: ["Zoe", "Salta"] }] };
    const open = { steps: [{ do: "click", on: { name: "Edit", row: "Zoe" } }], more: true };
    const fix = { steps: [{ do: "fill", on: { name: "City" }, value: "Salta" }, { do: "click", on: { name: "Save" } }], more: false };
    const { result } = await run({ planner: [login, create, open, fix], judge: [{ ...ok, verdict: "missing" }, ok] }, "add Zoe from Salta");
    expect(city).toBe("Salta");
    expect(result.verdict).toBe("fail-app-bug");
  });
  it("un registro que dejó su lista se busca primero por su propio enlace, sin consultar a la IA", async () => {
    mode = "archive-own";
    const archive = { steps: [{ do: "click", on: { name: "Archive", row: "Luis" } }], more: false, expect: [{ kind: "modified", values: ["Luis", "archived"] }] };
    const { result, prompts, roles } = await run({ planner: [login, archive], judge: [ok] }, "archive Luis");
    expect(roles).toEqual(["planner", "planner", "judge"]);
    expect(prompts.at(-1)).toContain("ahora se ve en /people/Luis");
    expect(result.verdict).toBe("success");
  });
  it("un valor que el objetivo no nombra y no se ve no impide aprobar; uno que sí nombra, lo impide", async () => {
    const withColor = { ...add, steps: [{ do: "fill", on: 1, value: "Zoe" }, { do: "fill", on: 2, value: "red" }, { do: "click", on: 3 }] };
    mode = "color";
    expect((await run({ planner: [login, withColor], judge: [ok] })).result.verdict).toBe("success");
    people = ["Ana"];
    expect((await run({ planner: [login, withColor, { steps: [], more: false }], judge: [ok] }, "add Zoe with color red")).result.verdict).toBe("inconclusive");
  });
  it("si al escribir aparecen sugerencias que el plan no previó, pregunta antes de seguir", async () => {
    mode = "suggest";
    const pick = { steps: [{ do: "click", on: { name: "Zoe" } }, { do: "click", on: { name: "Add" } }], more: false, expect: add.expect };
    const { result, prompts } = await run({ planner: [login, add, pick], judge: [ok] });
    expect(prompts.some((p) => p.includes('aparecieron sugerencias: "Zoe"'))).toBe(true);
    expect(people).toEqual(["Ana", "Luis", "Zoe"]);
    expect(result.verdict).toBe("success");
  });
  it("si el formulario queda vacío después de guardar, avisa que ya se guardó y permite cargar el que sigue", async () => {
    mode = "another";
    const person = (value: string, more: boolean) => ({ steps: [{ do: "fill", on: 1, value }, { do: "click", on: 2 }], more, expect: [{ kind: "added", values: ["Zoe"] }, { kind: "added", values: ["Max"] }] });
    const { result, prompts } = await run({ planner: [login, person("Zoe", true), person("Zoe", true), person("Max", false)], judge: [ok] }, "add Zoe and Max");
    const planner = prompts.filter((p) => p.startsWith("planner"));
    expect(planner[2]).toMatch(/La app aceptó .*"Zoe"/);
    expect(planner[3]).toContain("no lo cargues otra vez");
    expect(people).toEqual(["Ana", "Luis", "Zoe", "Max"]);
    expect(result.verdict).toBe("success");
  });
  describe("un formulario abierto sobre la lista, sin dirección propia", () => {
    const edit = (on: number, value: string, values: string[]) => [login, { steps: [{ do: "click", on: 1 }], more: true }, { steps: [{ do: "fill", on, value }, { do: "click", on: 5 }], more: false, expect: [{ kind: "modified", values }] }];
    it("vuelve a abrir el registro para ver el dato que la lista no muestra", async () => {
      mode = "dialog";
      const { result } = await run({ planner: edit(4, "Likes coffee", ["Ana", "Likes coffee"]), judge: [ok] }, "change the notes of Ana to Likes coffee");
      expect(result.verdictReason).not.toContain("Comprobación");
      expect(result.verdict).toBe("success");
      mode = "dialog-loses";
      const lost = await run({ planner: edit(4, "Likes milk", ["Ana", "Likes milk"]), judge: [ok] }, "change the notes of Ana to Likes milk");
      expect(lost.result.verdict).not.toBe("success");
    });
    it("nota que se borró un dato que nadie tocó, aunque el registro cambie de nombre", async () => {
      mode = "dialog";
      expect((await run({ planner: edit(3, "Anabel", ["Anabel"]), judge: [ok] }, "rename Ana to Anabel")).result.verdict).toBe("success");
      people = ["Ana", "Luis"];
      mode = "dialog-clears";
      const { result } = await run({ planner: edit(3, "Anabel", ["Anabel"]), judge: [ok] }, "rename Ana to Anabel");
      expect(result.verdict).not.toBe("success");
      expect(result.verdictReason).toContain('"Notes" dice "" y antes decía "Likes tea"');
    });
  });
  it("aprueba cuando los datos y la revisión final coinciden", async () => {
    const { result, roles, prompts } = await run({ planner: [login, add], judge: [ok] });
    expect(result).toMatchObject({ ok: true, verdict: "success", stopReason: "reviewed" });
    expect(roles).toEqual(["planner", "planner", "judge"]);
    expect(prompts[2]).toContain("Se agregó: Name: Zoe");
    expect(people).toEqual(["Ana", "Luis", "Zoe"]);
  });

  it("nunca deja la contraseña en eventos, resultados ni consultas a la IA", async () => {
    const { result, prompts } = await run({ planner: [login, add], judge: [ok] });
    expect(JSON.stringify(result) + prompts.join()).not.toContain("s3cr3t!");
  });

  it("no aprueba si la IA dice que está bien pero el dato no quedó guardado", async () => {
    mode = "not-saved";
    const { result } = await run({ planner: [login, add], judge: [ok] });
    expect(result).toMatchObject({ ok: false, verdict: "fail-app-bug" });
    expect(result.verdictReason).toContain("los datos están igual que antes");
  });

  it("no aprueba si la IA no está de acuerdo, y le muestra lo que nadie pidió", async () => {
    mode = "twice";
    const { result, prompts } = await run({ planner: [login, add], judge: [{ verdict: "app-failed", summary: "Se agregó dos veces.", reason: "" }] });
    expect(prompts.at(-1)?.match(/Se agregó: Name: Zoe/g)).toHaveLength(2);
    expect(result).toMatchObject({ ok: false, verdict: "fail-app-bug" });
  });

  it("si la app falla con un 500 lo informa sin gastar otra consulta", async () => {
    mode = "crash";
    const { result, roles } = await run({ planner: [login, add], judge: [ok] });
    expect(result).toMatchObject({ ok: false, verdict: "fail-app-bug", stopReason: "app-blocking-error" });
    expect(roles).not.toContain("judge");
    expect(saves).toBe(1);
  });

  it("no entra en un bucle cuando la IA insiste con lo mismo", async () => {
    const stuck = { steps: [{ do: "click", on: { name: "No existe" } }], more: true };
    const { result, roles } = await run({ planner: [login, stuck], judge: [{ verdict: "agent-failed", summary: "No se pudo.", reason: "" }] });
    expect(result).toMatchObject({ ok: false, verdict: "fail-agent-lost" });
    expect(roles.length).toBeLessThanOrEqual(5);
  });

  it("deja de insistir cuando la app rechaza dos veces los mismos datos", async () => {
    mode = "refuse";
    const { result, roles, prompts } = await run({ planner: [login, add], judge: [{ verdict: "app-failed", summary: "La app rechaza datos válidos.", reason: "" }] });
    expect(result.verdict).toBe("fail-app-bug");
    expect(saves).toBe(2);
    expect(roles).toEqual(["planner", "planner", "planner", "judge"]);
    expect(prompts.at(-1)).toContain("rechazó dos veces el mismo envío");
  });

  it("completa lo que falta una sola vez", async () => {
    const missing = { verdict: "missing", summary: "Falta agregar a Zoe.", reason: "No está en la lista." };
    const { result, roles } = await run({ planner: [login, { steps: [], more: false }, add], judge: [missing, ok] });
    expect(result.verdict).toBe("success");
    expect(roles).toEqual(["planner", "planner", "judge", "planner", "judge"]);
    const again = await run({ planner: [login, { steps: [], more: false }], judge: [missing] });
    expect(again.result.verdict).toBe("fail-agent-lost");
  });

  const full = 'Enter with "admin" and "s3cr3t!". Then add Zoe.';
  const saved = async () => (await run({ planner: [login, add], judge: [ok] }, full)).result.recipe;
  it("repite una corrida aprobada con una sola consulta", async () => {
    const recipe = await saved();
    expect(JSON.stringify(recipe)).not.toContain("s3cr3t!");
    people = ["Ana", "Luis"];
    const { result, roles } = await run({ judge: [ok] }, full, { recipe });
    expect(result).toMatchObject({ ok: true, replay: "complete" });
    expect(result.recipe).toEqual(recipe);
    expect(JSON.stringify(result.events)).not.toContain("s3cr3t!");
    expect(roles).toEqual(["judge"]);
    expect(people).toEqual(["Ana", "Luis", "Zoe"]);
  });
  it("al repetir detecta que la app dejó de guardar", async () => {
    const recipe = await saved();
    mode = "not-saved";
    const { result } = await run({ judge: [ok] }, full, { recipe });
    expect(result).toMatchObject({ ok: false, verdict: "fail-app-bug", replay: "complete" });
  });
  it("si la pantalla cambió, planea desde el paso que falló", async () => {
    const recipe = await saved();
    people = ["Ana", "Luis"];
    recipe!.steps[4] = { do: "click", target: { name: "Botón viejo" } };
    const { result, roles, prompts } = await run({ planner: [{ steps: [{ do: "click", on: 2 }], more: false }], judge: [ok] }, full, { recipe });
    expect(prompts[0]).toContain("Botón viejo");
    expect(roles).toEqual(["planner", "judge"]);
    expect(result).toMatchObject({ ok: true, replay: "partial" });
    // Lo que tiene que verse al final no se pierde por haber replaneado una parte.
    expect(result.recipe?.expect).toEqual(add.expect);
    expect(people).toEqual(["Ana", "Luis", "Zoe"]);
  });

  it("volver a guardar lo que ya estaba no se aprueba ni culpa a la app; perder un cambio sí es una falla", async () => {
    const setCity = { steps: [{ do: "fill", on: 2, value: "Salta" }, { do: "click", on: 3 }], more: false, expect: [{ kind: "modified", values: ["Salta"] }] };
    mode = "city";
    city = "Salta";
    expect((await run({ planner: [login, setCity], judge: [ok] }, "set city Salta")).result.verdict).toBe("inconclusive");
    mode = "city-lost";
    city = "Tigre";
    expect((await run({ planner: [login, setCity], judge: [ok] }, "set city Salta")).result.verdict).toBe("fail-app-bug");
  });

  it("una caída de la IA es un problema de entorno, no de la app", async () => {
    const { result } = await run({ planner: [new AiProviderError("La IA no respondió.")] });
    expect(result).toMatchObject({ ok: false, verdict: "inconclusive-environment", stopReason: "ai-provider-failed", verdictReason: "La IA no respondió." });
  });
});
