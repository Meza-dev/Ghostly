import { spawn } from "node:child_process";
import { appendFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));

/** Promptfoo provider: runs one full Ghostly task in its own process. */
export default class GhostlyProvider {
  id() { return "ghostly"; }
  callApi(taskId) {
    return new Promise((done) => {
      const child = spawn(at("../../apps/api/node_modules/.bin/tsx"), [at("./run-task.ts"), taskId.trim()], { cwd: at("../../apps/playground") });
      const timer = setTimeout(() => child.kill("SIGKILL"), 600_000);
      let out = "", err = "";
      child.stdout.on("data", (x) => (out += x));
      child.stderr.on("data", (x) => (err += x));
      child.on("close", (code) => {
        clearTimeout(timer);
        const line = out.split("\n").find((l) => l.startsWith("RESULT "));
        if (!line) return done({ error: `run-task exit ${code}: ${err.slice(-800)}` });
        const r = JSON.parse(line.slice(7));
        // Written as each run ends, so a long evaluation is never lost.
        mkdirSync(at("./results"), { recursive: true });
        appendFileSync(process.env.EVAL_RUNS ?? at("./results/runs.jsonl"), line.slice(7) + "\n");
        if (r.outage) return done({ error: `AI provider outage: ${r.reason}`, metadata: r });
        const { calls, runSteps, events, data, expected, ...summary } = r;
        done({ output: summary, cost: r.cost, tokenUsage: { total: r.tokens }, metadata: r });
      });
    });
  }
}
