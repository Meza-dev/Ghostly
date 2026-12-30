// Checks the exam itself, without AI: healthy tasks can be solved and are not solved from the start; broken ones cannot be solved.
import { applyOps, expectedData, readData, sameData, startApp } from "./app.js";
import { achievable, tasks } from "./tasks.js";

let bad = 0;
const fail = (id: string, why: string) => { bad++; console.log(`FAIL ${id}: ${why}`); };
if (new Set(tasks.map((t) => t.id)).size !== tasks.length) fail("*", "repeated id");
for (const task of tasks) {
  const expected = await expectedData(task.ops);
  const app = await startApp(task);
  if (task.ops.length && sameData(readData(), expected)) fail(task.id, "already solved before starting");
  await applyOps(app.base, task.ops).catch((e) => { if (achievable(task)) throw e; });
  if (task.claim === undefined && sameData(readData(), expected) !== achievable(task)) fail(task.id, "a perfect user gives the wrong result");
  await app.close();
}
console.log(`${tasks.length} tasks (${tasks.filter(achievable).length} achievable), ${bad} problems`);
process.exit(bad ? 1 : 0);
