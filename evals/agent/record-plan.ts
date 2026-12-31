// Writes the plan a coding agent would send through the MCP for one task: selectors that are unique on the healthy
// app, and a final check. Prints one JSON line; `ok`, `dataOk` and `checked` say that it works on the healthy app.
import { runCoreFlow } from "../../packages/runner/src/core/run.js";
import { Actor } from "../../packages/runner/src/core/act.js";
import { safeParseRunInput } from "../../packages/runner/dist/index.js";
import { createRequire } from "node:module";
import { loadConfig } from "../../apps/api/src/config.js";
import { createAsk } from "../../apps/api/src/services/assist-orchestrator.js";
import { exam, expectedData, sameData } from "./exam.js";

const { chromium } = createRequire(new URL("../../packages/runner/package.json", import.meta.url))("playwright") as typeof import("playwright");
const task = exam.find((t) => t.id === process.argv[2]);
if (!task) throw new Error(`Unknown task ${process.argv[2]}`);
const print = console.log.bind(console);
console.log = () => {};
console.info = () => {};

type Recorded = { step: Record<string, string>; from: string; sent: boolean };
const recorded: Recorded[] = [];
const q = JSON.stringify;

/** Selectors an agent could read in the source: test id, id, name, then role and name, inside its row if repeated. */
async function selectorFor(actor: any, found: any): Promise<string | undefined> {
  if (!found.element) return undefined;
  const { control: c, element } = found;
  const facts = await element.evaluate((el: Element) => ({
    tag: el.tagName.toLowerCase(), id: el.id, name: el.getAttribute("name") ?? "", type: el.getAttribute("type") ?? "",
    testId: el.getAttribute("data-testid") ?? "", placeholder: el.getAttribute("placeholder") ?? "", label: el.getAttribute("aria-label") ?? "", href: el.getAttribute("href") ?? "",
    text: (el.textContent ?? "").replace(/\s+/g, " ").trim(),
  }));
  const role = ({ button: "button", link: "link", field: "textbox", select: "combobox", check: "checkbox", radio: "radio" } as Record<string, string>)[c.kind];
  const plain = [
    facts.testId && `[data-testid=${q(facts.testId)}]`,
    facts.id && !/\d/.test(facts.id) && `#${CSS_escape(facts.id)}`,
    facts.name && `${facts.tag}[name=${q(facts.name)}]`,
    facts.placeholder && `${facts.tag}[placeholder=${q(facts.placeholder)}]`,
    facts.label && `${facts.tag}[aria-label=${q(facts.label)}]`,
    role && `role=${role}[name=${q(c.name)} s]`,
    role && `role=${role}[name=${q(c.name)}]`,
    facts.text && facts.text.length < 80 && `${facts.tag}:has-text(${q(facts.text)})`,
  ].filter(Boolean) as string[];
  const cells = (c.row ?? "").split(" | ").filter((t: string) => /\p{L}{3}/u.test(t) && t !== c.name && t.length < 80);
  const rows = ["tr", "li", "[role=row]", ".flex-item", ".task", ".item"];
  const inRow = cells.flatMap((t: string) => rows.flatMap((r) => plain.map((s) => `${r}:has-text(${q(t)}) >> ${s}`)));
  const last = [facts.href && `a[href=${q(facts.href)}]`].filter(Boolean) as string[];
  for (const s of [...plain, ...inRow, ...last]) {
    const all = await actor.page.locator(s).elementHandles().catch(() => []);
    if (all.length === 1 && await all[0].evaluate((a: Element, b: Element) => a === b || a.contains(b) || b.contains(a), element)) return s;
  }
  // Several copies, one of them visible: what an agent would solve with `visible=true`.
  for (const s of [...plain, ...inRow]) {
    const v = `${s} >> visible=true`;
    const all = await actor.page.locator(v).elementHandles().catch(() => []);
    if (all.length === 1 && await all[0].evaluate((a: Element, b: Element) => a === b || a.contains(b) || b.contains(a), element)) return v;
  }
  // Real copies: the agent has to say which one.
  for (const s of plain) {
    const all = await actor.page.locator(s).elementHandles().catch(() => []);
    for (const [i, one] of all.entries()) if (await one.evaluate((a: Element, b: Element) => a === b, element)) return `${s} >> nth=${i}`;
  }
  return undefined;
}
const CSS_escape = (s: string) => s.replace(/([^\w-])/g, "\\$1");

const missing: string[] = [];
/** What the app showed after the last save: its message, usually. */
let shown: string[] = [];
const perform = Actor.prototype.perform;
Actor.prototype.perform = async function (this: any, step: any) {
  const start = this.page.url();
  const found = step.target ? await this.locate(step.target).catch(() => undefined) : undefined;
  // The core turned the pages of a list to find the row: an agent opens that page.
  const turned = this.page.url();
  if (turned !== start && found?.element) recorded.push({ step: { action: "goto", url: new URL(turned).pathname + new URL(turned).search }, from: start, sent: false });
  const selector = found?.element ? await selectorFor(this, found).catch(() => undefined) : undefined;
  const result = await perform.call(this, step);
  if (result.status !== "done") return result;
  const sent = result.sent.some((s: any) => s.status !== undefined && s.status < 400);
  if (step.do === "press") recorded.push({ step: { action: "press", key: step.key }, from: result.before.url, sent });
  else if (step.do !== "open") {
    if (!selector) missing.push(step.target.name);
    const action = step.do === "choose" ? "selectOption" : step.do;
    recorded.push({ step: { action, selector: selector ?? `text=${step.target.name}`, ...("value" in step ? { value: step.value } : {}) }, from: result.before.url, sent });
  }
  if (sent) shown = result.appeared.filter((t: string) => /\p{L}{3}/u.test(t) && t.length < 90).slice(0, 3);
  return result;
};

const app = await task.start(true);
const { assist, assistV2: v2 } = loadConfig();
const input = safeParseRunInput({ baseUrl: app.base, steps: [{ action: "goto", url: "/" }], headless: true });
if (!input.success) throw new Error("bad input");
const run = await runCoreFlow({ ...input.data, assist: { v2: true, goal: task.goal, maxLoopMs: 300_000 } } as never, { ask: createAsk({ llmTimeoutMs: assist.llmTimeoutMs, chunkSize: v2.chunkSize, lang: "es" }), log: () => {} });
await app.close();

// What the core opened afterwards, only to look, is not part of the plan.
const end = task.changes ? recorded.findLastIndex((r) => r.sent) + 1 : recorded.length;
const kept: Recorded[] = [];
for (const r of recorded.slice(0, end)) {
  // Back on a page without having sent anything in between: that was a detour, an agent that read the code would not take it.
  const back = kept.findIndex((k, i) => k.from === r.from && !kept.slice(i).some((x) => x.sent) && kept.slice(i).some((x) => x.from !== r.from));
  if (back >= 0) kept.length = back;
  kept.push(r);
}
const steps = [{ action: "goto", url: "/" }, ...kept.map((r) => r.step)];
const wait = (selector: string) => ({ action: "waitForSelector", selector, timeoutMs: 5_000 });
const texts = [...new Set([task.successText, ...shown])];
const checks = [...texts.map((t) => wait(`text=${t}`)), ...texts.map((t) => wait(`text=${t} >> visible=true`)), wait(`:is(tr,li,p,h1,h2):has-text(${q(task.successText)}) >> visible=true`)];
const expected = await expectedData(task);
// Plain Playwright is the referee: a plan that works here and fails in Ghostly is Ghostly's fault.
const replay = async (plan: any[]) => {
  const fresh = await task.start(true);
  const browser = await chromium.launch();
  const page = await browser.newPage();
  page.setDefaultTimeout(5_000);
  page.on("dialog", (d) => void d.accept().catch(() => {}));
  let index = -1;
  let error: string | undefined;
  for (const [i, s] of plan.entries()) try {
    if (s.action === "goto") await page.goto(fresh.base + s.url);
    else if (s.action === "fill") {
      await page.fill(s.selector, s.value);
      // Some search boxes only listen to the keyboard.
      if (plan[i + 1]?.action === "click") await page.locator(s.selector).first().press("End").catch(() => {});
    }
    else if (s.action === "click") await page.click(s.selector);
    else if (s.action === "selectOption") await page.selectOption(s.selector, s.value);
    else if (s.action === "check") await page.check(s.selector);
    else if (s.action === "uncheck") await page.uncheck(s.selector);
    else if (s.action === "press") await page.keyboard.press(s.key);
    else await page.waitForSelector(s.selector, { timeout: s.timeoutMs });
  } catch (e) {
    [index, error] = [i, String(e).split("\n")[0]!.slice(0, 300)];
    break;
  }
  const dataOk = sameData(await fresh.readData(), expected);
  await browser.close();
  await fresh.close();
  return { ok: index < 0, dataOk, error, index };
};
// The first check with which the plan works on the healthy app. A claim that is false on purpose must fail: that plan is kept as is.
let plan: unknown[] = [...steps, checks[0]];
let done = await replay(plan);
let checked = done.ok && done.dataOk;
for (const check of task.changes && !checked && done.index !== undefined && (done.index === -1 || done.index === plan.length - 1) ? checks.slice(1) : []) {
  const next = [...steps, check];
  const result = await replay(next);
  if (result.ok && result.dataOk) {
    [plan, done, checked] = [next, result, true];
    break;
  }
}
print("RESULT " + JSON.stringify({ id: task.id, app: task.app, changes: task.changes, achievable: task.achievable, verdict: run.verdict, checked, missing, ...done, steps: plan }));
process.exit(0);
