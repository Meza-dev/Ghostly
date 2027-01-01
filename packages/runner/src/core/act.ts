import type { ElementHandle, Page, Request, Route } from "playwright";
import type { Step } from "../schema.js";
import { NetworkWatch, settle, type Exchange } from "./network.js";
import { findControl, newControls, plain, readScreen, targetOf, type Control, type Screen, type Target } from "./screen.js";

export type CoreStep =
  | { do: "click" | "check" | "uncheck" | "hover"; target: Target }
  /** `secret`: viene de una contraseña guardada; no se informa aunque el campo ya no esté. */
  | { do: "fill" | "choose"; target: Target; value: string; secret?: true; /** Varias opciones a la vez. */ values?: string[] }
  | { do: "press"; key: string }
  | { do: "open"; path: string }
  /** Espera a que se vea algo que el plan escrito nombra. */
  | { do: "see"; selector: string; timeoutMs: number }
  /** Una acción del plan escrito que este motor no sabe hacer: se dice, nunca se saltea. */
  | { do: "unsupported"; what: string; written: Step };

/** Lo que realmente pasó, medido en la página y en la red. */
export type StepStatus = "done" | "no-effect" | "missing" | "ambiguous" | "covered" | "disabled" | "rejected" | "app-error" | /** El navegador no pudo hacer la acción. */ "unusable";
export type StepResult = {
  step: CoreStep;
  status: StepStatus;
  /** Explicación para la IA y para quien lee la corrida. */
  detail: string;
  control?: Control;
  /** Pedidos que pueden modificar datos, generados por este paso. */
  sent: Exchange[];
  /** Texto que apareció en pantalla después del paso. */
  appeared: string[];
  /** Mensaje del navegador (confirm, alert) que el paso aceptó. */
  dialog?: string;
  before: Screen;
  after: Screen;
};

/** Una app lenta puede tardar en mostrar lo que el plan nombra. */
const WRITTEN_FIND_MS = 8_000;

type Found = { screen: Screen; control: Control; element: ElementHandle<Element> } | { screen: Screen; problem: "missing" | "ambiguous"; candidates: Control[]; similar?: string[]; detail?: string };

const NEXT_NAMES = new Set(["next", "siguiente", "proxima", "proximo", "next page", "pagina siguiente", "siguiente pagina"]);

/** El control que lleva a la próxima página de una lista, si hay uno. */
export function nextPageControl(screen: Screen, visited: Set<string>): Control | undefined {
  if (screen.lists.length === 0) return undefined;
  const loose = screen.controls.filter((c) => c.rowId === undefined && !c.disabled && (c.kind === "link" || c.kind === "button"));
  const next = loose.find((c) => NEXT_NAMES.has(plain(c.name)) || /^[›»>→]$/.test(c.name));
  if (next) return next;
  return loose.filter((c) => /^\d{1,3}$/.test(c.name) && c.name !== "1" && !visited.has(c.name)).sort((a, b) => Number(a.name) - Number(b.name))[0];
}

export const screenKey = (s: Screen): string => JSON.stringify([s.url, s.headings, s.controls.map((c) => [c.kind, c.name, c.row, c.value, c.checked, c.disabled, ...(c.chosen ? ["elegido"] : [])]), s.lists, s.text, s.covered]);

/** Cómo está dibujado un control, sin las marcas de que tiene el foco. Vacío si ya no está en la página. */
const looksOf = (element: ElementHandle<Element>): Promise<string> =>
  element.evaluate((el) => (el.isConnected ? el.outerHTML.replace(/\s(tabindex|aria-activedescendant)="[^"]*"/g, "").replace(/\b[\w-]*(focus|hover|ripple)[\w-]*\b/gi, "") : "")).catch(() => "");

/** Escribe como una persona: la última letra va por teclado, porque hay buscadores que reaccionan al soltar la tecla. */
async function type(page: Page, watch: NetworkWatch, element: ElementHandle<Element>, control: Control, value: string, timeout: number): Promise<void> {
  const letters = Array.from(value);
  const last = letters.pop();
  if (control.format || !last || /\s/.test(last)) return element.fill(value, { timeout });
  const flat = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
  const sent = watch.out;
  await element.fill(letters.join(""), { timeout });
  await page.keyboard.type(last);
  const now = await element.evaluate((el) => (el as HTMLInputElement).value ?? el.textContent).catch(() => value);
  // Lo mandó y se vació solo: escribirlo otra vez lo mandaría dos veces.
  if (flat(now) === "" && watch.out > sent) return;
  if (flat(now) !== flat(value)) await element.fill(value, { timeout });
}

/** Muchas casillas son un dibujo sobre una casilla real escondida: si no se puede apretar, se aprieta su etiqueta, como haría una persona. */
async function press(element: ElementHandle<Element>, kind: Control["kind"] | undefined, timeout: number): Promise<void> {
  if (kind !== "check" && kind !== "radio") {
    return element.click({ timeout }).catch(async (error: Error) => {
      // El campo de una lista desplegable suele no recibir el clic: lo recibe la caja que lo contiene, que es lo que ve la persona.
      const inBox = /intercepts pointer events/.test(error.message) && (await element.evaluate((el) => {
        const r = el.getBoundingClientRect();
        return Boolean((el.getRootNode() as Document).elementFromPoint?.(r.left + r.width / 2, r.top + r.height / 2)?.contains(el));
      }));
      if (!inBox) throw error;
      await element.click({ timeout, force: true });
    });
  }
  try {
    await element.click({ timeout: 1_500 });
  } catch (error) {
    const label = (await element.evaluateHandle((el) => (el as HTMLInputElement).labels?.[0] ?? el.closest("label"))).asElement();
    if (!label) throw error;
    await label.click({ timeout });
  }
}

/** Un campo que no se escribe: al apretarlo se abre una lista. Elige la opción que se llama igual; si no está, dice cuáles hay. */
async function pick(page: Page, watch: NetworkWatch, element: ElementHandle<Element>, control: Control, value: string, timeout: number): Promise<string | undefined> {
  const { screen: closed } = await readScreen(page);
  await press(element, control.kind, timeout);
  await settle(page, watch);
  const { screen, elementOf } = await readScreen(page);
  const fresh = newControls(closed, screen);
  const options = screen.controls.filter((c) => fresh.has(c.id) && (c.kind === "button" || c.kind === "link"));
  const same = options.filter((c) => plain(c.name) === plain(value));
  if (same.length !== 1) return `"${control.place ?? control.name}" no se escribe: se elige de una lista. ${options.length > 0 ? `Se abrió y ofrece: ${options.slice(0, 20).map((c) => `"${c.name}"`).join(", ")}` : "Se apretó; mirá qué se abrió"}`;
  await press(await elementOf(same[0] as Control), undefined, timeout);
  return undefined;
}

/** Los campos por los que el navegador no dejó enviar el formulario: lo avisa en un globo que no está en la página. */
const invalidFields = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    let active = document.activeElement;
    for (;;) {
      let inner = active?.shadowRoot?.activeElement;
      try {
        inner ??= (active as HTMLIFrameElement | null)?.contentDocument?.activeElement;
      } catch {
        // Una página interna de otro sitio no se puede leer.
      }
      if (!inner) break;
      active = inner;
    }
    if (!active?.matches("input:invalid, select:invalid, textarea:invalid")) return [];
    const fields = Array.from((active as HTMLInputElement).form?.elements ?? [active]).filter((e) => e.matches("input:invalid, select:invalid, textarea:invalid")) as HTMLInputElement[];
    return fields.map((f) => `"${(f.getAttribute("aria-label") || f.labels?.[0]?.textContent || f.placeholder || f.name).replace(/\s+/g, " ").trim()}": ${f.validationMessage}`);
  }).catch(() => []);

/**
 * Lo mismo para las apps que revisan el formulario ellas: pintan el error al lado del campo y el foco queda en el botón.
 * Solo cuenta el botón que envía ese formulario.
 */
const unsentForm = (button: ElementHandle<Element>): Promise<string[]> =>
  button.evaluate((el) => {
    const { form, type } = el as HTMLButtonElement;
    if (!el.isConnected || !form || type !== "submit") return [];
    const fields = Array.from(form.elements).filter((e) => e.matches("input:invalid, select:invalid, textarea:invalid")) as HTMLInputElement[];
    return fields.map((f) => `"${(f.getAttribute("aria-label") || f.labels?.[0]?.textContent || f.placeholder || f.name || f.id).replace(/\s+/g, " ").trim()}": ${f.validationMessage}`);
  }).catch(() => []);
/** Los mismos controles, con otros datos: el formulario sigue abierto. */
const sameControls = (a: Screen, b: Screen): boolean => a.url === b.url && a.controls.length === b.controls.length && a.controls.every((c, i) => c.name === b.controls[i]?.name);

export const linesOf = (s: Screen): string[] => [...s.headings, ...s.text, ...s.lists.flatMap((l) => l.rows.map((r) => r.cells.filter(Boolean).join(" | ")))];

export class Actor {
  readonly watch: NetworkWatch;
  private dialogs: string[] = [];
  private refusedPrompt = false;
  constructor(public page: Page, private readonly opts: { baseUrl: string; findMs?: number; actMs?: number }) {
    this.watch = new NetworkWatch(page.context(), opts.baseUrl);
    this.follow(page);
    // Si la app abre otra pestaña, la persona seguiría ahí.
    page.context().on("page", (opened) => {
      void opened.opener().then((from) => {
        if (from !== this.page) return;
        this.page = opened;
        this.follow(opened);
        // Una ventana que se cierra sola (imprimir, entrar con otra cuenta) devuelve a la persona a donde estaba.
        opened.on("close", () => {
          if (this.page === opened && from && !from.isClosed()) this.page = from;
        });
      });
    });
  }
  private follow(page: Page) {
    page.on("dialog", (d) => {
      if (d.type() !== "beforeunload") this.dialogs.push(d.message());
      if (d.type() === "prompt") {
        this.refusedPrompt = true;
        return void d.dismiss().catch(() => undefined);
      }
      void d.accept().catch(() => undefined);
    });
  }

  async look(): Promise<Screen> {
    await settle(this.page, this.watch);
    return (await readScreen(this.page)).screen;
  }

  private readonly expected = new Map<string, Promise<boolean>>();
  private readonly visible = (selector: string, timeout: number): Promise<boolean> =>
    this.page.locator(selector).locator("visible=true").first().waitFor({ state: "visible", timeout }).then(() => true, () => false);
  /** Empieza a mirar antes de actuar: un aviso puede aparecer y borrarse durante el paso anterior. */
  watchFor(selector: string, timeoutMs: number): void {
    this.expected.set(selector, this.visible(selector, timeoutMs));
  }

  /** Busca lo que nombra un selector escrito. Si hay varios a la vista no elige. */
  private async locateWritten(selector: string): Promise<Found> {
    const end = Date.now() + Math.max(this.opts.findMs ?? 0, WRITTEN_FIND_MS);
    let several = 0;
    for (;;) {
      let handles: ElementHandle<Element>[];
      try {
        handles = (await this.page.locator(selector).elementHandles()) as ElementHandle<Element>[];
      } catch (error) {
        const text = (error as Error).message.split("\n")[0] ?? "";
        // Navegó mientras se buscaba: se busca de nuevo.
        if (!/selector|parsing|engine/i.test(text) && Date.now() < end) {
          await this.page.waitForTimeout(200);
          continue;
        }
        return { screen: (await readScreen(this.page)).screen, problem: "missing", candidates: [], detail: `El selector ${selector} no se puede usar: ${text}` };
      }
      const shown: ElementHandle<Element>[] = [];
      for (const h of handles) if (await h.isVisible().catch(() => false)) shown.push(h);
      // Una casilla real puede estar escondida detrás de su dibujo.
      const usable = shown.length > 0 ? shown : handles.length === 1 ? handles : [];
      if (usable.length > 0) {
        const { screen, controlOf, elementOf } = await readScreen(this.page);
        const found: Array<{ element: ElementHandle<Element>; control?: Control; inside?: boolean }> = [];
        for (const element of usable) {
          const at = await controlOf(element).catch(() => undefined);
          if (at && found.some((f) => f.control === at.control)) continue;
          found.push({ element, ...at });
        }
        const [only] = found;
        if (only && found.length === 1) {
          const control = only.control ?? (await this.describe(only.element, selector));
          return { screen, control, element: only.control && only.inside ? await elementOf(only.control) : only.element };
        }
        several += 1;
        if (several > 5 || Date.now() > end) {
          return { screen, problem: "ambiguous", candidates: found.flatMap((f) => (f.control ? [f.control] : [])), detail: `El selector ${selector} encuentra ${found.length} elementos a la vista y no se sabe cuál es` };
        }
      }
      if (Date.now() > end) return { screen: (await readScreen(this.page)).screen, problem: "missing", candidates: [], detail: `No hay nada en la pantalla para el selector ${selector}` };
      await this.page.waitForTimeout(200);
      await settle(this.page, this.watch);
    }
  }
  /** Un elemento que la lectura de pantalla no cuenta como control: tapado, o un simple texto que reacciona al clic. */
  private async describe(element: ElementHandle<Element>, selector: string): Promise<Control> {
    const is = await element.evaluate((el) => ({ tag: el.tagName.toLowerCase(), type: el.getAttribute("type") ?? "", text: (el.getAttribute("aria-label") || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80) }));
    const kind: Control["kind"] = is.tag === "select" ? "select" : is.type === "checkbox" ? "check" : is.type === "radio" ? "radio" : is.type === "file" ? "file" : is.tag === "input" || is.tag === "textarea" ? "field" : is.tag === "a" ? "link" : "button";
    return { id: 0, kind, name: is.text || selector, ...(is.type === "password" ? { secret: true as const } : {}) };
  }

  /** Busca el control; espera si todavía no está y recorre las páginas de la lista si se pidió una fila. */
  private async locate(target: Target): Promise<Found> {
    if (target.selector) return this.locateWritten(target.selector);
    const wait = this.opts.findMs ?? 4_000;
    const end = Date.now() + wait;
    const settled = Date.now() + wait / 2;
    for (;;) {
      const { screen, elementOf } = await readScreen(this.page);
      const match = findControl(screen, target);
      if ("control" in match) return { screen, control: match.control, element: await elementOf(match.control) };
      if (match.problem === "ambiguous") return { screen, ...match };
      // No apareció ninguno nuevo: se hablaba del que ya estaba.
      if (target.known && Date.now() > settled) {
        const { known: _, ...rest } = target;
        const old = findControl(screen, rest);
        if ("control" in old) return { screen, control: old.control, element: await elementOf(old.control) };
      }
      if (Date.now() > end) {
        if (target.row && (await this.turnPages(target))) return this.locateNow(target);
        return { screen, ...match };
      }
      await this.page.waitForTimeout(200);
      await settle(this.page, this.watch);
    }
  }
  private async locateNow(target: Target): Promise<Found> {
    const { screen, elementOf } = await readScreen(this.page);
    const match = findControl(screen, target);
    return "control" in match ? { screen, control: match.control, element: await elementOf(match.control) } : { screen, ...match };
  }
  private async turnPages(target: Target): Promise<boolean> {
    // Acá solo se busca: un "Siguiente" que manda datos es el de un formulario por partes, no el de una lista.
    const page = this.page;
    const reads = (route: Route) => (["GET", "HEAD", "OPTIONS"].includes(route.request().method()) || this.isReading(route.request()) ? route.continue() : route.abort());
    await page.route("**/*", reads);
    try {
      return await this.turnEach(target);
    } finally {
      await page.unroute("**/*", reads).catch(() => undefined);
    }
  }
  /** Pedidos POST que la página hace sola al cargar: son su forma de leer, y pasar de página los repite. Uno que se frenó no cuenta. */
  private readonly loading = new Set<string>();
  private isReading(req: Request): boolean {
    const body = req.postData() ?? "";
    if (/\bmutation\b/i.test(body)) return false;
    return this.loading.has(`${req.method()} ${new URL(req.url()).pathname}`) || /"query"\s*:\s*"\s*(\{|query\b)/.test(body);
  }
  private acted = false;
  private async turnEach(target: Target): Promise<boolean> {
    const visited = new Set(["1"]);
    const sent0 = this.watch.sent.length;
    for (let i = 0; i < 20; i += 1) {
      const { screen, elementOf } = await readScreen(this.page);
      if ("control" in findControl(screen, target)) return true;
      const next = nextPageControl(screen, visited);
      if (!next) return false;
      visited.add(next.name);
      await (await elementOf(next)).click({ timeout: this.opts.actMs ?? 5_000 }).catch(() => undefined);
      await settle(this.page, this.watch);
      if (this.watch.sent.slice(sent0).some((s) => s.failed || s.status === undefined)) return false;
      if (screenKey((await readScreen(this.page)).screen) === screenKey(screen)) return false;
    }
    return false;
  }

  async perform(step: CoreStep): Promise<StepResult> {
    const sentBefore = this.watch.sent.length;
    const remember = (list: Exchange[]) => list.filter((s) => !s.failed).forEach((s) => this.loading.add(`${s.method} ${new URL(s.url).pathname}`));
    if (!this.acted) remember(this.watch.sent);
    this.acted = true;
    const crashesBefore = this.watch.crashes.length;
    const outBefore = this.watch.out;
    this.dialogs = [];
    this.refusedPrompt = false;
    const timeout = this.opts.actMs ?? 5_000;
    let before: Screen;
    /** El paso como se informa: con el nombre que se ve y la opción que quedó elegida. */
    let told: CoreStep = step;
    let control: Control | undefined;
    let failure: { status: StepStatus; detail: string } | undefined;
    let touched: { element: ElementHandle<Element>; looks: string } | undefined;

    if (!("target" in step)) {
      before = (await readScreen(this.page)).screen;
      if (step.do === "unsupported") failure = { status: "missing", detail: `Este motor no sabe hacer "${step.what}"` };
      else if (step.do === "see") {
        const { selector, timeoutMs } = step;
        const already = this.expected.get(selector);
        this.expected.delete(selector);
        const seen = already ? (await already) || (await this.visible(selector, Math.min(timeoutMs, 1_500))) : await this.visible(selector, timeoutMs);
        if (!seen) failure = { status: "missing", detail: `No apareció ${selector}` };
      }
      else if (step.do === "press") await this.page.keyboard.press(step.key).catch((e: Error) => (failure = { status: "unusable", detail: `No se pudo apretar "${step.key}": ${e.message.split("\n")[0]}` }));
      else await this.page.goto(new URL(step.path, this.opts.baseUrl).toString(), { waitUntil: "domcontentloaded" }).catch((e: Error) => (failure = { status: "app-error", detail: `No se pudo abrir ${step.path}: ${e.message.split("\n")[0]}` }));
    } else {
      const found = await this.locate(step.target);
      before = found.screen;
      const where = step.target.row ? ` en la fila "${step.target.row}"` : "";
      if ("problem" in found) {
        failure = found.detail ? { status: found.problem, detail: found.detail } : found.problem === "missing"
          ? { status: "missing", detail: `No hay ningún control "${step.target.name}"${where}${found.similar ? `. Se parece, pero no es igual: ${found.similar.slice(0, 5).join(", ")}` : ""}` }
          : { status: "ambiguous", detail: `Hay ${found.candidates.length} controles "${step.target.name}"${where}: ${found.candidates.slice(0, 6).map((c) => `[${c.id}]${c.row ? ` fila "${c.row}"` : ""}`).join(", ")}` };
      } else {
        control = found.control;
        const { element } = found;
        // Desde acá el paso se nombra por lo que se ve, como los demás.
        if (step.target.selector && control.id > 0) told = { ...step, target: { ...targetOf(before, control), selector: step.target.selector } };
        // Un botón puede habilitarse un instante después de completar el formulario.
        for (let i = 0; i < 5 && !(await element.isEnabled().catch(() => true)); i += 1) await this.page.waitForTimeout(150);
        const usable = await element.isEnabled().catch(() => true);
        const act = async (): Promise<void> => {
          if (step.do === "click") await press(element, found.control.kind, timeout);
          else if (step.do === "hover") await element.hover({ timeout });
          else if (step.do === "fill" && (await element.evaluate((el) => el.tagName === "INPUT" && (el as HTMLInputElement).readOnly).catch(() => false))) {
            const trouble = await pick(this.page, this.watch, element, found.control, step.value, timeout);
            if (trouble) failure = { status: "unusable", detail: trouble };
          } else if (step.do === "fill") await type(this.page, this.watch, element, found.control, step.value, timeout);
          else if (step.do === "choose") {
            // El valor interno de una opción también sirve en un plan escrito; se informa el texto que ve la persona.
            if (step.target.selector) {
              await element.selectOption(step.values ?? step.value, { timeout: 2_000 });
              const chosen = await element.evaluate((el) => Array.from((el as HTMLSelectElement).selectedOptions ?? [], (o) => (o.textContent ?? "").replace(/\s+/g, " ").trim()).join(", "));
              told = { ...step, ...told, value: chosen || step.value } as CoreStep;
              return;
            }
            const label = control?.options?.find((o) => o === step.value) ?? control?.options?.find((o) => plain(o) === plain(step.value)) ?? step.value;
            await element.selectOption({ label }, { timeout: 2_000 });
          } else {
            const on = step.do === "check";
            const native = await element.evaluate((el) => el.tagName === "INPUT" || el.tagName === "LABEL" || el.hasAttribute("aria-checked")).catch(() => false);
            // Una casilla dibujada dice su estado de otra forma: el navegador no lo entiende, y su segundo clic la dejaría como estaba.
            if (!native && found.control.checked !== undefined) {
              if (found.control.checked !== on) await press(element, found.control.kind, timeout);
            } else if ((await element.isChecked().catch(() => found.control.checked)) !== on) {
              // Un solo clic: hay casillas que esperan la respuesta de la app para cambiar, y otro clic la daría vuelta.
              await press(element, found.control.kind, timeout);
              for (let i = 0; i < 10 && (await element.isChecked().catch(() => on)) !== on; i += 1) await this.page.waitForTimeout(150);
            }
          }
        };
        if (step.do === "click") touched = { element, looks: await looksOf(element) };
        if (!usable) failure = { status: "disabled", detail: `"${control.name}" está deshabilitado` };
        else try {
          await act();
        } catch (error) {
          const text = (error as Error).message;
          failure = /intercepts pointer events/.test(text)
            ? { status: "covered", detail: `Otro elemento tapa "${control.name}"` }
            : step.do === "choose"
                ? { status: "missing", detail: `"${control.name}" no tiene la opción "${step.value}". Opciones: ${control.options?.join(", ") ?? "ninguna"}` }
                : { status: "unusable", detail: `No se pudo usar "${control.name}": ${text.split("\n")[0]}` };
        }
      }
    }

    await settle(this.page, this.watch);
    let after = (await readScreen(this.page)).screen;
    const effect = () => ({ sent: this.watch.sent.slice(sentBefore), changed: screenKey(before) !== screenKey(after) });
    let { sent, changed } = effect();
    // Marcar una opción de un menú puede verse solo en el dibujo: otro clic la desmarcaría.
    if (!changed && touched) {
      const now = await looksOf(touched.element);
      if (now !== "" && now !== touched.looks) changed = true;
    }

    if (!failure && step.do === "fill" && control) {
      const now = findControl(after, targetOf(before, control));
      const typed = "control" in now ? now.control.value : undefined;
      // Se vació porque ya lo tomó: lo mandó, o lo sumó a la pantalla.
      const was = new Set(linesOf(before));
      const taken = this.watch.out > outBefore || linesOf(after).some((l) => !was.has(l) && ` ${plain(l)} `.includes(` ${plain(step.value)} `));
      if (typed === "" && step.value !== "" && !taken) {
        // Hay campos que solo escuchan el teclado.
        const again = await this.locateNow(targetOf(before, control));
        if ("control" in again) await again.element.click({ timeout }).then(() => this.page.keyboard.type(step.value)).catch(() => undefined);
        await settle(this.page, this.watch);
        after = (await readScreen(this.page)).screen;
        const retry = findControl(after, targetOf(before, control));
        if ("control" in retry && retry.control.value === "") failure = { status: "no-effect", detail: `El campo "${control.name}" no aceptó el valor` };
      }
      ({ sent, changed } = effect());
    }
    if (!failure && sent.length === 0 && touched && control?.kind === "button" && sameControls(before, after)) {
      const missing = await unsentForm(touched.element);
      if (missing.length > 0) failure = { status: "rejected", detail: `El formulario no se envió. ${missing.join("; ")}` };
    }
    if (!failure && step.do === "click" && !changed && sent.length === 0 && control?.kind === "button") {
      const invalid = await invalidFields(this.page);
      if (invalid.length > 0) failure = { status: "rejected", detail: `El formulario no se envió. ${invalid.join("; ")}` };
    }
    if (!failure && step.do === "click" && !changed && sent.length === 0 && this.dialogs.length === 0 && control && control.kind !== "link") {
      // Hay botones que mandan un rato después: se espera antes de decir que no hizo nada.
      for (let i = 0; i < 10 && !changed && this.watch.out === outBefore; i += 1) {
        await this.page.waitForTimeout(150);
        after = (await readScreen(this.page)).screen;
        ({ sent, changed } = effect());
      }
      // No se repite: hay envíos que no se pueden ver (un socket, uno más lento), y quien planea sabe si hace falta otro clic.
      if (!changed && this.watch.out === outBefore) failure = { status: "no-effect", detail: `"${control.name}" no produjo ningún cambio` };
    }

    const crash = this.watch.crashes.slice(crashesBefore).find((c) => c.document || sent.some((s) => s.url === c.url && s.method === c.method));
    // Al escribir puede fallar un pedido de fondo (renovar la sesión): solo es un rechazo del campo si llevaba lo escrito.
    const typed = step.do === "fill" || step.do === "choose" ? [step.value, encodeURIComponent(step.value), new URLSearchParams([["", step.value]]).toString().slice(1), JSON.stringify(step.value).slice(1, -1)] : undefined;
    const refused = sent.find((s) => s.status !== undefined && s.status >= 400 && s.status < 500 && (!typed || typed.some((v) => s.body?.includes(v))));
    const lost = sent.find((s) => s.failed && (!typed || typed.some((v) => s.body?.includes(v))));
    const path = (e: Exchange) => new URL(e.url).pathname;
    if (crash) failure = { status: "app-error", detail: `La app respondió ${crash.status} a ${crash.method} ${path(crash)}` };
    else if (refused && !failure) failure = { status: "rejected", detail: `La app rechazó el envío (${refused.status}) a ${refused.method} ${path(refused)}` };
    else if (lost && !failure) failure = { status: "rejected", detail: `El envío a ${lost.method} ${path(lost)} se cortó sin respuesta: no se sabe si la app lo guardó` };
    else if (this.refusedPrompt && !failure) failure = { status: "no-effect", detail: `La app pidió un texto en una ventana del navegador: "${this.dialogs.join(" ")}"` };

    if (step.do === "open") remember(sent);
    // Lo que pide la pantalla nueva, o lo que abre un enlace, es su carga. Lo que envía un botón antes de irse, no.
    else remember(sent.filter((s) => !s.document && (control?.kind === "link" || (s.from !== undefined && s.from !== before.url))));
    const old = new Set(linesOf(before));
    return {
      step: told,
      status: failure?.status ?? "done",
      detail: failure?.detail ?? "",
      ...(control ? { control } : {}),
      sent,
      appeared: linesOf(after).filter((l) => !old.has(l)),
      ...(this.dialogs.length > 0 ? { dialog: this.dialogs.join(" / ") } : {}),
      before,
      after,
    };
  }
}
