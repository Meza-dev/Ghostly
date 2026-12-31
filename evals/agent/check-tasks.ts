// Checks the exam itself, without AI: healthy tasks can be solved and are not solved from the start; broken ones cannot be solved.
import { exam, expectedData, sameData } from "./exam.js";

let bad = 0;
const fail = (id: string, why: string) => { bad++; console.log(`FAIL ${id}: ${why}`); };
if (new Set(exam.map((t) => t.id)).size !== exam.length) fail("*", "repeated id");
for (const task of exam) {
  const expected = await expectedData(task);
  const app = await task.start();
  if (task.changes && sameData(await app.readData(), expected)) fail(task.id, "already solved before starting");
  await app.solve().catch((e) => { if (task.achievable) throw e; });
  if (!task.look && sameData(await app.readData(), expected) !== task.achievable) fail(task.id, "a perfect user gives the wrong result");
  await app.close();
}
console.log(`${exam.length} tasks (${exam.filter((t) => t.achievable).length} achievable), ${bad} problems`);
process.exit(bad ? 1 : 0);
