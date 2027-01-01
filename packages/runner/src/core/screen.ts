import type { ElementHandle, Page } from "playwright";
import { describeTypedValue } from "../assist/redaction.js";
import { scanPage, type RawControl, type RawScan } from "./scan-page.js";

/** Un control que una persona podría usar ahora mismo. `id` es el número que ve la IA. */
export type Control = Omit<RawControl, "elementIndex"> & { id: number };
export type DataList = RawScan["lists"][number];

/** Lo que se ve en la pantalla, sin selectores. */
export type Screen = {
  url: string;
  title: string;
  headings: string[];
  controls: Control[];
  lists: DataList[];
  /** Texto suelto: avisos, párrafos, totales. */
  text: string[];
  /** Hay algo tapando la página (un diálogo): `controls` trae solo lo que se puede usar. */
  covered: boolean;
};

/**
 * Identifica un control entre dos lecturas de la pantalla, aunque la página lo haya vuelto a dibujar.
 * `loose`: el que no está en ninguna fila, cuando en las filas hay otros que se llaman igual.
 */
export type Target = {
  kind?: Control["kind"]; name: string; row?: string; loose?: true; place?: string; testId?: string; nth?: number;
  /** Se pidió uno que todavía no estaba, y estos con el mismo nombre ya estaban: no son ese. */
  known?: string[];
  /** Escrito por quien armó el plan (Playwright). Manda sobre todo lo demás. */
  selector?: string;
};

type Reading = {
  screen: Screen;
  elementOf: (control: Control) => Promise<ElementHandle<Element>>;
  /** El control al que pertenece un elemento: él mismo, el que lo contiene, o el único que tiene adentro. */
  controlOf: (element: ElementHandle<Element>) => Promise<{ control: Control; inside: boolean } | undefined>;
};

// Algunos compiladores agregan llamadas a `__name`, que adentro de la página no existe.
const SCAN_SCRIPT = `(() => { const __name = (f) => f; return (${scanPage.toString()})(); })()`;

/** Playwright solo puede apretar un elemento de una página interna si se lo pide a esa página. */
async function inItsFrame(page: Page, element: ElementHandle<Element>): Promise<ElementHandle<Element>> {
  if (await element.evaluate((el) => el.ownerDocument === document)) return element;
  const frame = await element.ownerFrame();
  if (!frame || frame === page.mainFrame()) return element;
  type Shelf = { __ghostlyElement?: Element };
  await element.evaluate((el) => void ((el.ownerDocument.defaultView as unknown as Shelf).__ghostlyElement = el));
  const own = await frame.evaluateHandle(() => {
    const shelf = window as unknown as Shelf;
    const el = shelf.__ghostlyElement;
    delete shelf.__ghostlyElement;
    return el as Element;
  });
  return own.asElement() ?? element;
}

async function read(page: Page): Promise<Reading> {
  const handle = await page.evaluateHandle<ReturnType<typeof scanPage>>(SCAN_SCRIPT);
  const raw = await handle.evaluate((r) => r.scan);
  const indexes = raw.controls.map((c) => c.elementIndex);
  const controls = raw.controls.map(({ elementIndex: _, ...c }, i): Control => ({
    ...c,
    id: i + 1,
    ...(c.value !== undefined ? { value: c.secret && c.value ? "[oculto]" : describeTypedValue(`${c.name} ${c.testId ?? ""}`, c.value) } : {}),
  }));
  return {
    screen: { ...raw, url: page.url(), title: await page.title(), controls },
    elementOf: async (control) => {
      const found = await handle.evaluateHandle((r, i) => r.elements[i] as Element, indexes[control.id - 1] ?? -1);
      const element = found.asElement();
      if (!element) throw new Error(`Control ${control.id} sin elemento`);
      return inItsFrame(page, element as ElementHandle<Element>);
    },
    controlOf: async (element) => {
      const at = await handle.evaluate((r, { el, list }) => {
        const all = list.map((i) => r.elements[i] as Element);
        for (let e: Element | null = el as Element; e; e = e.parentElement) if (all.includes(e)) return { i: all.indexOf(e), inside: false };
        const within = all.flatMap((e, i) => ((el as Element).contains(e) ? [i] : []));
        return { i: within.length === 1 ? (within[0] ?? -1) : -1, inside: true };
      }, { el: element, list: indexes });
      const control = controls[at.i];
      return control && { control, inside: at.inside };
    },
  };
}

/** Si la página navega mientras se lee, se vuelve a leer: no es una falla. */
export async function readScreen(page: Page): Promise<Reading> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      return await read(page);
    } catch (error) {
      if (attempt >= 4 || page.isClosed()) throw error;
      await page.waitForLoadState("domcontentloaded").catch(() => undefined);
      await page.waitForTimeout(200);
    }
  }
}

/** Minúsculas, sin tildes ni signos: para comparar nombres, nunca para decidir qué hacer. */
export const plain = (text: string): string =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}@.]+/gu, " ").trim();

export function targetOf(screen: Screen, control: Control): Target {
  const { kind, name, row, place, testId } = control;
  const loose = row === undefined && screen.controls.some((c) => c.row !== undefined && c.kind === kind && plain(c.name) === plain(name));
  const target: Target = { kind, name, ...(row ? { row } : {}), ...(loose ? { loose } : {}), ...(place ? { place } : {}), ...(testId ? { testId } : {}) };
  const match = findControl(screen, target);
  // Todavía hay otro igual: queda su lugar entre los candidatos.
  return "problem" in match && match.candidates.includes(control) ? { ...target, nth: match.candidates.indexOf(control) } : target;
}

/** El texto de una fila sin el estado de sus casillas: marcarla no la convierte en otra. */
const rowName = (row: string): string => plain(row.replace(/\[[x ]\]/g, " "));

export type Match = { control: Control } | { problem: "missing" | "ambiguous"; candidates: Control[] };

// Sin la sección: recién se anota cuando aparece otro igual.
const looksLike = (c: Control) => `${c.kind}|${c.name}|${c.row ?? ""}`;
const mentions = (c: Control, name: string) => ` ${plain(c.name)} `.includes(` ${plain(name)} `);
/** Los controles con ese nombre que ya se ven, para no confundirlos con uno que va a aparecer. */
export const alreadyThere = (screen: Screen, name: string): string[] => screen.controls.filter((c) => mentions(c, name)).map(looksLike);

/** Los controles que no estaban en la pantalla de antes: lo que abrió el último paso. */
export function newControls(before: Screen, now: Screen): Set<number> {
  const old = before.controls.map(looksLike);
  return new Set(now.controls.filter((c) => {
    const at = old.indexOf(looksLike(c));
    if (at >= 0) old.splice(at, 1);
    return at < 0;
  }).map((c) => c.id));
}

/** Busca un control por lo que se ve. Nunca elige entre dos posibles. */
export function findControl(screen: Screen, target: Target): Match {
  const name = plain(target.name);
  const row = target.row ? rowName(target.row) : "";
  let pool = screen.controls.filter((c) => !target.kind || c.kind === target.kind);
  const byTestId = target.testId ? pool.filter((c) => c.testId === target.testId) : [];
  if (byTestId.length === 1 && byTestId[0]) return { control: byTestId[0] };
  if (row) pool = pool.filter((c) => c.row && ` ${rowName(c.row)} `.includes(` ${row} `));
  if (target.loose) pool = pool.filter((c) => c.row === undefined);
  if (target.known) {
    const old = [...target.known];
    const named = pool.filter((c) => plain(c.name) === name);
    // Lo nuevo puede traer texto de más: "House, press enter to select".
    pool = pool.filter((c) => {
      if (!mentions(c, target.name)) return false;
      const at = old.indexOf(looksLike(c));
      if (at >= 0) old.splice(at, 1);
      // Un botón que cambió de nombre no es uno nuevo: "Close" pasa a "Close with comment" al escribir, y "Comment" sigue ahí.
      return at < 0 && (plain(c.name) === name || (plain(c.name).startsWith(`${name} `) && !named.some((n) => n.kind === c.kind)));
    });
  }
  const exact = pool.filter((c) => c.name === target.name);
  let found = exact.length > 0 ? exact : pool.filter((c) => plain(c.name) === name);
  if (found.length === 0 && name) found = pool.filter((c) => mentions(c, name));
  if (found.length > 1 && target.place) {
    const here = found.filter((c) => c.place === target.place);
    if (here.length > 0) found = here;
  }
  const only = found[target.nth ?? 0];
  if (only && (found.length === 1 || target.nth !== undefined)) return { control: only };
  return { problem: found.length > 1 ? "ambiguous" : "missing", candidates: found };
}

const KIND_LABEL: Record<Control["kind"], string> = {
  button: "botón", link: "enlace", field: "campo", select: "lista", check: "casilla", radio: "opción", file: "archivo",
};

function describeControl(c: Control, fresh?: Set<number>): string {
  const bits = [`[${c.id}] ${KIND_LABEL[c.kind]} "${c.name}"`];
  if (c.place) bits.push(`(${c.place})`);
  if (fresh?.has(c.id)) bits.push("(recién apareció)");
  if (c.checked !== undefined) bits.push(c.checked ? "= marcada" : "= sin marcar");
  else if (c.value !== undefined) bits.push(`= "${c.value}"`);
  if (c.chosen) bits.push("(elegido)");
  if (c.options) bits.push(`opciones: ${c.options.map((o) => `"${o}"`).join(", ")}`);
  if (c.needed) bits.push("(obligatorio)");
  if (c.format) bits.push(`formato ${c.format}`);
  if (c.disabled) bits.push("deshabilitado");
  return bits.join(" ");
}

const MAX_ROWS = 60;

/** La pantalla en texto, para la IA. */
export function describeScreen(screen: Screen, fresh?: Set<number>): string {
  const out = [`Dirección: ${screen.url}`, `Título: ${screen.title}`];
  if (screen.headings.length > 0) out.push(`Encabezados: ${screen.headings.join(" / ")}`);
  if (screen.covered) out.push("Hay un diálogo abierto: solo se puede usar lo que figura abajo. Para usar lo que tapa, cerralo primero (su botón, o la tecla Escape).");
  screen.lists.forEach((list, i) => {
    out.push("", `Lista ${i + 1}${list.columns.length > 0 ? ` (${list.columns.join(" | ")})` : ""}: ${list.rows.length} filas`);
    for (const row of list.rows.slice(0, MAX_ROWS)) {
      const own = screen.controls.filter((c) => c.rowId === row.id);
      out.push(`- ${row.cells.join(" | ")}${own.length > 0 ? `  → ${own.map((c) => describeControl(c, fresh)).join(", ")}` : ""}`);
    }
    if (list.rows.length > MAX_ROWS) out.push(`- … y ${list.rows.length - MAX_ROWS} filas más`);
  });
  const listed = new Set(screen.lists.flatMap((l) => l.rows.slice(0, MAX_ROWS).map((r) => r.id)));
  const loose = screen.controls.filter((c) => c.rowId === undefined || !listed.has(c.rowId));
  if (loose.length > 0) out.push("", "Controles:", ...loose.map((c) => `- ${describeControl(c, fresh)}`));
  if (screen.text.length > 0) out.push("", "Texto:", ...screen.text.map((t) => `- ${t}`));
  return out.join("\n");
}
