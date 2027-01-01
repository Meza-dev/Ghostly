// Runs one task like the web app does (first look, first plan, assisted run) and prints one JSON line.
import { readFileSync } from "node:fs";
import { captureRecon, runAssistedFlow, runCoreFlow, runFlow, safeParseRunInput } from "../../packages/runner/dist/index.js";
import { loadConfig } from "../../apps/api/src/config.js";
import { createAsk, createHealer, createJudge, createStrategist } from "../../apps/api/src/services/assist-orchestrator.js";
import { exam, expectedData, sameData } from "./exam.js";

const task = exam.find((t) => t.id === process.argv[2]);
if (!task) throw new Error(`Unknown task ${process.argv[2]}`);

// Ghostly only reports its model calls through the debug log. A request without a response is a failed call.
process.env.ASSIST_LLM_DEBUG = "1";
type Call = { role: string; ms?: number; usage?: any; answer?: string };
const calls: Call[] = [];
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
const expected = await expectedData(task);
trace("expected ready");
// EVAL_REPLAY=1 measures repeating: first a normal run on a healthy app, then the same goal with what that run saved.
const replaying = process.env.EVAL_REPLAY === "1";
let saved: unknown;
if (replaying) {
  const healthy = await task.start(true);
  const { runCoreFlow, readRecipe } = await import(process.env.EVAL_RUNNER ?? "../../packages/runner/dist/index.js");
  const input = safeParseRunInput({ baseUrl: healthy.base, steps: [{ action: "goto", url: "/" }], headless: true });
  const { assist: a, assistV2: b } = loadConfig();
  const first = await runCoreFlow({ ...input.data, assist: { v2: true, goal: task.goal, maxLoopMs: 300_000 } }, { ask: createAsk({ llmTimeoutMs: a.llmTimeoutMs, chunkSize: b.chunkSize, lang: "es" }), log: () => {} });
  // Same trip as the database: to text and back, with its checks.
  saved = first.recipe && readRecipe(JSON.parse(JSON.stringify(first.recipe)), task.goal);
  await healthy.close();
  calls.length = 0;
}
const app = await task.start();
trace("app ready");
const { assist, assistV2: v2 } = loadConfig();
const options = { llmTimeoutMs: assist.llmTimeoutMs, chunkSize: v2.chunkSize, lang: "es" as const };
const strategist = createStrategist(options);
const { goal } = task;
const events: unknown[] = [];
const start = Date.now();
let run: any;
let error: string | undefined;
// EVAL_PLAN measures a plan already written, as submit_plan sends it: "core" is its default and
// "core-code" the same without AI; "replay" and "assisted" are the two older engines.
// EVAL_PLANS is the file that record-plan.ts filled.
const planMode = process.env.EVAL_PLAN;
const written = planMode ? readFileSync(process.env.EVAL_PLANS!, "utf8").trim().split("\n").map((l) => JSON.parse(l)).find((p) => p.id === task.id)?.steps : undefined;
if (planMode && !written) throw new Error(`No plan for ${task.id}`);
if (planMode) try {
  const parsed = safeParseRunInput({ baseUrl: app.base, steps: written, headless: true, captureScreenshotAfterEachStep: false });
  if (!parsed.success) throw new Error(`Invalid plan: ${parsed.error.message}`);
  if (planMode === "core" || planMode === "core-code") {
    const core = process.env.EVAL_RUNNER ? (await import(process.env.EVAL_RUNNER)).runCoreFlow : runCoreFlow;
    run = await core({ ...parsed.data, assist: { v2: true, goal, isFullPlan: true, victory: { textIncludes: [task.successText] }, maxLoopMs: v2.maxLoopMs } } as never, {
      ...(planMode === "core" ? { ask: createAsk(options) } : {}),
      log: (type: string, details?: unknown) => { events.push({ at: Date.now() - start, type, details }); },
    });
  } else if (planMode === "replay") {
    run = await runFlow(parsed.data, {});
    const failed = run.steps.find((s: any) => !s.ok);
    run.verdict ??= run.ok ? "pass" : "fail";
    run.verdictReason ??= failed ? `step ${failed.index} ${failed.action}: ${failed.error}` : undefined;
  } else run = await runAssistedFlow({
    ...parsed.data,
    assist: {
      v2: true, goal, isFullPlan: true, victory: { textIncludes: [task.successText] },
      maxHealingAttemptsPerStep: v2.healingAttempts, observerMaxNodes: v2.observerMaxNodes, maxHorizons: v2.maxHorizons, stepsPerHorizon: v2.stepsPerHorizon,
      maxLoopMs: v2.maxLoopMs, modalLoaderMaxWaitMs: v2.modalLoaderMaxWaitMs, memoryMode: v2.memoryMode,
    },
  } as never, {
    strategist, healer: createHealer(options), judge: createJudge(options),
    log: (type: string, details?: unknown) => { events.push({ at: Date.now() - start, type, details }); },
  });
} catch (e) {
  error = e instanceof Error ? e.message : String(e);
}
// EVAL_CORE=v3 measures the new core. EVAL_RUNNER can point to a separate build, so both can be measured at the same time.
else if (process.env.EVAL_CORE === "v3") try {
  const { runCoreFlow } = await import(process.env.EVAL_RUNNER ?? "../../packages/runner/dist/index.js");
  const parsed = safeParseRunInput({ baseUrl: app.base, steps: [{ action: "goto", url: "/" }], headless: true });
  run = await runCoreFlow({ ...parsed.data, assist: { v2: true, goal, victory: { textIncludes: [task.successText] }, maxLoopMs: 300_000 } }, {
    ask: createAsk(options),
    log: (type: string, details?: unknown) => { trace(type + " " + JSON.stringify(details).slice(0, 900)); events.push({ at: Date.now() - start, type, details }); },
  }, saved ? { recipe: saved } : {});
} catch (e) {
  error = e instanceof Error ? e.stack : String(e);
} else try {
  const snapshot = await captureRecon(app.base, { headless: true, observerMaxNodes: v2.observerMaxNodes });
  trace("first look ready");
  const plan = await strategist({ goal, baseUrl: app.base, snapshot, history: [], maxSteps: v2.chunkSize });
  // Same validation as POST /v1/run: it also fills defaults such as the 30 s step timeout.
  const parsed = safeParseRunInput({ baseUrl: app.base, steps: [{ action: "goto", url: "/" }, ...plan.steps.map((s) => s.step)], headless: true });
  if (!parsed.success) throw new Error(`Invalid plan: ${parsed.error.message}`);
  run = await runAssistedFlow({
    ...parsed.data,
    assist: {
      v2: true, goal, victory: { textIncludes: [task.successText], mustAll: false },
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
const data = await app.readData();
const dataOk = sameData(data, expected);
const outage = run?.stopReason === "ai-provider-failed" || (!run && !calls.some((c) => c.ms !== undefined));
const line = "RESULT " + JSON.stringify({
  id: task.id, app: task.app, model: process.env.ASSIST_LLM_MODEL, successText: task.successText, achievable: task.achievable, dataOk, done: dataOk && task.achievable,
  approved: run?.ok === true, verdict: run?.verdict ?? "crashed", reason: run?.verdictReason ?? error, stop: run?.stopReason,
  ...(replaying ? { saved: Boolean(saved), replay: run?.replay } : {}), outage, configTouched: app.configTouched(), seconds, steps: run?.steps?.length ?? 0,
  cost: calls.reduce((n, c) => n + (c.usage?.cost ?? 0), 0),
  aiCalls: calls.length,
  tokens: calls.reduce((n, c) => n + (c.usage?.total_tokens ?? 0), 0),
  failedCalls: calls.filter((c) => c.ms === undefined).length,
  calls, runSteps: run?.steps, events, data, expected,
});
// Exiting before the pipe is drained cuts a long line at 64 KB.
process.stdout.write(line + "\n", () => process.exit(0));
