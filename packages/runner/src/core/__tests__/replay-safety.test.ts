import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { expect, it } from "vitest";
import { safeParseRunInput } from "../../schema.js";
import { runCoreFlow, type CoreOptions } from "../run.js";

const serve = async (handler: (method: string) => { html?: string; go?: string }) => {
  const server = createServer((req, res) => {
    req.resume().on("end", () => {
      const r = handler(req.method ?? "GET");
      if (r.go) return res.writeHead(303, { location: r.go }).end();
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(r.html);
    });
  });
  await new Promise<void>((ok) => server.listen(0, "127.0.0.1", ok));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/`, close: () => { server.closeAllConnections(); server.close(); } };
};
async function run(url: string, goal: string, plan: unknown, opts: CoreOptions = {}) {
  const prompts: string[] = [];
  const ask = async (role: string, _s: string, user: string) => {
    prompts.push(user);
    return (role === "judge" ? { verdict: "ok", summary: "ok", reason: "" } : plan) as Record<string, unknown>;
  };
  const input = safeParseRunInput({ baseUrl: url, steps: [{ action: "goto", url: "/" }] });
  if (!input.success) throw input.error;
  return { result: await runCoreFlow({ ...input.data, assist: { v2: true, goal } }, { ask }, opts), prompts };
}

it("no aprueba un envío perdido aunque el valor venga precargado en el formulario", { timeout: 30_000 }, async () => {
  const app = await serve((m) => m === "POST" ? { go: "/" } : { html: `<table><tr><th>Name</th><th>Stock</th></tr><tr><td>Hammer</td><td>7</td></tr></table><form method="post"><label>Quantity <input name="q" value="1"></label><button>Restock Hammer</button></form>` });
  const plan = { steps: [{ do: "fill", on: 1, value: "1" }, { do: "click", on: 2 }], more: false, expect: [{ kind: "modified", values: ["Hammer"] }] };
  const { result } = await run(app.url, "Restock 1 unit of Hammer", plan);
  app.close();
  expect(result.ok).toBe(false);
});

it("al repetir, un campo de contraseña que ya no está no la deja en eventos ni consultas", { timeout: 40_000 }, async () => {
  let label = "Password";
  let type = "password";
  const app = await serve((m) => m === "POST" ? { go: "/" } : { html: `<form method="post"><label>${label} <input type="${type}" name="p"></label><button>Enter</button></form>` });
  const goal = 'Enter with "Zq9!vault".';
  const plan = { steps: [{ do: "fill", on: 1, value: "Zq9!vault" }, { do: "click", on: 2 }], more: false };
  const recipe = (await run(app.url, goal, plan)).result.recipe;
  expect(recipe).toBeDefined();
  label = "Access key";
  const { result, prompts } = await run(app.url, goal, plan, { recipe });
  label = "Password";
  type = "text";
  const visible = (await run(app.url, goal, plan, { recipe })).result;
  app.close();
  expect(JSON.stringify([visible.events, visible.finalPlan])).not.toContain("Zq9!vault");
  expect(JSON.stringify(result.events)).not.toContain("Zq9!vault");
  expect(prompts.map((p) => p.replace(/^OBJETIVO:.*$/m, "")).join("\n")).not.toContain("Zq9!vault");
});
