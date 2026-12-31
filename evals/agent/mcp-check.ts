// Sends written plans through the real MCP server and API, as Claude or Cursor would, and prints what they would read.
// Usage: tsx mcp-check.ts <apiUrl> <ai|code> <task ids...>. The key is read from ~/.ghostly/auth.json, as in a normal install.
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { exam, expectedData, sameData } from "./exam.js";

const [apiUrl, mode, ...ids] = process.argv.slice(2);
const from = createRequire(new URL("../../packages/mcp-server/package.json", import.meta.url));
const { Client } = from("@modelcontextprotocol/sdk/client/index.js");
const { StdioClientTransport } = from("@modelcontextprotocol/sdk/client/stdio.js");
const root = new URL("../../", import.meta.url).pathname;
const client = new Client({ name: "mcp-check", version: "1.0.0" });
await client.connect(new StdioClientTransport({ command: `${root}apps/api/node_modules/.bin/tsx`, args: [`${root}packages/mcp-server/src/index.ts`], env: { ...process.env as Record<string, string>, GHOST_API_URL: apiUrl! }, stderr: "ignore" }));
const call = async (name: string, args: Record<string, unknown>) => JSON.parse(((await client.callTool({ name, arguments: { apiUrl, ...args } })) as any).content[0].text);

// The person creates the project in Ghostly first; the MCP only lists them.
const { apiKey } = JSON.parse(readFileSync(`${process.env.HOME}/.ghostly/auth.json`, "utf8"));
const project = await (await fetch(`${apiUrl}/v1/projects`, { method: "POST", headers: { "content-type": "application/json", "x-api-key": apiKey }, body: JSON.stringify({ label: "mcp-check", color: "#22c55e" }) })).json() as { id: string };

const plans = readFileSync(process.env.EVAL_PLANS ?? new URL("./plans.jsonl", import.meta.url), "utf8").trim().split("\n").map((l) => JSON.parse(l));
for (const id of ids) {
  const task = exam.find((t) => t.id === id)!;
  const app = await task.start();
  const start = Date.now();
  const sent = await call("submit_plan", {
    project: project.id, goal: task.goal, baseUrl: app.base, stepsJson: JSON.stringify(plans.find((p) => p.id === id).steps), headless: true,
    ...(process.env.EVAL_NO_VIDEO ? { recordVideoOnFailure: false } : {}),
    victoryTextIncludes: [task.successText], ...(mode === "code" ? { assistV2: false } : {}),
  });
  const answer = JSON.parse(sent.response);
  const runId = answer.runId ?? answer.id;
  let got: any = sent;
  while (runId && Date.now() - start < 400_000) {
    got = await call("get_run", { runId });
    if (!["running", "pending", "queued"].includes(got.run?.status)) break;
    await new Promise((r) => setTimeout(r, 500));
  }
  const dataOk = sameData(await app.readData(), await expectedData(task));
  console.log(JSON.stringify({ id, mode, achievable: task.achievable, dataOk, seconds: Math.round((Date.now() - start) / 1000), read: got.run ?? got }));
  await app.close();
}
await client.close();
process.exit(0);
