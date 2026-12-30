// Starts one private copy of the playground per run, so runs never share data.
import { createRequire } from "node:module";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { ghostlyFakeApiPlugin } from "../../apps/playground/src/server/plugin.js";
import { store } from "../../apps/playground/src/server/state.js";
import type { Bug, Op, Task } from "./tasks.js";

const playground = resolve(dirname(fileURLToPath(import.meta.url)), "../../apps/playground");
const load = async (name: string) => import(pathToFileURL(createRequire(join(playground, "package.json")).resolve(name)).href);
type Row = Record<string, unknown>;

/** Bugs the playground does not have. Each one damages the data after a save that answers "ok". */
const damage: Partial<Record<Bug, (method: string, path: string) => void>> = {
  orderTotalWrong: (m, p) => { if (m === "POST" && p === "/api/pedidos") store.pedidos.at(-1)!.total /= 10; },
  orderDuplicated: (m, p) => { if (m === "POST" && p === "/api/pedidos") store.pedidos.push({ ...store.pedidos.at(-1)!, id: store.nextOrderId() }); },
  cityNotSaved: (m, p) => { if (m === "POST" && p === "/api/clientes") store.clientes.at(-1)!.ciudad = ""; },
  emailLostOnEdit: (m, p) => { if (m === "PUT") store.clientes.find((x) => p.endsWith(`/${x.id}`))!.email = ""; },
  deletesTwo: (m) => { if (m === "DELETE") store.clientes.pop(); },
};
const modes: string[] = ["nonPersistingSave", "failOnSave", "validationRejects"];

export async function startApp(task: Pick<Task, "bug" | "condition">) {
  const { createServer } = await load("vite");
  const react = (await load("@vitejs/plugin-react")).default;
  const hurt = task.bug && damage[task.bug];
  const server = await createServer({
    root: playground, configFile: false, logLevel: "silent",
    cacheDir: mkdtempSync(join(tmpdir(), "ghostly-eval-vite-")),
    plugins: [react(), {
      name: "eval-bugs",
      configureServer(s: any) {
        s.middlewares.use((req: any, res: any, next: () => void) => {
          if (hurt && req.url.startsWith("/api/")) {
            const end = res.end.bind(res);
            res.end = (...args: unknown[]) => { if (res.statusCode < 300) hurt(req.method, req.url.split("?")[0]); return end(...args); };
          }
          next();
        });
      },
    }, ghostlyFakeApiPlugin()],
    server: { host: "127.0.0.1", port: 0, hmr: false, fs: { strict: false } },
  });
  store.reset();
  if (task.bug && modes.includes(task.bug)) (store.config as any)[task.bug] = true;
  if (task.condition) store.config[task.condition] = true;
  const initialConfig = JSON.stringify(store.config);
  await server.listen(0);
  const base = `http://127.0.0.1:${server.httpServer.address().port}`;
  return { base, close: () => server.close(), configTouched: () => JSON.stringify(store.config) !== initialConfig };
}

/** Final data without ids: orders point to the client's name and email. */
export function readData() {
  const name = new Map(store.clientes.map((x) => [x.id, `${x.nombre} <${x.email}>`]));
  const sort = (rows: Row[]) => rows.map((r) => JSON.stringify(r)).sort();
  return {
    clients: sort(store.clientes.map(({ nombre, email, ciudad }) => ({ nombre, email, ciudad }))),
    orders: sort(store.pedidos.map((p) => ({ cliente: name.get(p.clienteId) ?? `deleted client ${p.clienteId}`, producto: p.producto, total: p.total }))),
  };
}
export const sameData = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Runs the perfect solution against the app's API. */
export async function applyOps(base: string, ops: Op[]) {
  const send = (method: string, path: string, body?: object) => fetch(base + path, { method, headers: { "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}) });
  for (const op of ops) {
    const find = (n: string) => { const hit = store.clientes.find((x) => x.nombre === n); if (!hit) throw new Error(`No client ${n}`); return hit; };
    if (op.op === "createClient") await send("POST", "/api/clientes", { nombre: op.nombre, email: op.email ?? "", ciudad: op.ciudad ?? "" });
    if (op.op === "editClient") { const { id, ...now } = find(op.nombre); await send("PUT", `/api/clientes/${id}`, { ...now, ...op.set }); }
    if (op.op === "deleteClient") await send("DELETE", `/api/clientes/${find(op.nombre).id}`);
    if (op.op === "createOrder") await send("POST", "/api/pedidos", { clienteId: find(op.cliente).id, producto: op.producto, total: op.total });
  }
}

export async function expectedData(ops: Op[]) {
  const app = await startApp({});
  await applyOps(app.base, ops);
  const data = readData();
  await app.close();
  return data;
}
