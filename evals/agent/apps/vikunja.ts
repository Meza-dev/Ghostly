// Second reserved app (Vikunja: a to-do list, one page made with Vue). EVAL_VIKUNJA is the folder made by vikunja-seed.sh.
import { type Damage, startServerApp } from "./server-app.js";

export type VikunjaBug = "doneReverts" | "addedTwice" | "commentLost" | "deletesNeighbour" | "titleReverts" | "priorityReverts";

const damage: Record<VikunjaBug, Damage> = {
  doneReverts: { when: /\/tasks\/3$/, then: (api) => api("MERGE", "/tasks/3", { done: false }) },
  addedTwice: { when: /\/projects\/2\/tasks(\/bulk)?$/, then: (api) => api("PUT", "/projects/2/tasks", { title: "Clean the gutters" }) },
  commentLost: { when: /\/tasks\/1\/comments$/, then: async (api) => { for (const c of await api("GET", "/tasks/1/comments")) await api("DELETE", `/tasks/1/comments/${c.id}`); } },
  deletesNeighbour: { method: "DELETE", when: /\/tasks\/4$/, then: (api) => api("DELETE", "/tasks/3") },
  titleReverts: { when: /\/tasks\/1$/, then: (api) => api("MERGE", "/tasks/1", { title: "Paint the fence" }) },
  priorityReverts: { when: /\/tasks\/3$/, then: (api) => api("MERGE", "/tasks/3", { priority: 0 }) },
};
const bare = (html: string | undefined) => (html ?? "").replace(/<[^>]+>/g, "").trim();

export async function startVikunja(bug?: VikunjaBug) {
  const app = await startServerApp({
    home: process.env.EVAL_VIKUNJA!, program: "vikunja", args: ["web"], api: "/api/v1", ...(bug ? { damage: damage[bug] } : {}),
    env: (dir, port, base) => ({
      VIKUNJA_SERVICE_INTERFACE: `127.0.0.1:${port}`, VIKUNJA_SERVICE_PUBLICURL: `${base}/`, VIKUNJA_SERVICE_SECRET: "local-exam-only", VIKUNJA_DATABASE_PATH: `${dir}/v.db`,
      VIKUNJA_FILES_BASEPATH: `${dir}/files`, VIKUNJA_SERVICE_ROOTPATH: dir, VIKUNJA_SERVICE_ENABLEREGISTRATION: "false", VIKUNJA_RATELIMIT_ENABLED: "false",
    }),
    signIn: async (api) => {
      const res = await fetch(`${api}/login`, { method: "POST", signal: AbortSignal.timeout(5_000), headers: { "content-type": "application/json" }, body: JSON.stringify({ username: "demo", password: "demo-pass-1" }) });
      return `Bearer ${((await res.json()) as { token: string }).token}`;
    },
  });
  return {
    ...app,
    /** Everything the tasks can touch, without ids or dates. */
    readData: async () => {
      const projects: any[] = (await app.api("GET", "/projects")).filter((p: any) => p.id > 0);
      const tasks: any[] = (await app.api("GET", "/tasks?per_page=50")) ?? [];
      const rows = [];
      for (const t of tasks) rows.push({
        project: projects.find((p) => p.id === t.project_id)?.title, title: t.title, description: bare(t.description), done: t.done, priority: t.priority,
        labels: (t.labels ?? []).map((l: any) => l.title).sort(), comments: ((await app.api("GET", `/tasks/${t.id}/comments`)) ?? []).map((c: any) => bare(c.comment)),
      });
      return {
        projects: projects.map((p) => [p.title, bare(p.description), p.is_archived]).sort(),
        labels: ((await app.api("GET", "/labels")) ?? []).map((l: any) => l.title).sort(),
        tasks: rows.map((r) => JSON.stringify(r)).sort(),
      };
    },
  };
}
