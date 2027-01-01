// Sixth reserved app (django-helpdesk: support tickets, pages from the server). EVAL_HELPDESK has "venv" with "django-helpdesk[teams]" and "seed", made by "helpdesk_site.py seed".
import { fileURLToPath } from "node:url";
import { type Call, type Damage, startServerApp } from "./server-app.js";

export type HelpdeskBug = "addedTwice" | "titleReverts" | "editClearsDescription" | "deletesNeighbour" | "priorityReverts" | "commentLost" | "closeReopens" | "ownerMovesQueue" | "ticketLost";

export const add = (model: string, values: Record<string, unknown>): Call => ["POST", "/change", { model, op: "add", values }];
export const set = (model: string, id: number, values: Record<string, unknown>): Call => ["POST", "/change", { model, op: "set", id, values }];
export const del = (model: string, values: Record<string, unknown>): Call => ["POST", "/change", { model, op: "delete", values }];

const damage: Record<HelpdeskBug, Damage> = {
  addedTwice: { method: "POST", when: /\/tickets\/submit\/$/, then: (api) => api(...add("ticket", { title: "Screen flickers", queue_id: 1, description: "Only in the morning.", priority: 3, submitter_email: "demo@example.com" })) },
  titleReverts: { method: "POST", when: /\/tickets\/1\/(edit|update)\/$/, then: (api) => api(...set("ticket", 1, { title: "Printer does not print" })) },
  editClearsDescription: { method: "POST", when: /\/tickets\/3\/(edit|update)\/$/, then: (api) => api(...set("ticket", 3, { description: "" })) },
  deletesNeighbour: { method: "POST", when: /\/tickets\/(5\/delete|update)\/$/, then: (api) => api(...del("ticket", { id: 4 })) },
  priorityReverts: { method: "POST", when: /\/tickets\/(4\/(edit|update)|update)\/$/, then: (api) => api(...set("ticket", 4, { priority: 4 })) },
  commentLost: { method: "POST", when: /\/tickets\/2\/update\/$/, then: (api) => api(...del("followup", { ticket_id: 2 })) },
  closeReopens: { method: "POST", when: /\/tickets\/(3\/(edit|update)|update)\/$/, then: (api) => api(...set("ticket", 3, { status: 1 })) },
  ownerMovesQueue: { method: "POST", when: /\/tickets\/(1\/(edit|update)|update)\/$/, then: (api) => api(...set("ticket", 1, { queue_id: 2 })) },
  ticketLost: { method: "POST", when: /\/tickets\/submit\/$/, then: (api) => api(...del("ticket", { title: "Screen flickers" })) },
};

export async function startHelpdesk(bug?: HelpdeskBug) {
  const app = await startServerApp({
    home: process.env.EVAL_HELPDESK!, program: "venv/bin/python", args: [fileURLToPath(new URL("./helpdesk_site.py", import.meta.url)), "run"], api: "/exam", ...(bug ? { damage: damage[bug] } : {}),
    env: (_dir, port) => ({ PORT: String(port) }),
    signIn: async (api) => {
      if (!(await fetch(`${api}/data`, { signal: AbortSignal.timeout(5_000) })).ok) throw new Error("not ready");
      return "none";
    },
  });
  return {
    ...app,
    /** Everything the tasks can touch, without ids or times. */
    readData: async () => Object.fromEntries(Object.entries(await app.api("GET", "/data") as Record<string, unknown[]>).map(([name, rows]) => [name, rows.map((r) => JSON.stringify(r).replace(/\\r\\n/g, "\\n")).sort()])),
  };
}
