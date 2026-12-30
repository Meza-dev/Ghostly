// Runs one task like the web app does (first look, first plan, assisted run) and prints one JSON line.
import { captureRecon, runAssistedFlow, safeParseRunInput } from "../../packages/runner/dist/index.js";
import { loadConfig } from "../../apps/api/src/config.js";
import { createHealer, createJudge, createStrategist } from "../../apps/api/src/services/assist-orchestrator.js";
import { expectedData, readData, sameData, startApp } from "./app.js";
import { achievable, successText, tasks } from "./tasks.js";

const task = tasks.find((t) => t.id === process.argv[2]);
if (!task) throw new Error(`Unknown task ${process.argv[2]}`);

// Ghostly only reports its model calls through the debug log. A request without a response is a failed call.
process.env.ASSIST_LLM_DEBUG = "1";
type Call = { role: string; ms?: number; usage?: any; answer?: string };
const calls: Call[] = [];
const print = console.log.bind(console);
const trace = (text: string) => { if (process.env.EVAL_TRACE) process.stderr.write(`${new Date().toISOString().slice(14, 23)} ${text}\n`); };
console.log = () => {};
console.info = (line: unknown) => {
  const m = /^\[assist-llm:([\w-]+)\] (.*)$/s.exec(String(line));
  if (!m) return;
  const data = JSON.parse(m[2]!);
  trace(`${m[1]} ${data.stage}`);
  if (data.stage === "request") calls.push({ role: m[1]! });
  if (data.stage === "response") Object.assign(calls.at(-1)!, { ms: data.elapsedMs, usage: data.usage, answer: data.rawContent });
};

trace("start");
const expected = await expectedData(task.ops);
trace("expected ready");
const app = await startApp(task);
trace("app ready");
const { assist, assistV2: v2 } = loadConfig();
const options = { llmTimeoutMs: assist.llmTimeoutMs, chunkSize: v2.chunkSize, lang: "es" as const };
const strategist = createStrategist(options);
const goal = `Ingresar con usuario "admin" y contraseña "admin". Después, ${task.goal}`;
const events: unknown[] = [];
const start = Date.now();
let run: any;
let error: string | undefined;
try {
  const snapshot = await captureRecon(app.base, { headless: true, observerMaxNodes: v2.observerMaxNodes });
  trace("first look ready");
  const plan = await strategist({ goal, baseUrl: app.base, snapshot, history: [], maxSteps: v2.chunkSize });
  // Same validation as POST /v1/run: it also fills defaults such as the 30 s step timeout.
  const parsed = safeParseRunInput({ baseUrl: app.base, steps: [{ action: "goto", url: "/" }, ...plan.steps.map((s) => s.step)], headless: true });
  if (!parsed.success) throw new Error(`Invalid plan: ${parsed.error.message}`);
  run = await runAssistedFlow({
    ...parsed.data,
    assist: {
      v2: true, goal, victory: { textIncludes: [successText(task)], mustAll: false },
      maxHealingAttemptsPerStep: v2.healingAttempts, observerMaxNodes: v2.observerMaxNodes,
      maxHorizons: 12, stepsPerHorizon: 3, maxLoopMs: 300_000, modalLoaderMaxWaitMs: v2.modalLoaderMaxWaitMs, memoryMode: "adaptive",
    },
  } as never, {
    strategist, healer: createHealer(options), judge: createJudge(options),
    log: (type: string, details?: unknown) => { trace(type + (type.includes("step_") ? " " + JSON.stringify(details).slice(0, 400) : "")); events.push({ at: Date.now() - start, type, details }); },
  });
} catch (e) {
  error = e instanceof Error ? e.message : String(e);
}
const seconds = Math.round((Date.now() - start) / 100) / 10;
const data = readData();
const dataOk = sameData(data, expected);
const outage = run?.stopReason === "ai-provider-failed" || (!run && !calls.some((c) => c.ms !== undefined));
print("RESULT " + JSON.stringify({
  id: task.id, model: process.env.ASSIST_LLM_MODEL, successText: successText(task), achievable: achievable(task), dataOk, done: dataOk && achievable(task),
  approved: run?.ok === true, verdict: run?.verdict ?? "crashed", reason: run?.verdictReason ?? error, stop: run?.stopReason,
  outage, configTouched: app.configTouched(), seconds, steps: run?.steps?.length ?? 0,
  cost: calls.reduce((n, c) => n + (c.usage?.cost ?? 0), 0),
  tokens: calls.reduce((n, c) => n + (c.usage?.total_tokens ?? 0), 0),
  failedCalls: calls.filter((c) => c.ms === undefined).length,
  calls, runSteps: run?.steps, events, data, expected,
}));
process.exit(0);
