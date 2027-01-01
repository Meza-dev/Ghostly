// Fourth reserved app (Grocy: what there is at home, shopping and chores; pages from the server that save from the browser). EVAL_GROCY is the folder made by grocy-seed.sh.
import { type Damage, startServerApp } from "./server-app.js";

export type GrocyBug = "addedTwice" | "nameReverts" | "editClearsDescription" | "deletesNeighbour" | "consumesDouble" | "minimumReverts" | "locationLost";

const damage: Record<GrocyBug, Damage> = {
  addedTwice: { when: /\/objects\/tasks$/, then: (api) => api("POST", "/objects/tasks", { name: "Buy a lamp" }) },
  nameReverts: { when: /\/objects\/tasks\/1$/, then: (api) => api("PUT", "/objects/tasks/1", { name: "Call the dentist" }) },
  editClearsDescription: { when: /\/objects\/tasks\/2$/, then: (api) => api("PUT", "/objects/tasks/2", { description: "" }) },
  deletesNeighbour: { method: "DELETE", when: /\/objects\/tasks\/3$/, then: (api) => api("DELETE", "/objects/tasks/1") },
  consumesDouble: { when: /\/stock\/products\/1\/consume$/, then: (api) => api("POST", "/stock/products/1/consume", { amount: 1, transaction_type: "consume" }) },
  minimumReverts: { when: /\/objects\/products\/3$/, then: (api) => api("PUT", "/objects/products/3", { min_stock_amount: 0 }) },
  locationLost: { when: /\/objects\/locations$/, then: async (api) => { for (const l of await api("GET", "/objects/locations")) if (l.name === "Garage") await api("DELETE", `/objects/locations/${l.id}`); } },
};
const tidy = (html: string | null) => (html ?? "").replace(/<[^>]+>|&nbsp;/g, " ").replace(/\s+/g, " ").trim();

export async function startGrocy(bug?: GrocyBug) {
  const app = await startServerApp({
    home: process.env.EVAL_GROCY!, program: "grocy", args: [], api: "/api", keyHeader: "GROCY-API-KEY", ...(bug ? { damage: damage[bug] } : {}),
    env: (dir, port) => ({ GROCY_DATAPATH: dir, PORT: String(port) }),
    signIn: async (api) => {
      const res = await fetch(`${api}/system/info`, { signal: AbortSignal.timeout(5_000), headers: { "GROCY-API-KEY": "local-exam-only" } });
      if (!res.ok) throw new Error("not ready");
      return "local-exam-only";
    },
  });
  return {
    ...app,
    /** Everything the tasks can touch, without ids or times. */
    readData: async () => {
      const all = async (entity: string): Promise<any[]> => app.api("GET", `/objects/${entity}`);
      const [products, locations, groups, categories, stock] = [await all("products"), await all("locations"), await all("product_groups"), await all("task_categories"), await all("stock")];
      const name = (list: any[], id: unknown) => list.find((x) => Number(x.id) === Number(id))?.name ?? "";
      const lines = (rows: unknown[]) => rows.map((r) => JSON.stringify(r)).sort();
      return {
        locations: lines(locations.map((l) => l.name)), groups: lines(groups.map((g) => g.name)), categories: lines(categories.map((c) => c.name)),
        products: lines(products.map((p) => [p.name, tidy(p.description), name(locations, p.location_id), name(groups, p.product_group_id), Number(p.min_stock_amount), Number(p.active),
          stock.filter((s) => Number(s.product_id) === Number(p.id)).reduce((sum, s) => sum + Number(s.amount), 0)])),
        tasks: lines((await all("tasks")).map((t) => [t.name, tidy(t.description), (t.due_date ?? "").slice(0, 10), name(categories, t.category_id), Number(t.done)])),
        batteries: lines((await all("batteries")).map((b) => [b.name, tidy(b.description)])), equipment: lines((await all("equipment")).map((e) => e.name)), chores: lines((await all("chores")).map((c) => c.name)),
        shopping: lines((await all("shopping_list")).map((s) => [name(products, s.product_id), tidy(s.note), Number(s.amount), Number(s.done)])),
      };
    },
  };
}
