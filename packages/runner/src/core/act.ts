import type { ElementHandle, Page } from "playwright";
import { NetworkWatch, settle, type Exchange } from "./network.js";
import { findControl, plain, readScreen, targetOf, type Control, type Screen, type Target } from "./screen.js";

export type CoreStep =
  | { do: "click" | "check" | "uncheck"; target: Target }
  /** `secret`: viene de una contraseña guardada; no se informa aunque el campo ya no esté. */
  | { do: "fill" | "choose"; target: Target; value: string; secret?: true }
  | { do: "press"; key: string }
  | { do: "open"; path: string };

/** Lo que realmente pasó, medido en la página y en la red. */
export type StepStatus = "done" | "no-effect" | "missing" | "ambiguous" | "covered" | "disabled" | "rejected" | "app-error";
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

type Found = { screen: Screen; control: Control; element: ElementHandle<Element> } | { screen: Screen; problem: "missing" | "ambiguous"; candidates: Control[] };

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
async function type(page: Page, element: ElementHandle<Element>, control: Control, value: string, timeout: number): Promise<void> {
  const letters = Array.from(value);
  const last = letters.pop();
  if (control.format || !last || /\s/.test(last)) return element.fill(value, { timeout });
  const flat = (text: string | null) => (text ?? "").replace(/\s+/g, " ").trim();
  await element.fill(letters.join(""), { timeout });
  await page.keyboard.type(last);
  const now = await element.evaluate((el) => (el as HTMLInputElement).value ?? el.textContent).catch(() => value);
  if (flat(now) !== flat(value)) await element.fill(value, { timeout });
}

/** Muchas casillas son un dibujo sobre una casilla real escondida: si no se puede apretar, se aprieta su etiqueta, como haría una persona. */
async function press(element: ElementHandle<Element>, kind: Control["kind"] | undefined, timeout: number): Promise<void> {
  if (kind !== "check" && kind !== "radio") return element.click({ timeout });
  try {
    await element.click({ timeout: 1_500 });
  } catch (error) {
    const label = (await element.evaluateHandle((el) => (el as HTMLInputElement).labels?.[0] ?? el.closest("label"))).asElement();
    if (!label) throw error;
    await label.click({ timeout });
  }
}

/** Los campos por los que el navegador no dejó enviar el formulario: lo avisa en un globo que no está en la página. */
const invalidFields = (page: Page): Promise<string[]> =>
  page.evaluate(() => {
    let active = document.activeElement;
    while (active?.shadowRoot?.activeElement) active = active.shadowRoot.activeElement;
    if (!active?.matches("input:invalid, select:invalid, textarea:invalid")) return [];
    const fields = Array.from((active as HTMLInputElement).form?.elements ?? [active]).filter((e) => e.matches("input:invalid, select:invalid, textarea:invalid")) as HTMLInputElement[];
    return fields.map((f) => `"${(f.getAttribute("aria-label") || f.labels?.[0]?.textContent || f.placeholder || f.name).replace(/\s+/g, " ").trim()}": ${f.validationMessage}`);
  }).catch(() => []);

const linesOf = (s: Screen): string[] => [...s.headings, ...s.text, ...s.lists.flatMap((l) => l.rows.map((r) => r.cells.filter(Boolean).join(" | ")))];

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

  /** Busca el control; espera si todavía no está y recorre las páginas de la lista si se pidió una fila. */
  private async locate(target: Target): Promise<Found> {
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
    const visited = new Set(["1"]);
    for (let i = 0; i < 20; i += 1) {
      const { screen, elementOf } = await readScreen(this.page);
      if ("control" in findControl(screen, target)) return true;
      const next = nextPageControl(screen, visited);
      if (!next) return false;
      visited.add(next.name);
      await (await elementOf(next)).click({ timeout: this.opts.actMs ?? 5_000 }).catch(() => undefined);
      await settle(this.page, this.watch);
      if (screenKey((await readScreen(this.page)).screen) === screenKey(screen)) return false;
    }
    return false;
  }

  async perform(step: CoreStep): Promise<StepResult> {
    const sentBefore = this.watch.sent.length;
    const crashesBefore = this.watch.crashes.length;
    this.dialogs = [];
    this.refusedPrompt = false;
    const timeout = this.opts.actMs ?? 5_000;
    let before: Screen;
    let control: Control | undefined;
    let failure: { status: StepStatus; detail: string } | undefined;
    let touched: { element: ElementHandle<Element>; looks: string } | undefined;

    if (step.do === "press" || step.do === "open") {
      before = (await readScreen(this.page)).screen;
      if (step.do === "press") await this.page.keyboard.press(step.key);
      else await this.page.goto(new URL(step.path, this.opts.baseUrl).toString(), { waitUntil: "domcontentloaded" }).catch((e: Error) => (failure = { status: "app-error", detail: `No se pudo abrir ${step.path}: ${e.message.split("\n")[0]}` }));
    } else {
      const found = await this.locate(step.target);
      before = found.screen;
      const where = step.target.row ? ` en la fila "${step.target.row}"` : "";
      if ("problem" in found) {
        failure = found.problem === "missing"
          ? { status: "missing", detail: `No hay ningún control "${step.target.name}"${where}` }
          : { status: "ambiguous", detail: `Hay ${found.candidates.length} controles "${step.target.name}"${where}: ${found.candidates.slice(0, 6).map((c) => `[${c.id}]${c.row ? ` fila "${c.row}"` : ""}`).join(", ")}` };
      } else {
        control = found.control;
        const { element } = found;
        // Un botón puede habilitarse un instante después de completar el formulario.
        for (let i = 0; i < 5 && !(await element.isEnabled().catch(() => true)); i += 1) await this.page.waitForTimeout(150);
        const usable = await element.isEnabled().catch(() => true);
        const act = async (): Promise<void> => {
          if (step.do === "click") await press(element, found.control.kind, timeout);
          else if (step.do === "fill") await type(this.page, element, found.control, step.value, timeout);
          else if (step.do === "choose") {
            const label = control?.options?.find((o) => o === step.value) ?? control?.options?.find((o) => plain(o) === plain(step.value)) ?? step.value;
            await element.selectOption({ label }, { timeout: 2_000 });
          } else {
            const on = step.do === "check";
            await element.setChecked(on, { timeout: 1_500 }).catch(() => press(element, found.control.kind, timeout));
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
                : { status: "no-effect", detail: `No se pudo usar "${control.name}": ${text.split("\n")[0]}` };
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
      if (typed === "" && step.value !== "") {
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
    if (!failure && step.do === "click" && !changed && sent.length === 0 && control?.kind === "button") {
      const invalid = await invalidFields(this.page);
      if (invalid.length > 0) failure = { status: "rejected", detail: `El formulario no se envió. ${invalid.join("; ")}` };
    }
    if (!failure && step.do === "click" && !changed && sent.length === 0 && this.dialogs.length === 0 && control && control.kind !== "link") {
      // No salió ningún pedido: repetir el clic no puede duplicar nada.
      const again = await this.locateNow(targetOf(before, control));
      if ("control" in again && !again.control.disabled) await again.element.click({ timeout }).catch(() => undefined);
      await settle(this.page, this.watch);
      after = (await readScreen(this.page)).screen;
      ({ sent, changed } = effect());
      if (!changed && sent.length === 0) failure = { status: "no-effect", detail: `"${control.name}" no produjo ningún cambio` };
    }

    const crash = this.watch.crashes.slice(crashesBefore).find((c) => c.document || sent.some((s) => s.url === c.url && s.method === c.method));
    const refused = sent.find((s) => s.status !== undefined && s.status >= 400 && s.status < 500);
    const path = (e: Exchange) => new URL(e.url).pathname;
    if (crash) failure = { status: "app-error", detail: `La app respondió ${crash.status} a ${crash.method} ${path(crash)}` };
    else if (refused && !failure) failure = { status: "rejected", detail: `La app rechazó el envío (${refused.status}) a ${refused.method} ${path(refused)}` };
    else if (this.refusedPrompt && !failure) failure = { status: "no-effect", detail: `La app pidió un texto en una ventana del navegador: "${this.dialogs.join(" ")}"` };

    const old = new Set(linesOf(before));
    return {
      step,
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
