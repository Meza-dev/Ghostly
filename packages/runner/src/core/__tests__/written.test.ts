import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { runFlow } from "../../run.js";
import { safeParseRunInput } from "../../schema.js";
import { runCoreFlow } from "../run.js";

type App = { html: string; onPost?: (form: URLSearchParams) => void; more?: string };
/** Una app con clientes: `page` arma la pantalla con los datos de ahora. */
async function serve(page: () => App) {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      const app = page();
      if (req.method === "POST") {
        app.onPost?.(new URLSearchParams(body));
        return res.writeHead(303, { location: "/?ok" }).end();
      }
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(app.html);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => { server.closeAllConnections(); server.close(); } };
}
const customers = (form = '<input id="name" aria-label="Name"  name="name"><select id="city" aria-label="City" name="city"><option value="1">Salta</option><option value="2">Lima</option></select><button id="save">Save</button>', keep = (v: string) => v) => {
  const rows: string[][] = [["Old Client", "Salta"]];
  const page = (): App => ({
    html: `<h1>Clients</h1><table><tr><th>Name</th><th>City</th></tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${c}</td>`).join("")}</tr>`).join("")}</table><form method="post">${form}</form>`,
    onPost: (f) => rows.push([keep(f.get("name") ?? ""), f.get("city") === "2" ? "Lima" : "Salta"]),
  });
  return { rows, page };
};
const GOAL = "Add the client Ana Gomez from Lima";
const PLAN = [
  { action: "goto", url: "/" }, { action: "fill", selector: "#name", value: "Ana Gomez" },
  { action: "selectOption", selector: "#city", value: "2" }, { action: "click", selector: "#save" },
];
const EXPECT = [{ kind: "added", values: ["Ana Gomez", "Lima"] }];
async function run(url: string, steps: unknown[], ai?: { verdict?: string; steps?: unknown[] }, victory?: Record<string, unknown>, maxLoopMs?: number) {
  const prompts: Array<{ role: string; system: string; user: string }> = [];
  const input = safeParseRunInput({ baseUrl: url, steps, defaultTimeoutMs: 3_000 });
  if (!input.success) throw input.error;
  const result = await runCoreFlow({ ...input.data, assist: { v2: true, goal: GOAL, isFullPlan: true, ...(victory ? { victory } : {}), ...(maxLoopMs ? { maxLoopMs } : {}) } }, ai ? {
    ask: async (role, system, user) => {
      prompts.push({ role, system, user });
      if (role === "judge") return { verdict: ai.verdict ?? "ok", summary: "s", reason: "r" };
      return system.includes("ya tiene sus pasos escritos") ? { expect: EXPECT } : { steps: ai.steps ?? [], more: false, expect: EXPECT };
    },
  } : {});
  return { result, prompts };
}

it("sigue los pasos escritos sin pedir otro plan, y aprueba con los datos guardados", { timeout: 40_000 }, async () => {
  const { page, rows } = customers();
  const app = await serve(page);
  const { result, prompts } = await run(app.url, PLAN, {});
  app.close();
  expect(rows).toContainEqual(["Ana Gomez", "Lima"]);
  expect(result).toMatchObject({ ok: true, verdict: "success" });
  expect(result.steps.map((s) => [s.action, s.ok])).toEqual([["goto", true], ["fill", true], ["selectOption", true], ["click", true]]);
  expect(prompts.map((p) => p.role).sort()).toEqual(["judge", "planner"]);
  expect(result.finalPlan?.[1]).toMatchObject({ selector: "#name" });
  expect(result.recipe).toBeUndefined();
});

it("si un paso escrito ya no se puede hacer, la IA sigue desde ahí y se informa cuál fue", { timeout: 60_000 }, async () => {
  const { page, rows } = customers('<input id="name" aria-label="Name" name="name"><select id="city" aria-label="City" name="city"><option value="1">Salta</option><option value="2">Lima</option></select><button id="store">Store</button>');
  const app = await serve(page);
  const { result, prompts } = await run(app.url, PLAN, { steps: [{ do: "click", on: { name: "Store" } }] });
  app.close();
  expect(rows).toHaveLength(2);
  expect(result.ok).toBe(true);
  expect(result.verdictReason).toMatch(/paso 4.*#save/);
  expect(result.steps[3]).toMatchObject({ ok: false, error: expect.stringContaining("#save") });
  expect(prompts.find((p) => p.user.includes("Había un plan escrito"))).toBeDefined();
});

it("no completa un plan incompleto: informa que le falta algo", { timeout: 40_000 }, async () => {
  const { page, rows } = customers();
  const app = await serve(page);
  const { result } = await run(app.url, PLAN.slice(0, 2), { verdict: "missing", steps: [{ do: "click", on: { name: "Save" } }] });
  app.close();
  expect(rows).toHaveLength(1);
  expect(result).toMatchObject({ ok: false, verdict: "fail-test-broken" });
});

it("no aprueba si la app guardó otro dato, aunque la IA diga que sí", { timeout: 40_000 }, async () => {
  const { page } = customers(undefined, (v) => v.slice(0, 5));
  const app = await serve(page);
  const { result } = await run(app.url, PLAN, {});
  app.close();
  expect(result).toMatchObject({ ok: false, verdict: "fail-app-bug" });
});

it("no aprueba si no apareció el texto que el plan esperaba ver", { timeout: 40_000 }, async () => {
  const { page } = customers();
  const app = await serve(page);
  const { result } = await run(app.url, [...PLAN, { action: "waitForSelector", selector: "text=Client added", timeoutMs: 500 }], {});
  app.close();
  expect(result.ok).toBe(false);
  expect(result.verdictReason).toContain("Client added");
});

it("ve un aviso que se borra enseguida", { timeout: 40_000 }, async () => {
  const { page } = customers('<input id="name" aria-label="Name" name="name"><select id="city" aria-label="City" name="city"><option value="1">Salta</option><option value="2">Lima</option></select><button id="save">Save</button><p id="n"></p><script>if(location.search==="?ok"){n.textContent="Client added";setTimeout(()=>n.remove(),250)}</script>');
  const app = await serve(page);
  const { result } = await run(app.url, [...PLAN, { action: "waitForSelector", selector: "text=Client added", timeoutMs: 1_000 }], {});
  app.close();
  expect(result.ok).toBe(true);
});

it("no elige entre dos elementos que coinciden con el selector", { timeout: 60_000 }, async () => {
  const { page, rows } = customers('<input id="name" aria-label="Name" name="name"><button class="b">Save</button><button class="b" name="draft">Save draft</button>');
  const app = await serve(page);
  const { result } = await run(app.url, [PLAN[0], PLAN[1], { action: "click", selector: ".b" }]);
  app.close();
  expect(rows).toHaveLength(1);
  expect(result.ok).toBe(false);
  expect(result.verdictReason).toContain(".b");
});

it("sin IA sigue el plan y comprueba los datos", { timeout: 60_000 }, async () => {
  const good = customers();
  const bad = customers(undefined, (v) => v.slice(0, 5));
  const [a, b] = [await serve(good.page), await serve(bad.page)];
  const [fine, wrong] = [await run(a.url, PLAN), await run(b.url, PLAN)];
  a.close();
  b.close();
  expect(fine.result).toMatchObject({ ok: true, verdict: "success", verdictReason: expect.stringContaining("Sin IA") });
  expect(wrong.result).toMatchObject({ ok: false, verdict: "fail-app-bug" });
});

it("dice que no sabe subir archivos en vez de darlo por hecho", { timeout: 60_000 }, async () => {
  const { page } = customers('<input type="file" id="f" aria-label="File">');
  const app = await serve(page);
  const steps = [{ action: "goto", url: "/" }, { action: "setInputFiles", selector: "#f", files: ["a.png"] }];
  const { result } = await run(app.url, steps);
  const input = safeParseRunInput({ baseUrl: app.url, steps });
  const old = input.success ? await runFlow(input.data) : undefined;
  app.close();
  expect(result.ok).toBe(false);
  expect(result.steps[1]).toMatchObject({ action: "setInputFiles", ok: false });
  expect(old?.ok).toBe(false);
});

it("una contraseña escrita en el plan no queda en los eventos", { timeout: 40_000 }, async () => {
  const { page } = customers('<input id="p" aria-label="Enter it" type="password" name="p"><button id="save">Save</button>');
  const app = await serve(page);
  const { result } = await run(app.url, [PLAN[0], { action: "fill", selector: "#p", value: "Zq9!vault" }, { action: "click", selector: "#nope" }], {});
  app.close();
  expect(JSON.stringify([result.events, result.steps, result.finalPlan, result.verdictReason])).not.toContain("Zq9!vault");
});

it("la repetición simple también elige en listas y marca casillas", { timeout: 40_000 }, async () => {
  const { page, rows } = customers('<input id="name" name="name"><select id="city" name="city"><option value="1">Salta</option><option value="2">Lima</option></select><input type="checkbox" id="vip"><button id="save" disabled>Save</button><script>vip.onchange=()=>save.disabled=!vip.checked</script>');
  const app = await serve(page);
  const input = safeParseRunInput({ baseUrl: app.url, defaultTimeoutMs: 3_000, steps: [...PLAN.slice(0, 3), { action: "check", selector: "#vip" }, PLAN[3]] });
  if (!input.success) throw input.error;
  const result = await runFlow(input.data);
  app.close();
  expect(result.ok).toBe(true);
  expect(rows).toContainEqual(["Ana Gomez", "Lima"]);
});

it("un pedido que la app manda sola mientras se espera no cuenta como un envío", { timeout: 40_000 }, async () => {
  const { page } = customers('<p id="n"></p><script>setTimeout(()=>{fetch("/ping",{method:"PUT"});n.textContent="Ready"},900)</script>');
  const app = await serve(page);
  const { result } = await run(app.url, [PLAN[0], { action: "waitForSelector", selector: "text=Ready" }]);
  app.close();
  expect(result).toMatchObject({ ok: true });
});

it("una condición de victoria que no se cumple solo frena si se pidió que se cumplan todas", { timeout: 60_000 }, async () => {
  const conditions = { selectorVisible: ["#nope"], urlIncludes: ["?ok"] };
  const [a, b] = [await serve(customers().page), await serve(customers().page)];
  const [loose, strict] = await Promise.all([run(a.url, PLAN, {}, conditions), run(b.url, PLAN, {}, { ...conditions, mustAll: true })]);
  a.close();
  b.close();
  expect(loose.result.ok).toBe(true);
  expect(JSON.stringify(loose.result.events)).toContain('una dirección con');
  expect(strict.result.ok).toBe(false);
  expect(strict.result.verdictReason).toContain("#nope");
});

/** Corre lo mismo sin IA y con una IA que dice que está todo bien. */
async function both(html: string, steps: unknown[], maxLoopMs?: number) {
  const [a, b] = [await serve(() => ({ html })), await serve(() => ({ html }))];
  const runs = await Promise.all([run(a.url, steps, undefined, undefined, maxLoopMs), run(b.url, steps, {}, undefined, maxLoopMs)]);
  a.close();
  b.close();
  return runs.map((r) => r.result);
}

it("un clic escrito que no hace nada se informa, y sin IA no se aprueba", { timeout: 40_000 }, async () => {
  const [alone, ai] = await both('<h1>Home</h1><button id="dead">Delete</button>', [PLAN[0], { action: "click", selector: "#dead" }, { action: "waitForSelector", selector: "h1" }]);
  expect(alone?.ok).toBe(false);
  for (const r of [alone, ai]) expect(r?.verdictReason).toContain('"Delete" no produjo ningún cambio');
});

it("no aprueba si no aparece un elemento esperado, ni si su texto está en otra parte", { timeout: 60_000 }, async () => {
  const html = '<p id="status">Status: Pending</p><ul><li>Invoice 7 Paid</li></ul>';
  const wait = (selector: string) => [PLAN[0], { action: "waitForSelector", selector, timeoutMs: 500 }];
  const results = [...(await both(html, wait("#toast"))), ...(await both(html, wait('#status:has-text("Paid")')))];
  expect(results.map((r) => r.ok)).toEqual([false, false, false, false]);
});

it("no aprueba un plan que se cortó por tiempo", { timeout: 40_000 }, async () => {
  const results = await both("<h1>Home</h1>", PLAN, 1);
  expect(results.map((r) => [r.ok, r.stopReason])).toEqual([[false, "time-exhausted"], [false, "time-exhausted"]]);
  expect(results[0]?.verdictReason).toContain("se cortó");
});

it("guarda el plan de forma que se pueda repetir: opciones múltiples y tiempo de espera", { timeout: 40_000 }, async () => {
  const [r] = await both('<select id="tags" aria-label="Tags" multiple><option value="1">A</option><option value="2">B</option></select>', [
    PLAN[0], { action: "selectOption", selector: "#tags", value: ["1", "2"] }, { action: "waitForSelector", selector: "#tags", timeoutMs: 700 },
  ]);
  const chunk = r?.events.find((e) => e.type === "plan_chunk")?.payload as { steps: unknown[] };
  expect(chunk.steps[1]).toMatchObject({ value: ["1", "2"] });
  expect(chunk.steps[2]).toMatchObject({ timeoutMs: 700 });
});

it("una tecla que no existe hace fallar ese paso, no la corrida", { timeout: 40_000 }, async () => {
  const [r] = await both("<h1>Home</h1>", [PLAN[0], { action: "press", key: "NoSuchKey" }]);
  expect(r).toMatchObject({ ok: false });
  expect(r?.steps[1]).toMatchObject({ action: "press", ok: false });
});

it("una contraseña que ya está en pantalla no se manda a la IA aunque su selector no lo diga", { timeout: 40_000 }, async () => {
  const app = await serve(() => ({ html: '<input type="password" id="f2" aria-label="Enter it">' }));
  const { prompts } = await run(app.url, [PLAN[0], { action: "fill", selector: "#f2", value: "Zq9!vault" }], {});
  app.close();
  expect(prompts.length).toBeGreaterThan(0);
  expect(JSON.stringify(prompts)).not.toContain("Zq9!vault");
});
