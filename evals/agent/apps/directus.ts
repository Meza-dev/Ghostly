// Fifth reserved app (Directus: a data manager that draws its screens from the tables it finds; everything happens in the browser). EVAL_DIRECTUS is the folder made by directus-seed.mjs.
import { type Damage, startServerApp } from "./server-app.js";

export type DirectusBug = "addedTwice" | "titleReverts" | "editClearsSummary" | "deletesNeighbour" | "pagesRevert" | "authorLost" | "dateMovesCity" | "authorUnlinked" | "renamesOther";

const damage: Record<DirectusBug, Damage> = {
  addedTwice: { method: "POST", when: /\/items\/authors$/, then: (api) => api("POST", "/items/authors", { name: "Diego Luna", country: "Mexico" }) },
  titleReverts: { method: "PATCH", when: /\/items\/books/, then: (api) => api("PATCH", "/items/books/1", { title: "The Glass River" }) },
  editClearsSummary: { method: "PATCH", when: /\/items\/books/, then: (api) => api("PATCH", "/items/books/2", { summary: null }) },
  deletesNeighbour: { method: "DELETE", when: /\/items\/events/, then: (api) => api("DELETE", "/items/events/1") },
  pagesRevert: { method: "PATCH", when: /\/items\/books/, then: (api) => api("PATCH", "/items/books/3", { pages: 210 }) },
  authorLost: { method: "POST", when: /\/items\/authors$/, then: async (api) => { for (const a of (await api("GET", "/items/authors")).data) if (a.id > 3) await api("DELETE", `/items/authors/${a.id}`); } },
  dateMovesCity: { method: "PATCH", when: /\/items\/events/, then: (api) => api("PATCH", "/items/events/2", { city: "Salta" }) },
  authorUnlinked: { method: "PATCH", when: /\/items\/books/, then: (api) => api("PATCH", "/items/books/1", { author: null }) },
  renamesOther: { method: "PATCH", when: /\/items\/authors/, then: (api) => api("PATCH", "/items/authors/3", { name: "Bruno Kats" }) },
};

export async function startDirectus(bug?: DirectusBug) {
  const app = await startServerApp({
    home: process.env.EVAL_DIRECTUS!, program: "node_modules/.bin/directus", args: ["start"], api: "", ...(bug ? { damage: damage[bug] } : {}),
    env: (_dir, port) => ({ DB_CLIENT: "sqlite3", DB_FILENAME: "./data.db", SECRET: "local-exam-only-secret-0123456789abcdef", TELEMETRY: "false", HOST: "127.0.0.1", PORT: String(port), LOG_LEVEL: "warn" }),
    signIn: async (origin) => {
      const res = await fetch(`${origin}/users/me`, { signal: AbortSignal.timeout(5_000), headers: { authorization: "Bearer local-exam-only" } });
      if (!res.ok) throw new Error("not ready");
      return "Bearer local-exam-only";
    },
  });
  return {
    ...app,
    /** Everything the tasks can touch, without ids or times. */
    readData: async () => {
      const all = async (name: string): Promise<any[]> => (await app.api("GET", `/items/${name}?limit=-1`)).data;
      const [authors, books, events] = [await all("authors"), await all("books"), await all("events")];
      const lines = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
      return {
        authors: lines(authors.map((a) => [a.name, a.country ?? ""])),
        books: lines(books.map((b) => [b.title, b.summary ?? "", b.pages, b.in_print, b.genre, authors.find((a) => a.id === b.author)?.name ?? ""])),
        events: lines(events.map((e) => [e.name, e.day, e.city ?? "", e.notes ?? ""])),
      };
    },
  };
}
