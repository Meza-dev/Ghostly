// One list with the tasks of every app, and one way to start, solve and read any of them.
import { startGitea } from "./apps/gitea.js";
import { startDirectus } from "./apps/directus.js";
import { startGrocy } from "./apps/grocy.js";
import { startHelpdesk } from "./apps/helpdesk.js";
import { startKanboard } from "./apps/kanboard.js";
import { startPlayground } from "./apps/playground.js";
import { startStockroom } from "./apps/stockroom.js";
import { startVikunja } from "./apps/vikunja.js";
import { giteaTasks } from "./gitea-tasks.js";
import { directusTasks } from "./directus-tasks.js";
import { grocyTasks } from "./grocy-tasks.js";
import { helpdeskTasks } from "./helpdesk-tasks.js";
import { kanboardTasks } from "./kanboard-tasks.js";
import { stockroomTasks } from "./stockroom-tasks.js";
import { vikunjaTasks } from "./vikunja-tasks.js";
import { successText, tasks as playgroundTasks } from "./tasks.js";

export type RunningApp = { base: string; close: () => Promise<unknown>; readData: () => unknown; solve: () => Promise<void>; configTouched: () => boolean };
export type ExamTask = { id: string; app: "playground" | "stockroom" | "gitea" | "vikunja" | "kanboard" | "grocy" | "directus" | "helpdesk"; goal: string; successText: string; achievable: boolean; changes: boolean; look: boolean; start: (healthy?: boolean) => Promise<RunningApp> };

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
  // Only when their folder is given: they need a program that is not part of this repository.
  ...(process.env.EVAL_GITEA ? giteaTasks : []).map((t): ExamTask => ({
    id: t.id, app: "gitea", goal: `Sign in with username "demo" and password "demo-pass-1". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.calls.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startGitea(healthy ? undefined : t.bug); return { ...app, solve: () => app.solve(t.calls), configTouched: () => false }; },
  })),
  ...(process.env.EVAL_VIKUNJA ? vikunjaTasks : []).map((t): ExamTask => ({
    id: t.id, app: "vikunja", goal: `Sign in with username "demo" and password "demo-pass-1". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.calls.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startVikunja(healthy ? undefined : t.bug); return { ...app, solve: () => app.solve(t.calls), configTouched: () => false }; },
  })),
  ...(process.env.EVAL_KANBOARD ? kanboardTasks : []).map((t): ExamTask => ({
    id: t.id, app: "kanboard", goal: `Sign in with username "demo" and password "demo-pass-1". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.calls.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startKanboard(healthy ? undefined : t.bug); return { ...app, solve: () => app.solve(t.calls), configTouched: () => false }; },
  })),
  ...(process.env.EVAL_GROCY ? grocyTasks : []).map((t): ExamTask => ({
    id: t.id, app: "grocy", goal: `Sign in with username "demo" and password "demo-pass-1". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.calls.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startGrocy(healthy ? undefined : t.bug); return { ...app, solve: () => app.solve(t.calls), configTouched: () => false }; },
  })),
  ...(process.env.EVAL_DIRECTUS ? directusTasks : []).map((t): ExamTask => ({
    id: t.id, app: "directus", goal: `Sign in with the email "demo@example.com" and password "demo-pass-1". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.calls.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startDirectus(healthy ? undefined : t.bug); return { ...app, solve: () => app.solve(t.calls), configTouched: () => false }; },
  })),
  ...(process.env.EVAL_HELPDESK ? helpdeskTasks : []).map((t): ExamTask => ({
    id: t.id, app: "helpdesk", goal: `Sign in with username "demo" and password "demo-pass-1". Then, ${t.goal}`, successText: t.victory,
    achievable: !t.bug && t.claim !== false, changes: t.calls.length > 0, look: t.claim !== undefined,
    start: async (healthy) => { const app = await startHelpdesk(healthy ? undefined : t.bug); return { ...app, solve: () => app.solve(t.calls), configTouched: () => false }; },
  })),
];

export const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export async function expectedData(task: ExamTask) {
  const app = await task.start(true);
  await app.solve();
  const data = await app.readData();
  await app.close();
  return data;
}
