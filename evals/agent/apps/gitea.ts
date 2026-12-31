// The reserved app: a real product (Gitea) nobody adjusted the core for. EVAL_GITEA is the folder made by gitea-seed.sh.
import { spawn } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import { type AddressInfo, createServer as tcp } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export type Call = [method: string, path: string, body?: unknown];
export type GiteaBug = "issueReopens" | "labelLost" | "commentLost" | "titleReverts" | "deletesTwoLabels" | "privateLost";
type Api = (...call: Call) => Promise<any>;

const R = "/repos/demo/webshop";
/** Each bug damages the data right after a save that the app answered as fine. */
const damage: Record<GiteaBug, { when: RegExp; then: (api: Api) => Promise<unknown> }> = {
  issueReopens: { when: /\/issues\/\d+\/comments$|\/issues\/status/, then: (api) => api("PATCH", `${R}/issues/2`, { state: "open" }) },
  labelLost: { when: /\/issues\/new$/, then: async (api) => { const [last] = await api("GET", `${R}/issues?state=all&limit=1`); if (last.number > 4) await api("PUT", `${R}/issues/${last.number}/labels`, { labels: [] }); } },
  commentLost: { when: /\/issues\/\d+\/comments$/, then: async (api) => { for (const c of await api("GET", `${R}/issues/comments`)) await api("DELETE", `${R}/issues/comments/${c.id}`); } },
  titleReverts: { when: /\/issues\/\d+\/title$/, then: (api) => api("PATCH", `${R}/issues/4`, { title: "Update install guide" }) },
  deletesTwoLabels: { when: /\/labels\/delete/, then: (api) => api("DELETE", `${R}/labels/2`) },
  privateLost: { when: /\/repo\/create$/, then: (api) => api("PATCH", "/repos/demo/mobile-app", { private: false }) },
};

/** Below the range the system gives to outgoing connections, so nobody takes it before the app starts. */
const freePort = (): Promise<number> => new Promise((done) => {
  const port = 20_000 + Math.floor(Math.random() * 10_000);
  const s = tcp().on("error", () => done(freePort())).listen(port, "127.0.0.1", () => s.close(() => done(port)));
});

export async function startGitea(bug?: GiteaBug) {
  const home = process.env.EVAL_GITEA!;
  const dir = mkdtempSync(join(tmpdir(), "ghostly-eval-gitea-"));
  cpSync(join(home, "seed"), dir, { recursive: true });
  const inner = await freePort();

  const api: Api = async (method, path, body) => {
    const res = await fetch(`http://127.0.0.1:${inner}/api/v1${path}`, {
      method, signal: AbortSignal.timeout(10_000), headers: { authorization: `Basic ${btoa("demo:demo-pass-1")}`, "content-type": "application/json" }, ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : undefined;
  };

  // The browser talks to this proxy, so a bug can act before the answer arrives.
  const hurt = bug && damage[bug];
  const proxy = http.createServer((req, res) => {
    const up = http.request({ host: "127.0.0.1", port: inner, method: req.method, path: req.url, headers: req.headers }, async (answer) => {
      if (hurt && req.method !== "GET" && hurt.when.test(req.url!.split("?")[0]!) && answer.statusCode! < 400) await hurt.then(api).catch(() => {});
      res.writeHead(answer.statusCode!, answer.headers);
      answer.pipe(res);
    });
    up.on("error", () => res.destroy());
    req.pipe(up);
  });
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const base = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}`;

  const ini = join(dir, "custom/conf/app.ini");
  writeFileSync(ini, readFileSync(ini, "utf8").replace("HTTP_PORT = 3900", `HTTP_PORT = ${inner}`).replace(/ROOT_URL = .*/, `ROOT_URL = ${base}/`).replace(/WORK_PATH = .*/, `WORK_PATH = ${dir}`));
  const child = spawn(join(home, "gitea"), ["web"], { cwd: dir, stdio: "ignore", env: { ...process.env, HOME: dir, GITEA_WORK_DIR: dir, GITEA_I_AM_BEING_UNSAFE_RUNNING_AS_ROOT: "true", I_AM_BEING_UNSAFE_RUNNING_AS_ROOT: "true" } });
  process.on("exit", () => child.kill("SIGKILL"));
  for (let i = 0; ; i++) {
    if (await api("GET", "/user").then(() => true, () => false)) break;
    if (i > 150) throw new Error("Gitea did not start");
    await new Promise((r) => setTimeout(r, 200));
  }

  /** Everything the tasks can touch, without ids, colours or dates. */
  const read = async () => {
    const repos = [];
    for (const r of await api("GET", "/user/repos?limit=50")) {
      const at = `/repos/${r.full_name}`;
      const comments = r.has_issues ? await api("GET", `${at}/issues/comments?limit=50`) : [];
      const issues = r.has_issues ? await api("GET", `${at}/issues?state=all&limit=50`) : [];
      repos.push({
        name: r.name, description: r.description, private: r.private, archived: r.archived,
        labels: (await api("GET", `${at}/labels`)).map((l: any) => [l.name, l.description]).sort(),
        milestones: (await api("GET", `${at}/milestones?state=all`)).map((m: any) => [m.title, m.description, m.state]).sort(),
        issues: issues.map((i: any) => ({
          title: i.title, body: i.body, state: i.state, labels: i.labels.map((l: any) => l.name).sort(), milestone: i.milestone?.title ?? null, assignees: (i.assignees ?? []).map((a: any) => a.login),
          comments: comments.filter((c: any) => c.issue_url.endsWith(`/${i.number}`)).map((c: any) => c.body),
        })).sort((a: any, b: any) => a.title.localeCompare(b.title)),
      });
    }
    return repos.sort((a, b) => a.name.localeCompare(b.name));
  };
  return {
    base, readData: read,
    solve: async (calls: Call[]) => { for (const c of calls) await api(...c); },
    close: async () => { proxy.closeAllConnections(); proxy.close(); child.kill("SIGKILL"); },
  };
}
