// Starts a private copy of an app that is a single program with its data in a folder, behind a proxy that can break it.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync } from "node:fs";
import http from "node:http";
import { type AddressInfo, createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** `MERGE` reads the record, changes only the given data and sends it back whole with POST. */
export type Call = [method: string, path: string, body?: unknown];
export type Api = (...call: Call) => Promise<any>;
/** Damages the data right after a save that the app answered as fine. */
export type Damage = {
  /** Without it, any request that is not a read. */
  method?: string;
  when: RegExp;
  /** Compare the address with its parameters. */
  query?: boolean;
  then: (api: Api) => Promise<unknown>;
};

/** Below the range the system gives to outgoing connections, so nobody takes it before the app starts. */
const freePort = (): Promise<number> => new Promise((done) => {
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const s = tcp().on("error", () => done(freePort())).listen(port, "127.0.0.1", () => s.close(() => done(port)));
});

export async function startServerApp(opts: {
  /** Folder with the program and a "seed" folder with the starting data. */
  home: string;
  program: string;
  args: string[];
  env: (dir: string, port: number, base: string) => Record<string, string>;
  /** Address of the API and how to sign in. Called until it works: that is when the app is ready. */
  api: string;
  signIn: (origin: string) => Promise<string>;
  /** Header that carries the key, when it is not "authorization". */
  keyHeader?: string;
  damage?: Damage;
  prepare?: (dir: string, port: number, base: string) => void;
}) {
  const dir = mkdtempSync(join(tmpdir(), "ghostly-eval-app-"));
  cpSync(join(opts.home, "seed"), dir, { recursive: true });
  const port = await freePort();
  const origin = `http://127.0.0.1:${port}`;
  let auth = "";
  const api: Api = async (method, path, body) => {
    if (method === "MERGE") return api("POST", path, { ...(await api("GET", path)), ...(body as object) });
    const res = await fetch(`${origin}${opts.api}${path}`, {
      method, signal: AbortSignal.timeout(10_000), headers: { [opts.keyHeader ?? "authorization"]: auth, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : undefined;
  };

  // The browser talks to this proxy, so a bug can act before the answer arrives.
  const hurt = opts.damage;
  const proxy = http.createServer((req, res) => {
    const up = http.request({ host: "127.0.0.1", port, method: req.method, path: req.url, headers: req.headers }, async (answer) => {
      const hit = hurt && (hurt.method ? hurt.method === req.method : !["GET", "HEAD", "OPTIONS"].includes(req.method!)) && hurt.when.test(hurt.query ? req.url! : req.url!.split("?")[0]!);
      if (hit && answer.statusCode! < 400) await hurt.then(api).catch(() => {});
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  opts.prepare?.(dir, port, base);
  const child = spawn(join(opts.home, opts.program), opts.args, { cwd: dir, stdio: "ignore", env: { ...process.env, HOME: dir, ...opts.env(dir, port, base) } });
  process.on("exit", () => child.kill("SIGKILL"));
  for (let i = 0; !auth; i++) {
    auth = await opts.signIn(`${origin}${opts.api}`).catch(() => "");
    if (i > 150) throw new Error(`${opts.program} did not start`);
    if (!auth) await new Promise((r) => setTimeout(r, 200));
  }
  return {
    base, api,
    solve: async (calls: Call[]) => { for (const c of calls) await api(...c); },
    close: async () => { proxy.closeAllConnections(); proxy.close(); child.kill("SIGKILL"); },
  };
}
