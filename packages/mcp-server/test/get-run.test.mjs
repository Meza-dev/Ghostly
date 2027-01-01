import assert from "node:assert/strict";
import { createServer } from "node:http";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const connect = async (t, reply) => {
  const seen = [];
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (d) => (body += d)).on("end", () => {
      seen.push(body && JSON.parse(body));
      res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(reply));
    });
  });
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  const client = new Client({ name: "get-run-test", version: "1.0.0" });
  const root = fileURLToPath(new URL("..", import.meta.url));
  await client.connect(new StdioClientTransport({ command: process.execPath, args: ["--import", "tsx", "src/index.ts"], cwd: root, stderr: "ignore" }));
  t.after(async () => {
    await client.close();
    server.close();
  });
  const apiUrl = `http://127.0.0.1:${server.address().port}`;
  const call = async (name, args) => JSON.parse((await client.callTool({ name, arguments: { apiUrl, apiKey: "k", ...args } })).content[0].text);
  return { call, seen };
};

test("get_run tells which data is wrong, unproven and changed", async (t) => {
  const { call } = await connect(t, {
    id: "r1", status: "fail", verdict: "fail-app-bug", steps: [{ index: 0, action: "goto", ok: true }],
    events: [
      { type: "victory_check", payload: { checks: ["MAL: old"], changes: [] } },
      { type: "victory_check", payload: { checks: ['BIEN: "Name" quedó con "Drill"', 'MAL: se envió "Price" = "29.90" y la app muestra "29"', "SIN COMPROBAR: x"], changes: ["row added"] } },
    ],
  });
  const { run } = await call("get_run", { runId: "r1" });
  assert.deepEqual(run.data, { wrong: ['se envió "Price" = "29.90" y la app muestra "29"'], unproven: ["x"], right: ['"Name" quedó con "Drill"'], changes: ["row added"] });
  assert.equal(run.events, undefined);
});

test("submit_plan always sends the goal and the written steps, and only turns the AI off when asked", async (t) => {
  const { call, seen } = await connect(t, { ok: true, id: "r1" });
  const plan = { project: "p", goal: "Add Drill", baseUrl: "http://127.0.0.1:9", stepsJson: '[{"action":"goto","url":"/"}]' };
  await call("submit_plan", plan);
  await call("submit_plan", { ...plan, assistV2: false });
  await call("submit_plan", { ...plan, assistV2: true });
  const sent = { v2: true, goal: "Add Drill", isFullPlan: true };
  assert.deepEqual(seen.map((b) => b.assist), [sent, { ...sent, ai: false }, { ...sent, ai: true }]);
  assert.equal(seen[0].assisted.goal, "Add Drill");
});
