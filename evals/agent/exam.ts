// One list with the tasks of every app, and one way to start, solve and read any of them.
import { startPlayground } from "./apps/playground.js";
import { startStockroom } from "./apps/stockroom.js";
import { stockroomTasks } from "./stockroom-tasks.js";
import { successText, tasks as playgroundTasks } from "./tasks.js";

export type RunningApp = { base: string; close: () => Promise<unknown>; readData: () => unknown; solve: () => Promise<void>; configTouched: () => boolean };
export type ExamTask = { id: string; app: "playground" | "stockroom"; goal: string; successText: string; achievable: boolean; changes: boolean; look: boolean; start: (healthy?: boolean) => Promise<RunningApp> };

export const exam: ExamTask[] = [
  ...playgroundTasks.map((t): ExamTask => ({
    id: t.id, app: "playground", goal: `Ingresar con usuario "admin" y contraseña "admin". Después, ${t.goal}`, successText: successText(t),
    achievable: !t.bug && t.claim !== false, changes: t.ops.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startPlayground(healthy ? {} : t); return { ...app, solve: () => app.solve(t.ops) }; },
  })),
  ...stockroomTasks.map((t): ExamTask => ({
    id: t.id, app: "stockroom", goal: `Sign in with email "demo@stockroom.test" and password "demo1234". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.posts.length > 0, look: t.claim !== undefined,
    start: async (healthy) => {
      const app = await startStockroom(healthy ? {} : { ...(t.bug ? { bug: t.bug } : {}), slow: t.condition === "slow" });
      return { ...app, solve: () => app.solve(t.posts), configTouched: () => false };
    },
  })),
];

export const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export async function expectedData(task: ExamTask) {
  const app = await task.start(true);
  await app.solve();
  const data = app.readData();
  await app.close();
  return data;
}
