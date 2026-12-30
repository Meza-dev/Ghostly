import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
const at = (p) => fileURLToPath(new URL(p, import.meta.url));
const ids = JSON.parse(execFileSync(at("../../apps/api/node_modules/.bin/tsx"), ["-e", `import("${at("./tasks.ts")}").then((m) => console.log(JSON.stringify(m.tasks.map((t) => t.id))))`], { encoding: "utf8" }));

export default {
  description: "Ghostly: full tasks against the playground",
  prompts: ["{{task}}"],
  providers: ["file://provider.mjs"],
  tests: ids.map((task) => ({
    description: task,
    vars: { task },
    assert: [
      // The verdict is right when Ghostly approves exactly the runs that really met the goal.
      { type: "javascript", metric: "verdict-right", value: "output.approved === output.done" },
      ...(/^(bug|false)-/.test(task) ? [] : [{ type: "javascript", metric: "task-done", value: "output.done" }]),
    ],
  })),
};
