import type { BrowserContext, Page } from "playwright";
import { nextPageControl, screenKey, type StepResult } from "./act.js";
import { NetworkWatch, settle } from "./network.js";
import { newControls, plain, readScreen, type DataList, type Screen } from "./screen.js";

/** Los datos de una dirección, leídos en una pestaña aparte y recién cargada. */
export type View = {
  key: string;
  url: string;
  lists: Array<Pick<DataList, "columns"> & { rows: string[][] }>;
  fields: Array<{ name: string; value: string }>;
  text: string[];
  /** Encabezados, enlaces y botones: no se comparan, pero dicen qué sigue a la vista. */
  names?: string[];
  headings?: string[];
  /** Quedaron páginas de la lista sin leer. */
  partial: boolean;
};

export type Change =
  | { kind: "added" | "removed"; view: string; columns: string[]; row: string[] }
  | { kind: "modified"; view: string; columns: string[]; from: string[]; to: string[] }
  | { kind: "field"; view: string; name: string; from: string; to: string }
  | { kind: "text"; view: string; from: string[]; to: string[] };

/** Un valor que Ghostly escribió y la app aceptó. `delivered`: consta en el pedido que salió. */
export type SentValue = { field: string; value: string; previous: string; group: number; delivered: boolean; by?: StepResult;
  /** Una casilla: se marcó o se desmarcó, no se escribió nada. */
  mark?: boolean;
  /** La opción que estaba elegida y dejó de estarlo. */
  instead?: string;
  place?: string };
export type ValueCheck = SentValue & {
  /** `replaced`: ya no se ve, pero hubo otro envío después que pudo cambiarlo a propósito. */
  /** `altered`: se ve casi igual, pero le falta una tilde, un signo o un símbolo de lo que se envió. */
  result: "found" | "different" | "not-shown" | "replaced" | "altered" | /** El mismo número, con signo menos. Puede ser un gasto o un error. */ "flipped";
  seen?: string;
};

/** Lo que la IA dijo, antes de actuar, que se tendría que ver al final. */
export type Expectation = { kind: "added" | "removed" | "modified" | "present" | "absent"; values: string[] };
/** `partial`: el cambio está, pero la app no muestra alguno de los valores con esas palabras. */
export type ExpectationCheck = Expectation & { result: "met" | "partial" | "unmet"; unseen: string[]; by?: Change };

/** Parámetros que eligen cómo se ve una lista (página, orden, búsqueda) o que cambian en cada carga. */
const PAGING = /^(page|pagina|pg|offset|start|from|cursor|limit|size|per_?page|page_?size)$/i;
const LOOK = /^(sort|sort_?by|order|order_?by|dir|direction|q|query|search|buscar|keywords?|(csrf_?|_)?token|_csrf|_|utm_\w+)$/i;

/**
 * Qué pantalla es una dirección. Hay apps que usan una sola ruta y dicen la pantalla en los parámetros
 * ("/?controller=Task&id=1"), así que cuentan todos menos los que solo cambian cómo se ve la misma lista.
 */
export function viewKey(url: string): string {
  const u = new URL(url);
  // "page=2" es una página de la lista; "page=users" es otra pantalla.
  const own = [...u.searchParams].filter(([name, value]) => value !== "" && !LOOK.test(name) && !(PAGING.test(name) && /^\d+$/.test(value)));
  const query = own.map(([name, value]) => `${name}=${value}`).sort().join("&");
  return u.pathname + (query ? `?${query}` : "") + (/^#!?\//.test(u.hash) ? u.hash.replace(/\?.*$/, "") : "");
}

const partsOf = (key: string) => {
  const [, path = "", query = "", hash = ""] = /^([^?#]*)(?:\?([^#]*))?(.*)$/.exec(key) ?? [];
  return { path: path + hash, params: query.split("&").filter(Boolean) };
};
/** La misma pantalla, aunque una de las dos direcciones traiga algo más: después de guardar suelen agregar un aviso ("?ok=1"). */
function sameScreen(a: string, b: string): boolean {
  const [x, y] = [partsOf(a), partsOf(b)].sort((m, n) => m.params.length - n.params.length) as [ReturnType<typeof partsOf>, ReturnType<typeof partsOf>];
  return x.path === y.path && x.params.every((p) => y.params.includes(p));
}

/** La misma dirección volvió sin casi nada de lo que tenía: todavía no cargó, o el registro ya no existe. */
export const isHollow = (from: View, to: View): boolean => {
  const had = new Set([...(from.names ?? []), ...from.fields.map((f) => f.name)]);
  const has = new Set([...(to.names ?? []), ...to.fields.map((f) => f.name)]);
  const lost = (from.fields.length > 0 && to.fields.length === 0) || (from.lists.some((l) => l.rows.length > 0) && to.lists.length === 0);
  return lost && has.size < had.size / 2;
};

const MAX_PAGES = 15;

/** Lee una dirección en una pestaña nueva: es una recarga real, sin tocar la pestaña donde se trabaja. */
export async function readView(context: BrowserContext, url: string, baseUrl: string): Promise<View | undefined> {
  const page: Page | undefined = await context.newPage().catch(() => undefined);
  if (!page) return undefined;
  try {
    const watch = new NetworkWatch(page, baseUrl);
    page.on("dialog", (d) => void d.dismiss().catch(() => undefined));
    const response = await page.goto(url, { waitUntil: "domcontentloaded" });
    if (response && response.status() >= 400) return undefined;
    await settle(page, watch);
    // Si terminó en otra dirección (por ejemplo, el login), esos datos no son de esta pantalla.
    if (viewKey(page.url()) !== viewKey(url)) return undefined;
    // Desde acá esta pestaña solo pasa de página: no puede enviar nada que la carga no haya enviado ya.
    const loaded = new Set(watch.sent.map((s) => `${s.method} ${new URL(s.url).pathname}`));
    await page.route("**/*", (route) => {
      const req = route.request();
      const safe = ["GET", "HEAD", "OPTIONS"].includes(req.method()) || loaded.has(`${req.method()} ${new URL(req.url()).pathname}`);
      return safe ? route.continue() : route.abort();
    });
    const { screen: first } = await readScreen(page);
    const lists = first.lists.map((l) => ({ columns: l.columns, rows: l.rows.map((r) => r.cells) }));
    const visited = new Set(["1"]);
    let partial = false;
    for (let i = 1; ; i += 1) {
      const { screen, elementOf } = await readScreen(page);
      const next = nextPageControl(screen, visited);
      if (!next) break;
      if (i >= MAX_PAGES) {
        partial = true;
        break;
      }
      visited.add(next.name);
      await (await elementOf(next)).click({ timeout: 3_000 }).catch(() => undefined);
      await settle(page, watch);
      const { screen: turned } = await readScreen(page);
      if (screenKey(turned) === screenKey(screen)) break;
      addPage(lists, screen, turned);
    }
    return { key: viewKey(url), url, lists, fields: fieldsOf(first), text: first.text, names: namesOf(first), headings: first.headings, partial };
  } catch {
    return undefined;
  } finally {
    await page.close().catch(() => undefined);
    // Esta pestaña es interna: su grabación no le sirve a nadie.
    await page.video()?.delete().catch(() => undefined);
  }
}

const namesOf = (s: Screen): string[] => [...s.headings, ...s.controls.map((c) => c.name)];
/** La misma lectura a partir de una pantalla ya abierta. */
export const viewFromScreen = (s: Screen, partial: boolean): View => ({
  key: viewKey(s.url), url: s.url, lists: s.lists.map((l) => ({ columns: l.columns, rows: l.rows.map((r) => r.cells) })), fields: fieldsOf(s), text: s.text, names: namesOf(s), headings: s.headings, partial,
});

const listId = (l: { columns: string[] }, i: number) => (l.columns.length > 0 ? l.columns.join("|") : `#${i}`);
function addPage(lists: View["lists"], before: Screen, after: Screen): void {
  after.lists.forEach((l, i) => {
    const same = before.lists.find((b, j) => listId(b, j) === listId(l, i));
    // Una lista que no cambió al pasar de página no es la paginada.
    if (same && JSON.stringify(same.rows.map((r) => r.cells)) === JSON.stringify(l.rows.map((r) => r.cells))) return;
    const target = lists.find((x, j) => listId(x, j) === listId(l, i));
    if (target) target.rows.push(...l.rows.map((r) => r.cells));
  });
}
export function fieldsOf(screen: Screen): View["fields"] {
  return screen.controls.filter((c) => c.rowId === undefined && !c.secret && (c.value !== undefined || c.checked !== undefined))
    .map((c) => ({ name: c.kind === "button" && c.place ? c.place : c.place ? `${c.place}: ${c.name}` : c.name, value: c.checked === undefined ? (c.value ?? "") : markText(c.checked) }));
}
const markText = (checked: boolean) => (checked ? "marcado" : "sin marcar");

const rowText = (row: string[]) => row.filter(Boolean).join(" | ");
const alike = (a: string[], b: string[]) => a.filter((v, i) => v && v === b[i]).length;
/** Lo que nombra a una fila: su primer dato, sin contar la casilla para elegirla. */
const first = (row: string[]) => row.find((v) => v && !/^\[[x ]\]$/.test(v));

/** Qué lista de antes es cada una de después. Manda lo que tienen en común: el orden cambia si aparece otra lista. */
function pairLists(before: View["lists"], after: View["lists"]): Array<[View["lists"][number] | undefined, View["lists"][number] | undefined]> {
  const common = after.flatMap((b) => before.filter((a) => a.columns.join("|") === b.columns.join("|")).map((a) => {
    const rows = new Set(a.rows.map(rowText));
    return { a, b, score: b.rows.filter((r) => rows.has(rowText(r))).length };
  }));
  const left = new Set([...before, ...after]);
  const pairs: ReturnType<typeof pairLists> = [];
  for (const { a, b } of common.sort((x, y) => y.score - x.score)) {
    if (!left.has(a) || !left.has(b)) continue;
    left.delete(a);
    left.delete(b);
    pairs.push([a, b]);
  }
  return [...pairs, ...before.filter((a) => left.has(a)).map((a): [typeof a, undefined] => [a, undefined]), ...after.filter((b) => left.has(b)).map((b): [undefined, typeof b] => [undefined, b])];
}

/** Todo lo que cambió entre las dos lecturas, lo haya pedido alguien o no. */
export function diffViews(before: View, after: View): Change[] {
  const out: Change[] = [];
  const view = after.key;
  // Una lista que queda con una sola fila deja de leerse como lista: esa fila sigue ahí, suelta.
  const loose = new Set(after.text.filter((t) => !before.text.includes(t)));
  const shown = new Set([...after.text, ...(after.names ?? []), ...after.lists.flatMap((l) => l.rows.flat())]);
  const stillThere = (row: string[]) => row.some((v) => loose.has(v)) && row.every((v) => !v || shown.has(v));
  for (const [a, b] of pairLists(before.lists, after.lists)) {
    const columns = (b ?? a)?.columns ?? [];
    const removed = [...(a?.rows ?? [])];
    const added: string[][] = [];
    for (const row of b?.rows ?? []) {
      const at = removed.findIndex((r) => rowText(r) === rowText(row));
      if (at >= 0) removed.splice(at, 1);
      else added.push(row);
    }
    // Una fila que se fue y otra parecida que llegó son la misma, modificada. Primero las que conservan el nombre.
    const pair = (to: string[], score: (from: string[]) => number): boolean => {
      const best = removed.map((from, i) => ({ i, from, score: score(from) })).sort((x, y) => y.score - x.score)[0];
      if (!best || best.score * 2 < to.filter(Boolean).length) return false;
      removed.splice(best.i, 1);
      out.push({ kind: "modified", view, columns, from: best.from, to });
      return true;
    };
    const renamed = added.filter((to) => !pair(to, (from) => (first(from) === first(to) ? 100 + alike(from, to) : 0)));
    for (const to of renamed) if (!pair(to, (from) => alike(from, to))) out.push({ kind: "added", view, columns, row: to });
    for (const row of removed) if (!stillThere(row)) out.push({ kind: "removed", view, columns, row });
  }
  for (const f of after.fields) {
    const old = before.fields.find((x) => x.name === f.name);
    if (old && old.value !== f.value) out.push({ kind: "field", view, name: f.name, from: old.value, to: f.value });
  }
  const from = before.text.filter((t) => !after.text.includes(t));
  const to = after.text.filter((t) => !before.text.includes(t));
  if (from.length + to.length > 0) out.push({ kind: "text", view, from, to });
  return out;
}

const labelled = (columns: string[], row: string[]) => row.map((v, i) => (v ? (columns[i] ? `${columns[i]}: ${v}` : v) : "")).filter(Boolean).join(" | ");
export function describeChange(c: Change): string {
  if (c.kind === "modified") return `[${c.view}] Se modificó "${first(c.from) ?? ""}": ${c.to.map((v, i) => (v === c.from[i] ? "" : `${c.columns[i] || `dato ${i + 1}`}: "${c.from[i] ?? ""}" → "${v}"`)).filter(Boolean).join("; ")}`;
  if (c.kind === "field") return `[${c.view}] Cambió el campo "${c.name}": "${c.from}" → "${c.to}"`;
  if (c.kind === "text") return `[${c.view}] Texto: ${[...c.from.map((t) => `ya no dice "${t}"`), ...c.to.map((t) => `ahora dice "${t}"`)].join("; ")}`;
  return `[${c.view}] Se ${c.kind === "added" ? "agregó" : "quitó"}: ${labelled(c.columns, c.row)}`;
}

/**
 * Lo que la app hizo de más y se puede contar: registros iguales que se enviaron una sola vez, y filas que se
 * fueron junto con la que se tocó. Las filas de una misma lista comparten el mismo objeto `columns`.
 */
export function extras(changes: Change[], after: View[], sent: SentValue[], results: StepResult[], asked: (name: string) => boolean, expect: Expectation[] = []): { repeated: string[]; alsoGone: string[]; again: string[] } {
  const rows = (kind: "added" | "removed") => changes.flatMap((c) => (c.kind === kind ? [{ view: c.view, list: c.columns, row: c.row, text: rowText(c.row), name: first(c.row) ?? "" }] : []));
  const repeated = new Set<string>();
  const added = rows("added");
  for (const r of added) {
    const copies = added.filter((x) => x.list === r.list && x.text === r.text).length;
    const times = new Set(sent.filter((s) => s.delivered && !s.mark && /\p{L}{3}/u.test(s.value) && shows(r.text, s.value)).map((s) => s.group)).size;
    if (times > 0 && copies > times) repeated.add(`"${r.name}" quedó ${copies} veces y se envió ${times}`);
  }
  // Solo si se actuó sobre una fila: "borrar todo" también quita varias, y es lo que se pidió.
  const touched = (name: string) => name !== "" && results.some((r) => (r.step.do === "click" || r.step.do === "check") && r.control?.row !== undefined && shows(r.control.row, name));
  // Si la lista ya no está (la página se borró, o quedó una sola fila y no se lee como lista) no se puede saber qué se fue.
  const still = new Set(after.flatMap((v) => (v.partial ? [] : v.lists.map((l) => l.columns))));
  const removed = rows("removed").filter((r) => still.has(r.list));
  // Con un solo registro, algunas apps dibujan la lista de otra forma: su nombre sigue a la vista, entero o en partes ("#1", "Website").
  const pieces = new Map(after.map((v) => [v.key, new Set([...v.text, ...(v.names ?? []), ...(v.headings ?? []), ...v.lists.flatMap((l) => l.rows.flat())].map(plain))]));
  const visible = (r: { view: string; name: string }) => [[r.name], r.name.split(/\s+/)].some((parts) => parts.every((p) => pieces.get(r.view)?.has(plain(p))));
  const alsoGone = removed.filter((r) => !touched(r.name) && !visible(r) && !asked(r.name) && removed.some((x) => x.list === r.list && touched(x.name))).map((r) => r.name);
  // Cargó algo que ya existía con ese nombre, y lo que se esperaba no era agregarlo: se hizo otro en vez de usar el que estaba.
  const typed = sent.filter((s) => s.delivered && !s.mark && /\p{L}{3}/u.test(s.value)).map((s) => s.value);
  const again = expect.length === 0 ? [] : added.flatMap((r) => {
    const list = after.flatMap((v) => v.lists).find((l) => l.columns === r.list);
    const others = (list?.rows ?? []).filter((x) => !added.some((a) => a.list === r.list && a.text === rowText(x)));
    const same = (row: string[], v: string) => row.some((c) => plain(c) === plain(v));
    return typed.filter((v) => same(r.row, v) && others.some((o) => same(o, v)) && !expect.some((e) => e.kind === "added" && e.values.some((x) => shows(x, v) || shows(v, x))));
  });
  return { repeated: [...repeated], alsoGone: [...new Set(alsoGone)], again: [...new Set(again)] };
}

const words = (row: string[]) => row.map((c) => plain(c).replace(/\d+/g, "").replace(/\s+/g, " ").trim());
/**
 * Registros que nadie tocó y que igual se fueron o cambiaron. Un contador o una hora pueden moverse solos. Una lista
 * que muestra los últimos N pierde el de una punta: no cuenta si ese registro se sigue viendo en otra pantalla. Sin IA no hay quien juzgue el resto.
 */
export function neighbours(pairs: Array<{ from?: View | undefined; to?: View | undefined }>, sent: SentValue[], results: StepResult[], asked: (name: string) => boolean): string[] {
  const mine = (row: string[]) => {
    const name = first(row) ?? "";
    return name === "" || asked(name) || sent.some((s) => !s.mark && (shows(rowText(row), s.value) || (s.previous !== "" && shows(rowText(row), s.previous)))) || results.some((r) => r.control?.row !== undefined && shows(r.control.row, name));
  };
  /** Lo que el objetivo nombra y se apretó: borrar un proyecto también se lleva las filas que dicen de qué proyecto son. */
  const handled = results.flatMap((r) => (r.control && /\p{L}{3}/u.test(r.control.name) && asked(r.control.name) ? [r.control.name] : []));
  // Lo que se vio antes de iniciar sesión era la pantalla de cualquiera: que después sea otra no es una pérdida.
  const login = results.reduce((at, r, i) => (r.before.controls.some((c) => c.secret) ? i : at), -1);
  const outside = new Set(results.slice(0, login + 1).map((r) => viewKey(r.before.url)));
  const out = new Set<string>();
  for (const { from, to } of pairs) {
    if (!from || !to || outside.has(from.key)) continue;
    const diff = diffViews(from, to);
    /** Lo que esta fila dejó de tener y otra pasó a tener: "Predeterminado" es de uno solo. */
    const moved = (text: string) => diff.some((x) => x.kind === "modified" && x.to.some((v, i) => v !== x.from[i] && plain(v) === plain(text)));
    for (const c of diff) {
      const touched = (name: string) => results.some((r) => r.control && plain(name).endsWith(plain(r.control.name)));
      if (c.kind === "field" && to.fields.length > 1 && /[\p{L}\d]/u.test(c.from) && c.to.trim() === "" && sent.some((s) => to.fields.some((f) => f.name === s.field && shows(f.value, s.value))) && !touched(c.name)) out.add(`"${c.name}" quedó vacío: decía "${c.from}"`);
      if (c.kind === "modified" && !mine(c.from) && !mine(c.to)) {
        const [was, now] = [words(c.from), words(c.to)];
        const at = was.findIndex((w, i) => /\p{L}{3}/u.test(w) && w !== now[i] && !moved(c.from[i] ?? ""));
        if (at >= 0) out.add(`también cambió "${first(c.from)}": "${c.from[at]}" → "${c.to[at] ?? ""}"`);
      }
      // Editar un dato no tiene por qué vaciar otro. Si se vació algo a propósito, ya lo mira la revisión de ese campo.
      if (c.kind === "modified" && !results.some((r) => r.step.do === "fill" && r.step.value.trim() === "")) {
        const at = c.from.findIndex((v, i) => /[\p{L}\d]/u.test(v) && !/[\p{L}\d[]/u.test(c.to[i] ?? "") && !sent.some((s) => s.previous !== "" && shows(v, s.previous)) && !moved(v));
        if (at >= 0) out.add(`"${first(c.from)}" perdió ${c.columns[at] || `el dato ${at + 1}`}: decía "${c.from[at]}"`);
      }
      if (c.kind !== "removed" || mine(c.row) || from.partial || to.partial || !to.lists.some((l) => l.columns === c.columns)) continue;
      const list = from.lists.find((l) => l.rows.includes(c.row))?.rows ?? [];
      const edge = list.length >= 5 && (list[0] === c.row || list.at(-1) === c.row);
      const name = first(c.row) ?? "";
      const elsewhere = edge && pairs.some((p) => p.to && p.to !== to && viewTexts(p.to).some((t) => shows(t, name)));
      if (!elsewhere && !handled.some((name) => shows(rowText(c.row), name))) out.add(`también se quitó "${first(c.row)}"`);
    }
  }
  return [...out];
}

/**
 * Opciones de un menú que se eligieron con un clic antes de guardar (una etiqueta, un responsable) y no se ven en lo que
 * quedó. Un clic que abre algo no es una elección: trae controles nuevos.
 */
export function unpicked(results: StepResult[], changes: Change[], after: View[], asked: (name: string) => boolean): string[] {
  const fresh = changes.flatMap((c) => (c.kind === "added" ? c.row : c.kind === "modified" ? c.to : c.kind === "field" ? [c.to] : c.kind === "text" ? c.to : []));
  return results.flatMap((r, i) => {
    const name = r.control?.name ?? "";
    const chosen = r.step.do === "click" && r.status === "done" && r.control?.row === undefined && r.sent.length === 0 && viewKey(r.before.url) === viewKey(r.after.url) && /\p{L}{3}/u.test(name) && asked(name) && newControls(r.before, r.after).size === 0;
    const by = chosen ? results.slice(i + 1).find((x) => viewKey(x.before.url) === viewKey(r.after.url) && x.sent.some((s) => s.status !== undefined && s.status < 400)) : undefined;
    if (!by) return [];
    const record = reachedAfter(by, results, after).flatMap((v) => [...viewTexts(v), ...(v.names ?? [])]);
    return [...fresh, ...record].some((t) => shows(t, name)) ? [] : [name];
  });
}

/** Filas que aparecieron en la pantalla con lo que se escribió y ya no están al recargarla: nunca se guardaron. */
export function vanished(results: StepResult[], pairs: Array<{ to?: View | undefined }>): string[] {
  const typed = results.flatMap((r) => (r.status === "done" && r.step.do === "fill" && !r.control?.secret && /\p{L}{3}|\d{2}/u.test(r.step.value) ? [r.step.value] : []));
  const last = results.at(-1)?.after;
  const start = results.find((r) => last && viewKey(r.before.url) === viewKey(last.url))?.before;
  const now = last && pairs.find((p) => p.to?.key === viewKey(last.url))?.to;
  if (!last || !start || !now) return [];
  const rowsOf = (s: Screen) => s.lists.flatMap((l) => l.rows.map((r) => rowText(r.cells)));
  const old = new Set(rowsOf(start));
  const kept = viewTexts(now);
  // Los resultados de una búsqueda llevan lo escrito en la dirección: no son algo que se haya agregado.
  return typed.filter((v) => !shows(decode(new URL(last.url).search.replace(/[=&]/g, " ")), v) && rowsOf(last).some((t) => !old.has(t) && shows(t, v)) && !kept.some((t) => shows(t, v)));
}

/** Los números que se leen en un texto, en formato 1,234.50 o 1.234,50. */
function numbersIn(text: string): number[] {
  return (text.match(/\d[\d.,]*/g) ?? []).flatMap((raw) => {
    const t = raw.replace(/[.,]+$/, "");
    const last = Math.max(t.lastIndexOf("."), t.lastIndexOf(","));
    const tail = last >= 0 ? t.length - last - 1 : 0;
    const whole = Number(t.replace(/[.,]/g, ""));
    if (last < 0) return [whole];
    const decimal = Number(`${t.slice(0, last).replace(/[.,]/g, "")}.${t.slice(last + 1)}`);
    // "1.500" puede ser mil quinientos o uno y medio: valen las dos lecturas.
    return tail === 3 ? [whole, decimal] : [decimal];
  });
}
const isNumber = (v: string) => /^-?\d+(?:[.,]\d+)?$/.test(v.trim());
/** El valor aparece en ese texto, aunque la app le haya dado otro formato. */
export function shows(text: string, value: string): boolean {
  if (isNumber(value)) return numbersIn(text).includes(Number(value.trim().replace("-", "").replace(",", ".")));
  const date = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (date) {
    const [, y, m, d] = date.map(Number);
    // Una fecha escrita con el año adelante tiene un solo orden: si es otra, sus números no cuentan.
    const rest = text.replace(/\b(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?!\d)/g, (all, yy, mm, dd) => (Number(yy) === y && Number(mm) === m && Number(dd) === d ? all : " "));
    const parts = (rest.match(/\d+/g) ?? []).map(Number);
    if (text.includes(value) || [y, m, d].every((n) => parts.includes(n as number) || (n === y && parts.includes((y as number) % 100)))) return true;
  }
  return ` ${plain(text)} `.includes(` ${plain(value)} `);
}

/** Mayúsculas, espacios y comillas son formato; una tilde, un signo o un símbolo son parte del dato. */
const exactly = (text: string): string => text.normalize("NFC").toLowerCase().replace(/[“”«»]/g, '"').replace(/[‘’]/g, "'").replace(/[‐-―−]/g, "-").replace(/\s+/g, " ").trim();
const SIGNED = /(?<![\p{L}\d]\s?)-\s?\p{Sc}?\s?\d[\d.,]*|\(\s?\p{Sc}?\s?\d[\d.,]*\s?\)|\p{Sc}\s?-\s?\d[\d.,]*/gu;
/** Se envió un número sin signo y solo se lo ve negativo. */
const isFlipped = (text: string, value: string): boolean => isNumber(value) && !value.trim().startsWith("-") && shows(text, value) && !shows(exactly(text).replace(SIGNED, " "), value);
/** El valor aparece sin que se le haya perdido nada. Más estricto que `shows`, que sirve para reconocer de qué se habla. */
export function keeps(text: string, value: string): boolean {
  if (!shows(text, value)) return false;
  if (isNumber(value)) {
    // El signo tiene que estar en ese número, no en otro del mismo texto.
    const signed = exactly(text).match(SIGNED) ?? [];
    return !value.trim().startsWith("-") || signed.some((n) => shows(n, value));
  }
  if (value.trim().startsWith("+") && !text.includes("+")) return false;
  if (/^\d{4}-\d{2}-\d{2}/.test(value) || /^[\d\s()+./-]+$/.test(value)) return true;
  return exactly(text).includes(exactly(value));
}

export const decode = (body: string): string => {
  try {
    return decodeURIComponent(body.replace(/\+/g, " "));
  } catch {
    return body;
  }
};

/** Las filas que aparecieron al escribir y muestran lo escrito, sin que cambie lo que ya estaba: sugerencias para elegir. */
export function suggestions(r: StepResult): string[] {
  if (r.step.do !== "fill" || r.status !== "done") return [];
  const { value } = r.step;
  const was = new Set(r.before.lists.map((l) => JSON.stringify(l.rows.map((x) => x.cells))));
  const now = r.after.lists.map((l) => ({ key: JSON.stringify(l.rows.map((x) => x.cells)), rows: l.rows.map((x) => rowText(x.cells)) }));
  if ([...was].some((k) => !now.some((l) => l.key === k))) return [];
  return now.filter((l) => !was.has(l.key)).flatMap((l) => l.rows).filter((t) => shows(t, value));
}

/** Lo que Ghostly completó y la app aceptó, agrupado por envío. Un formulario con contraseña es un acceso, no un dato. */
export function sentValues(results: StepResult[]): SentValue[] {
  const out: SentValue[] = [];
  let open: Array<SentValue & { option: boolean; suggested?: boolean }> = [];
  const popups = new Set<string>();
  const logins = new Set<string>();
  let group = 0;
  for (const r of results) {
    const { step, control } = r;
    if (("secret" in step && step.secret) || r.before.controls.some((c) => c.secret)) {
      open = [];
      if (step.do === "fill" && !("secret" in step && step.secret)) logins.add(plain(step.value));
      continue;
    }
    if (step.do === "press" && /^(Enter|Tab)$/.test(step.key) && r.sent.length === 0) open = open.filter((o) => !o.suggested);
    if (control && r.status === "done") {
      const entry = (value: string, previous: string) => {
        // Si se completa dos veces, el valor anterior es el que traía el formulario, no el primer intento.
        const typed = open.find((o) => o.field === control.name);
        open = open.filter((o) => o !== typed);
        open.push({ field: control.name, value, previous: typed?.previous ?? previous, group, delivered: false, option: step.do !== "fill", suggested: shown.length > 0, ...(control.place ? { place: control.place } : {}) });
      };
      // Un campo que cambia la lista mientras se escribe es un buscador, no un dato.
      const [was, now] = [r.before.lists, r.after.lists].map((lists) => lists.map((l) => JSON.stringify(l.rows.map((x) => x.cells)))) as [string[], string[]];
      const shown = now.filter((l) => !was.includes(l));
      const hidden = was.filter((l) => !now.includes(l));
      // Una lista que aparece al escribir y se va al seguir son sugerencias: la página de atrás quedó igual.
      const suggests = step.do === "fill" && (shown.length > 0 || hidden.length > 0) && hidden.every((l) => popups.has(l));
      if (suggests) for (const l of shown) popups.add(l);
      const filters = step.do === "fill" && (shown.length > 0 || hidden.length > 0) && !suggests;
      if (filters) continue;
      // Elegir una sugerencia completa el campo de otra manera: lo escrito era para buscarla.
      if (step.do === "click") open = open.filter((o) => !(o.suggested && (shows(control.name, o.value) || shows(control.row ?? "", o.value))));
      if (step.do === "fill" || step.do === "choose") entry(step.value, control.value ?? "");
      else if (control.kind === "radio") {
        entry(control.name, control.checked ? control.name : "");
        const off = r.before.controls.filter((c) => c.kind === "radio" && c.checked && r.after.controls.some((n) => n.kind === "radio" && n.name === c.name && !n.checked));
        const last = open.at(-1);
        if (last && off.length === 1) last.instead = (off[0] as { name: string }).name;
      }
      // Una casilla de una fila elige registros; una del formulario es un dato, y a la vista no queda escrito en ningún lado.
      else if ((step.do === "check" || step.do === "uncheck") && control.rowId === undefined) {
        const [value, previous] = [step.do === "check", control.checked === true].map(markText) as [string, string];
        const field = control.place ? `${control.place}: ${control.name}` : control.name;
        open = open.filter((o) => o.field !== field);
        if (value !== previous) open.push({ field, value, previous, group, delivered: true, option: true, mark: true, ...(control.place ? { place: control.place } : {}) });
      }
    }
    const accepted = r.sent.filter((s) => s.status !== undefined && s.status < 400);
    if (accepted.length > 0) {
      const bodies = accepted.map((s) => s.body ?? "").flatMap((b) => [b, decode(b)]).map(plain).join(" ");
      // Una lista envía el código de la opción, no su texto.
      const times = (value: string) => accepted.reduce((n, s) => n + plain(decode(s.body ?? "")).split(plain(value)).length - 1, 0);
      for (const { suggested, ...o } of open) {
        if (o.value.trim() === "") continue;
        // Si otro campo lleva el mismo texto y viajó una sola vez, el que quedó sin elegir de la lista es el que falta.
        const missed = suggested === true && times(o.value) < open.filter((x) => plain(x.value) === plain(o.value)).length;
        const delivered = o.option || (!missed && bodies.includes(plain(o.value)));
        // El usuario del acceso escrito en un aviso que se cerró, o la casilla que habilita el campo que se completó: no son datos.
        if ((!delivered && logins.has(plain(o.value))) || (o.mark && open.some((x) => x !== o && x.place === o.field))) continue;
        out.push({ ...o, by: r, delivered });
      }
      open = [];
      group += 1;
    } else if (r.before.url !== r.after.url) open = [];
  }
  return out;
}

/** Cada dato visible de una lectura, por separado. */
export const viewTexts = (v: View): string[] => [...v.lists.flatMap((l) => l.rows.map(rowText)), ...v.fields.map((f) => f.value), ...v.text];

/**
 * Se envió un dato, la app guardó otro y hubo que volver a enviarlo para el mismo registro. Que al final esté bien no
 * borra la falla: a la persona no le habría quedado lo que escribió.
 */
export function sentAgain(sent: SentValue[]): Array<{ first: SentValue; kept: string }> {
  return sent.flatMap((s) => {
    const form = s.by?.before;
    if (s.mark || !s.delivered || shows(s.previous, s.value) || !form) return [];
    /** Lo que ese campo traía al abrir el formulario, antes de que Ghostly lo tocara. */
    const arrived = (field: string) => sent.find((o) => o.group === s.group && o.field === field)?.previous ?? form.controls.find((c) => c.name === field)?.value ?? "";
    const first = sent.find((o) => {
      if (o.group >= s.group || o.field !== s.field || !o.delivered || plain(o.value) !== plain(s.value)) return false;
      // El mismo registro: el formulario ya venía con otro dato de aquel envío, o es la misma ficha con un valor nuevo.
      const mates = sent.filter((m) => m.group === o.group && m !== o && !m.mark && plain(m.value) !== plain(m.previous) && /\p{L}{3}/u.test(m.value));
      const changed = s.previous !== "" && plain(s.previous) !== plain(o.previous) && o.by?.before.url === form.url;
      return changed || mates.some((m) => plain(arrived(m.field)) === plain(m.value));
    });
    return first ? [{ first, kept: s.previous }] : [];
  });
}

/** Las listas que se vieron durante la corrida; `at` es el paso en que se vieron. */
export type Glimpse = { at: number; url: string; lists: Array<{ rows: string[][] }> };

/**
 * Altas que hubo que rehacer o limpiar: la app dejó más de una igual, o la que se cargó ya no estaba y se cargó otra vez.
 * Que al final quede una sola no borra la falla. Devuelve el nombre de cada registro.
 */
export function redone(sent: SentValue[], seen: Glimpse[], changes: Change[], results: StepResult[]): string[] {
  const groups = [...new Set(sent.map((s) => s.group))].map((g) => sent.filter((s) => s.group === g && !s.mark && s.delivered && s.previous === ""));
  const out = new Set<string>();
  for (const typed of groups) {
    const name = typed.find((s) => /\p{L}{3}/u.test(s.value));
    const first = name?.by ? results.indexOf(name.by) : -1;
    const kept = changes.flatMap((c) => (c.kind === "added" && name && shows(c.row.join(" | "), name.value) ? [c] : []));
    for (const view of new Set(kept.map((c) => c.view))) {
      const mine = kept.filter((c) => c.view === view);
      // Se compara por lo que la lista llega a mostrar de este registro.
      const known = typed.filter((s) => shows(mine[0]?.row.join(" | ") ?? "", s.value));
      const isIt = (row: string[]) => known.every((s) => shows(row.join(" | "), s.value));
      const now = mine.filter((c) => isIt(c.row)).length;
      const here = seen.filter((s) => sameScreen(viewKey(s.url), view));
      const most = (list: Glimpse[]) => Math.max(0, ...list.flatMap((s) => s.lists.map((l) => l.rows.filter(isIt).length)));
      const already = most(here.filter((s) => s.at < first));
      const later = groups.filter((g) => {
        const by = g[0]?.by;
        return by && results.indexOf(by) > first && sameScreen(viewKey(by.before.url), viewKey(name?.by?.before.url ?? "")) && known.every((s) => g.some((o) => o.field === s.field && plain(o.value) === plain(s.value)));
      });
      const last = Math.max(-1, ...later.map((g) => (g[0]?.by ? results.indexOf(g[0].by) : -1)));
      const wasThere = most(here.filter((s) => s.at >= first && s.at < last)) > already;
      if (name && (most(here.filter((s) => s.at >= first)) - already > now || (wasThere && now < 1 + later.length))) out.add(name.value);
    }
  }
  return [...out];
}

const columnFor = (columns: string[], field: string): number => {
  const f = plain(field);
  return columns.findIndex((c) => plain(c) !== "" && (` ${f} `.includes(` ${plain(c)} `) || ` ${plain(c)} `.includes(` ${f} `)));
};

/** Todo lo enviado es lo que el formulario ya traía: un dato guardado antes o un valor por defecto, no hay cómo distinguirlos. */
export const sameAsBefore = (results: StepResult[], sent: SentValue[]): boolean =>
  sent.length > 0 && results.every((r) => r.status === "done") && sent.every((s) => plain(s.value) === plain(s.previous));

/**
 * Las pantallas a las que se llegó recién después de un envío, como la ficha de lo que se creó. No hay un "antes"
 * con qué compararlas, pero se volvieron a leer recargadas: lo que muestran está guardado
 * (salvo que solo repitan lo que viene en su dirección).
 */
function reachedAfter(by: StepResult | undefined, results: StepResult[], after: View[]): View[] {
  const at = by ? results.indexOf(by) : -1;
  if (!by || at < 0) return [];
  const seen = new Set([...results.slice(0, at).flatMap((r) => [viewKey(r.before.url), viewKey(r.after.url)]), viewKey(by.before.url)]);
  const later = new Set(results.slice(at).map((r) => viewKey(r.after.url)).filter((k) => !seen.has(k)));
  const paths = new Set([...seen].map((k) => partsOf(k).path));
  const read = new Set(results.slice(0, at + 1).flatMap((r) => [...r.before.text, ...r.before.headings, ...r.before.lists.flatMap((l) => l.rows.map((x) => rowText(x.cells)))]));
  return after.filter((v) => later.has(v.key)).map((v) => {
    if (!paths.has(partsOf(v.key).path)) return v;
    // La misma ruta con otros parámetros puede ser otra forma de ver lo mismo: lo que ya se leía antes no prueba nada.
    return { ...v, text: v.text.filter((t) => !read.has(t)), lists: v.lists.map((l) => ({ ...l, rows: l.rows.filter((r) => !read.has(rowText(r))) })) };
  });
}

/** Un texto suelto hecho solo con palabras de la casilla: "Private" para "Make repository private". */
export const isBadgeOf = (label: string, text: string): boolean => {
  const own = new Set(plain(label).split(" "));
  const words = plain(text).split(" ").filter(Boolean);
  return words.length > 0 && words.every((w) => own.has(w)) && plain(text) !== plain(label) && words.some((w) => w.length > 3);
};

/** Una casilla se comprueba en el mismo campo del registro ya guardado, o en la etiqueta que la app le pone. */
function checkMark(s: SentValue, mates: SentValue[], changes: Change[], after: View[], results: StepResult[]): ValueCheck {
  const typed = mates.filter((m) => !m.mark);
  // El formulario de alta tiene la misma casilla, pero vacío: solo vale el que tiene cargado este registro.
  const field = after.filter((v) => typed.length === 0 || typed.some((m) => v.fields.some((f) => f.name === m.field && shows(f.value, m.value))))
    .flatMap((v) => v.fields).find((f) => f.name === s.field);
  if (field) return { ...s, result: field.value === s.value ? "found" : "different", seen: field.value };
  const at = s.by ? results.indexOf(s.by) : -1;
  const known = new Set(results.slice(0, at + 1).flatMap((r) => [...r.before.text, ...r.before.headings, ...r.before.controls.map((c) => c.name)]).map(plain));
  const fresh = [
    ...reachedAfter(s.by, results, after).flatMap((v) => [...v.text, ...v.lists.flatMap((l) => l.rows.flat())]),
    ...changes.flatMap((c) => (c.kind === "added" ? c.row : c.kind === "modified" ? c.to : [])),
  ];
  if (s.value === markText(true) && fresh.some((t) => !known.has(plain(t)) && isBadgeOf(s.field.split(": ").at(-1) ?? s.field, t))) return { ...s, result: "found" };
  return { ...s, result: "not-shown" };
}

/** Cada valor enviado tiene que verse en los datos que cambiaron, y tal como se envió. */
export function checkValues(sent: SentValue[], changes: Change[], after: View[], results: StepResult[] = []): ValueCheck[] {
  const gone = changes.flatMap((c) => (c.kind === "removed" ? [rowText(c.row)] : []));
  const changed = changes.flatMap((c) => (c.kind === "added" ? [rowText(c.row)] : c.kind === "modified" ? [rowText(c.to)] : c.kind === "field" ? [c.to] : c.kind === "text" ? c.to : []));
  const texts = [...changed, ...after.flatMap((v) => [...viewTexts(v), ...(v.names ?? [])])];
  return findValues(sent, changes, after, results).map((v): ValueCheck => {
    // Manda lo que cambió: el mismo número suelto en otro lado no dice cómo quedó este.
    const own = changed.filter((t) => shows(t, v.value));
    if (!v.mark && v.result === "found" && own.length > 0 && own.every((t) => isFlipped(t, v.value))) return { ...v, result: "flipped", ...(own[0] ? { seen: own[0] } : {}) };
    if (v.mark || v.result !== "found" || gone.some((t) => shows(t, v.value)) || texts.some((t) => keeps(t, v.value))) return v;
    const seen = texts.find((t) => shows(t, v.value));
    return seen === undefined ? v : { ...v, result: "altered", seen };
  });
}

function findValues(sent: SentValue[], changes: Change[], after: View[], results: StepResult[]): ValueCheck[] {
  const rows = changes.flatMap((c) => (c.kind === "added" ? [{ columns: c.columns, cells: c.row }] : c.kind === "modified" ? [{ columns: c.columns, cells: c.to }] : []));
  const fields = changes.flatMap((c) => (c.kind === "field" ? [c.to] : c.kind === "text" ? c.to : []));
  return sent.map((s): ValueCheck => {
    const mates = sent.filter((o) => o.group === s.group);
    if (s.mark) return checkMark(s, mates, changes, after, results);
    // La fila de este envío es la que muestra más de sus valores.
    const row = rows.map((r) => ({ r, score: mates.filter((m) => shows(rowText(r.cells), m.value)).length })).sort((a, b) => b.score - a.score)[0];
    const home = row && row.score > 0 ? row.r : undefined;
    // El mismo texto en dos campos: si este no viajó en el envío, la fila tiene que mostrarlo las dos veces.
    const twins = mates.filter((m) => !m.mark && plain(m.value) === plain(s.value)).length;
    if (!s.delivered && twins > 1 && home && home.cells.filter((c) => shows(c, s.value)).length < twins) return { ...s, result: "not-shown" };
    // Un número suelto se repite en otras columnas (el Id, otro total): si la suya está a la vista, vale esa.
    const own = home && isNumber(s.value) ? home.cells.filter((c, i) => plain(home.columns[i] ?? "") === plain(s.field) && /\d/.test(c)) : [];
    if (own.length === 0 && home && isNumber(s.value) && !fields.some((f) => shows(f, s.value)) && !home.columns.some((c) => plain(c) === plain(s.field))) {
      const at = home.cells.flatMap((c, i) => (shows(c, s.value) ? [plain(home.columns[i] ?? "")] : []));
      if (at.length > 0 && at.every((c) => /^(id|no|nro|num|numero|number|code|codigo)$/.test(c))) return { ...s, result: "not-shown" };
    }
    if (own.length > 0 && !own.some((c) => shows(c, s.value)) && !sent.some((o) => o.group > s.group)) return { ...s, result: "different", seen: own.join(" / ") };
    const shown = own.filter((c) => shows(c, s.value));
    if (shown.length > 0 && shown.every((c) => isFlipped(c, s.value))) return { ...s, result: "flipped", seen: shown.join(" / ") };
    if ((home && shows(rowText(home.cells), s.value)) || fields.some((f) => shows(f, s.value))) return { ...s, result: "found" };
    const same = plain(s.value) === plain(s.previous);
    if (same && after.some((v) => viewTexts(v).some((t) => shows(t, s.value)))) return { ...s, result: "found" };
    // Un número suelto puede ser cualquier cosa; una frase que apareció con el registro nuevo, no.
    if (/\p{L}{3}/u.test(s.value) && reachedAfter(s.by, results, after).some((v) => !shows(decode(v.url), s.value) && viewTexts(v).some((t) => shows(t, s.value)))) return { ...s, result: "found" };
    // Escribir el nombre de lo que se borra es una confirmación, no un dato que quede guardado.
    if (changes.some((c) => c.kind === "removed" && shows(rowText(c.row), s.value))) return { ...s, result: "found" };
    const at = home ? columnFor(home.columns, s.field) : -1;
    const seen = home && at >= 0 ? { seen: home.cells[at] ?? "" } : {};
    if (sent.some((o) => o.group > s.group)) return { ...s, result: "replaced", ...seen };
    if (home && at >= 0) return { ...s, result: "different", ...seen };
    return { ...s, result: "not-shown" };
  });
}

/**
 * Textos que se cambiaron y, recargada la misma pantalla, el título sigue igual que antes. Un historial que dice
 * "cambió el nombre a X" muestra el valor nuevo aunque el registro haya quedado con el viejo.
 */
export function stillOld(sent: SentValue[], pairs: Array<{ from?: View | undefined; to?: View | undefined }>): Array<{ sent: SentValue; heading: string }> {
  return sent.flatMap((s) => {
    const replaced = s.delivered && !s.mark && s.by?.before && /\p{L}{3}/u.test(s.previous) && plain(s.previous) !== plain(s.value) && !sent.some((o) => o.group > s.group && o.field === s.field);
    if (!replaced) return [];
    // Otro campo del formulario decía lo mismo y no se tocó: el título puede ser el de ese.
    if ((s.by as StepResult).before.controls.filter((c) => c.kind === "field" && plain(c.value ?? "") === plain(s.previous)).length > 0) return [];
    const key = viewKey((s.by as StepResult).before.url);
    const now = pairs.find((p) => p.to?.key === key);
    const headings = now?.to?.headings ?? [];
    const heading = headings.find((h) => shows(h, s.previous) && now?.from?.headings?.includes(h));
    return heading && !headings.some((h) => shows(h, s.value)) ? [{ sent: s, heading }] : [];
  });
}

/**
 * Se eligió otra opción de un registro que se abrió desde su fila y, al recargar, esa fila sigue mostrando la de antes.
 * El historial de la app puede decir "pasó de Open a Closed" sin que haya pasado: vale lo que dice el registro.
 */
export function rowStillOld(results: StepResult[], sent: SentValue[], pairs: Array<{ from?: View | undefined; to?: View | undefined }>): Array<{ sent: SentValue; was: string; row: string }> {
  return sent.flatMap((s) => {
    const was = s.instead ?? (s.by?.before && !s.mark ? s.previous : "");
    const at = s.by ? results.indexOf(s.by) : -1;
    if (!s.delivered || at < 0 || !/\p{L}{3}/u.test(was) || plain(was) === plain(s.value) || sent.some((o) => o.group > s.group)) return [];
    const row = results.slice(0, at).reverse().find((r) => r.control?.row !== undefined && r.control.kind !== "radio" && r.control.kind !== "check")?.control?.row;
    const cells = row?.split(" | ") ?? [];
    const name = first(cells);
    if (!name || !cells.some((c) => plain(c) === plain(was))) return [];
    const now = pairs.flatMap((p) => p.to?.lists ?? []).flatMap((l) => l.rows).filter((r) => plain(first(r) ?? "") === plain(name));
    const still = now.length === 1 && now[0]?.some((c) => plain(c) === plain(was)) && !now[0].some((c) => shows(c, s.value));
    return still ? [{ sent: s, was, row: name }] : [];
  });
}

/** Esperaba que el registro cambiara y ya no está en su lista: pudo pasar a otra (cerrados, archivados) o perderse. */
export const leftItsList = (e: ExpectationCheck, changes: Change[]): Change | undefined =>
  e.kind === "modified" && e.result !== "met" ? changes.find((c) => c.kind === "removed" && shows(rowText(c.row), e.values[0] ?? "")) : undefined;

/** Lo esperado contra lo que hay. */
export function checkExpectations(expected: Expectation[], changes: Change[], after: View[], screen: Screen, sent: string[] = []): ExpectationCheck[] {
  const first = expected.map((e) => checkExpectation(e, changes, after, screen));
  // Un cambio que ya prueba entero otra cosa no sirve además como prueba a medias.
  const taken = new Set(first.flatMap((c) => (c.result === "met" && c.by ? [c.by] : [])));
  return first.map((c, i) => {
    if (c.result !== "partial") return c;
    const again = checkExpectation(expected[i] as Expectation, changes.filter((x) => !taken.has(x)), after, screen);
    // Una frase se puede decir con otras palabras; un número no. Lo que se envió ya lo controla checkValues.
    const lost = again.unseen.some((v) => /\d/.test(v) && !sent.includes(v));
    return again.result === "partial" && lost ? { ...again, result: "unmet" } : again;
  });
}

function checkExpectation(e: Expectation, changes: Change[], after: View[], screen: Screen): ExpectationCheck {
  if (e.kind === "present" || e.kind === "absent") {
    const texts = [
      ...after.flatMap((v) => [...v.lists.flatMap((l) => l.rows.map((r) => labelled(l.columns, r))), ...v.text, v.fields.map((f) => `${f.name}: ${f.value}`).join(" | ")]),
      ...screen.lists.flatMap((l) => l.rows.map((r) => labelled(l.columns, r.cells))), ...screen.text, ...screen.headings,
      fieldsOf(screen).map((f) => `${f.name}: ${f.value}`).join(" | "),
    ];
    const seen = texts.some((t) => e.values.every((v) => shows(t, v)));
    if (e.kind === "present" && !seen && e.values.length > 1) {
      // En la ficha de un registro el nombre es el título y los datos van sueltos: no consta que sean de él, lo mira la revisión.
      const [name = "", ...data] = e.values;
      const all = [...texts, screen.title, ...screen.controls.map((c) => `${c.name}: ${c.value ?? ""}`)];
      if ([...screen.headings, screen.title].some((t) => shows(t, name)) && data.every((v) => all.some((t) => shows(t, v)))) return { ...e, result: "partial", unseen: [] };
    }
    return { ...e, result: seen === (e.kind === "present") ? "met" : "unmet", unseen: [] };
  }
  const textsOf = (c: Change): string[] => {
    if (c.kind === "text") return e.kind === "removed" ? c.from : c.to;
    if (c.kind === "field") return e.kind === "modified" ? [`${c.name}: ${c.to}`] : [];
    if (c.kind === "modified") return e.kind === "modified" ? [labelled(c.columns, c.to)] : [];
    return c.kind === e.kind || (e.kind === "modified" && c.kind === "added") ? [labelled(c.columns, c.row)] : [];
  };
  const best = changes
    .flatMap((by) => textsOf(by).map((t) => ({ by, unseen: e.values.filter((v) => !shows(t, v)) })))
    .sort((a, b) => a.unseen.length - b.unseen.length)[0];
  if (!best) return { ...e, result: "unmet", unseen: e.values };
  // Una casilla no escribe su dato: "no impreso" es "In Print: sin marcar". Si se la nombra, decide la revisión.
  const marked = e.kind !== "modified" || best.unseen.length < e.values.length ? undefined : changes.find((c) => c.kind === "field" && [markText(true), markText(false)].includes(c.to) && e.values.some((v) => plain(v).split(/[^\p{L}]+/u).some((w) => w.length > 3 && plain(c.name).split(/[^\p{L}]+/u).includes(w))));
  if (marked) return { ...e, result: "partial", by: marked, unseen: e.values };
  return { ...e, result: best.unseen.length === 0 ? "met" : best.unseen.length < e.values.length ? "partial" : "unmet", ...best };
}
