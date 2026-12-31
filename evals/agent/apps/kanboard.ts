// Third reserved app (Kanboard: a task board with pages made on the server, in PHP). EVAL_KANBOARD is the folder made by kanboard-seed.sh.
import { type Api, type Call, type Damage, startServerApp } from "./server-app.js";

export type KanboardBug = "addedTwice" | "titleReverts" | "commentLost" | "deletesNeighbour" | "priorityReverts" | "closeReopens" | "editClearsDescription";

/** The API has one address and always answers 200: `false` means that it did nothing. */
export const rpc = (method: string, params: Record<string, unknown> = {}): Call => ["POST", "", { jsonrpc: "2.0", id: 1, method, params }];
const ask = async (api: Api, method: string, params?: Record<string, unknown>) => {
  const { result, error } = await api(...rpc(method, params));
  if (error || result === false) throw new Error(`${method}: ${JSON.stringify(error ?? result)}`);
  return result;
};

const to = (controller: string, action: string) => new RegExp(`controller=${controller}Controller&(amp;)?(.*&)?action=${action}\\b`);
const damage: Record<KanboardBug, Damage> = {
  addedTwice: { query: true, when: to("TaskCreation", "save"), then: (api) => ask(api, "createTask", { title: "Check the footer links", project_id: 1 }) },
  titleReverts: { query: true, when: to("TaskModification", "update"), then: (api) => ask(api, "updateTask", { id: 1, title: "Write the homepage" }) },
  commentLost: { query: true, when: to("Comment", "save"), then: async (api) => { for (const c of await ask(api, "getAllComments", { task_id: 1 })) await ask(api, "removeComment", { comment_id: c.id }); } },
  // This app closes and deletes with a link.
  deletesNeighbour: { query: true, method: "GET", when: to("TaskSuppression", "remove"), then: (api) => ask(api, "removeTask", { task_id: 3 }) },
  priorityReverts: { query: true, when: to("TaskModification", "update"), then: (api) => ask(api, "updateTask", { id: 1, priority: 0 }) },
  closeReopens: { query: true, method: "GET", when: /controller=TaskStatusController&.*action=close&.*confirmation=yes/, then: (api) => ask(api, "openTask", { task_id: 4 }) },
  editClearsDescription: { query: true, when: to("TaskModification", "update"), then: (api) => ask(api, "updateTask", { id: 2, description: "" }) },
};
const tidy = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();

export async function startKanboard(bug?: KanboardBug) {
  const app = await startServerApp({
    home: process.env.EVAL_KANBOARD!, program: "kanboard", args: [], api: "/jsonrpc.php", ...(bug ? { damage: damage[bug] } : {}),
    env: (dir, port) => ({ DATA_DIR: dir, PORT: String(port) }),
    signIn: async (api) => {
      const auth = `Basic ${Buffer.from("jsonrpc:local-exam-only").toString("base64")}`;
      const res = await fetch(api, { method: "POST", signal: AbortSignal.timeout(5_000), headers: { authorization: auth, "content-type": "application/json" }, body: JSON.stringify(rpc("getVersion")[2]) });
      if (!res.ok) throw new Error("not ready");
      return auth;
    },
  });
  const get = (method: string, params?: Record<string, unknown>) => ask(app.api, method, params);
  return {
    ...app,
    solve: async (calls: Call[]) => { for (const [, , body] of calls) { const b = body as { method: string; params: Record<string, unknown> }; await get(b.method, b.params); } },
    /** Everything the tasks can touch, without ids or times. */
    readData: async () => {
      const out = [];
      for (const p of await get("getAllProjects")) {
        const project_id = Number(p.id);
        const columns: any[] = await get("getColumns", { project_id });
        const categories: any[] = await get("getAllCategories", { project_id });
        const tasks = [];
        for (const t of [...await get("getAllTasks", { project_id, status_id: 1 }), ...await get("getAllTasks", { project_id, status_id: 0 })]) {
          const task_id = Number(t.id);
          tasks.push(JSON.stringify({
            title: t.title, description: tidy(t.description), open: Number(t.is_active) === 1, column: columns.find((c) => c.id === t.column_id)?.title, priority: Number(t.priority), score: Number(t.score ?? 0), color: t.color_id,
            due: Number(t.date_due) ? new Date(Number(t.date_due) * 1000).toISOString().slice(0, 10) : "", category: categories.find((c) => c.id === t.category_id)?.name ?? "", tags: Object.values(await get("getTaskTags", { task_id })).sort(),
            comments: (await get("getAllComments", { task_id })).map((c: any) => tidy(c.comment)).sort(), subtasks: (await get("getAllSubtasks", { task_id })).map((s: any) => [s.title, Number(s.status)]).sort(),
          }));
        }
        out.push(JSON.stringify({ name: p.name, active: Number(p.is_active) === 1, columns: columns.map((c) => c.title), categories: categories.map((c) => c.name).sort(), tasks: tasks.sort() }));
      }
      return out.sort();
    },
  };
}
