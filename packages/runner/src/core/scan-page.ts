/// <reference lib="dom" />

export type RawControl = {
  elementIndex: number;
  kind: "button" | "link" | "field" | "select" | "check" | "radio" | "file";
  name: string;
  /** Texto de la fila o tarjeta a la que pertenece. */
  row?: string;
  rowId?: number;
  /** Grupo o sección, cuando ayuda a distinguirlo. */
  place?: string;
  value?: string;
  checked?: boolean;
  /** Una opción de menú o un botón que quedó elegido, aunque no sea una casilla. */
  chosen?: true;
  options?: string[];
  /** Tipo de campo que exige un formato: email, number, date. */
  format?: string;
  disabled?: boolean;
  /** Obligatorio y todavía vacío. */
  needed?: true;
  secret?: boolean;
  testId?: string;
  /** A dónde lleva un enlace de una fila: la ficha de ese registro. */
  href?: string;
};

export type RawScan = {
  headings: string[];
  controls: RawControl[];
  lists: Array<{ columns: string[]; rows: Array<{ id: number; cells: string[] }> }>;
  text: string[];
  covered: boolean;
};

/**
 * Lee la página. Se ejecuta ADENTRO del navegador: no puede usar nada de afuera de la función.
 * Reconoce estructura (tablas, grupos que se repiten, qué tapa a qué), nunca el significado de las palabras.
 */
export function scanPage(): { scan: RawScan; elements: Element[] } {
  const clean = (s: string | null | undefined, max = 160) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);
  /** Una página adentro de la página (iframe). Si es de otro sitio, el navegador no deja leerla. */
  const innerBody = (el: Element): Element | null => {
    if (el.tagName !== "IFRAME" && el.tagName !== "FRAME") return null;
    try {
      return (el as HTMLIFrameElement).contentDocument?.body ?? null;
    } catch {
      return null;
    }
  };
  const frameOf = (el: Element): Element | null => el.ownerDocument.defaultView?.frameElement ?? null;
  const kids = (el: Element): Element[] => {
    const inner = innerBody(el);
    if (inner) return visible(el) ? [inner] : [];
    return Array.from((el.shadowRoot ?? el).children);
  };
  const parentOf = (el: Element): Element | null => el.parentElement ?? (el.getRootNode() as ShadowRoot).host ?? (el.ownerDocument === document ? null : frameOf(el));
  /** Como `contains`, pero también ve adentro de los componentes y de las páginas internas. */
  const holds = (outer: Element, el: Element): boolean => outer.contains(el) || (el.getRootNode() !== outer.getRootNode() && Boolean(up(el, (e) => e === outer)));
  const up = (el: Element, test: (e: Element) => boolean): Element | null => {
    for (let e: Element | null = el; e; e = parentOf(e)) if (test(e)) return e;
    return null;
  };
  const tag = (el: Element) => el.tagName.toLowerCase();
  const role = (el: Element) => (el.getAttribute("role") ?? "").toLowerCase();
  const visible = (el: Element): boolean => {
    const box = el.getBoundingClientRect();
    // `display: contents` no dibuja una caja propia: se ve si se ve algo de adentro.
    if (box.width === 0 && box.height === 0 && getComputedStyle(el).display === "contents") return kids(el).some(visible);
    if (box.width === 0 || box.height === 0) return false;
    return el.checkVisibility({ opacityProperty: true, visibilityProperty: true } as CheckVisibilityOptions);
  };

  const all: Element[] = [];
  const walk = (el: Element) => {
    if (["script", "style", "noscript", "template", "head"].includes(tag(el))) return;
    all.push(el);
    for (const k of kids(el)) walk(k);
  };
  walk(document.body);

  // --- Controles -----------------------------------------------------------
  const kindOf = (el: Element): RawControl["kind"] | undefined => {
    const t = tag(el);
    const r = role(el);
    // Un editor en modo lectura es texto guardado, no un campo.
    if (el.getAttribute("contenteditable") === "false" && t !== "input") return undefined;
    if (t === "input") {
      const type = (el as HTMLInputElement).type;
      if (type === "hidden") return undefined;
      if (type === "checkbox") return "check";
      if (type === "radio") return "radio";
      if (type === "file") return "file";
      if (["button", "submit", "reset", "image"].includes(type)) return "button";
      return "field";
    }
    if (t === "textarea" || r === "textbox" || r === "searchbox" || r === "spinbutton") return "field";
    if ((el as HTMLElement).isContentEditable && !(el.parentElement?.isContentEditable)) return "field";
    if (t === "select") return "select";
    if (r === "checkbox" || r === "switch" || r === "menuitemcheckbox") return "check";
    if (r === "radio" || r === "menuitemradio") return "radio";
    if (t === "button" || t === "summary" || ["button", "menuitem", "option", "tab", "combobox", "treeitem"].includes(r)) return "button";
    if ((t === "a" && el.hasAttribute("href")) || r === "link") return "link";
    return undefined;
  };
  const kinds = new Map<Element, RawControl["kind"]>();
  for (const el of all) {
    const kind = kindOf(el);
    if (kind) kinds.set(el, kind);
  }
  const isControl = (el: Element) => kinds.has(el);
  // Elementos sin rol que igual son clickeables: la página los muestra con la manito.
  const pointer = (el: Element) => getComputedStyle(el).cursor === "pointer";
  const holdsControl = (el: Element): boolean => kids(el).some((k) => isControl(k) || holdsControl(k));
  for (const el of all) {
    if (isControl(el) || tag(el) === "label" || !pointer(el) || !visible(el)) continue;
    const parent = parentOf(el);
    if ((parent && pointer(parent)) || up(el, isControl) || holdsControl(el) || up(el, (e) => tag(e) === "label")) continue;
    if (clean(el.textContent) || el.getAttribute("aria-label") || el.getAttribute("title")) kinds.set(el, "button");
  }

  /** Texto visible de un elemento, sin el de los controles que tiene adentro. */
  const ownText = (el: Element, skip: (e: Element) => boolean): string => {
    const parts: string[] = [];
    const go = (e: Element) => {
      const inner = innerBody(e);
      for (const n of inner ? [inner] : Array.from((e.shadowRoot ?? e).childNodes)) {
        if (n.nodeType === Node.TEXT_NODE) parts.push(n.textContent ?? "");
        // Un salto de línea separa datos aunque no ocupe lugar.
        else if (n.nodeName === "BR") parts.push(" ");
        else if (n.nodeType === Node.ELEMENT_NODE && !skip(n as Element) && !["script", "style", "option"].includes(tag(n as Element)) && visible(n as Element)) {
          parts.push(" ");
          go(n as Element);
          parts.push(" ");
        }
      }
    };
    go(el);
    return clean(parts.join(""), 400);
  };
  const isInput = (e: Element) => ["field", "select", "check", "radio", "file"].includes(kinds.get(e) ?? "");
  const labelsOf = (el: Element): Element[] => {
    const own = Array.from((el as HTMLInputElement).labels ?? []);
    const wrap = up(el, (e) => tag(e) === "label");
    return own.length > 0 || !wrap ? own : [wrap];
  };
  /** El nombre del dibujo de un botón, como lo llama su biblioteca de íconos: "fa-solid fa-wrench" es "wrench". */
  const iconOf = (el: Element): string => {
    const use = el.querySelector("use");
    const link = (use?.getAttribute("href") ?? use?.getAttribute("xlink:href") ?? "").split("#")[1];
    const styles = /^(solid|regular|light|thin|brands|duotone|fw|lg|sm|xs|xl|spin|pulse|stack|inverse|border|\d.*)$/;
    const given = clean(el.querySelector("[data-icon]")?.getAttribute("data-icon"), 40);
    const classes = [el, ...Array.from(el.querySelectorAll("i, span, svg"))].flatMap((e) => (e.getAttribute("class") ?? "").split(/\s+/));
    const found = classes.map((c) => /^(?:fa|bi|mdi|ti|ri|la|icon|glyphicon|lucide|octicon)-(.+)$/.exec(c)?.[1]).find((n) => n && !styles.test(n));
    const name = clean((link || given || found || "").replace(/[-_]+/g, " "), 40);
    return name && `icono ${name}`;
  };
  /** Una clave inventada por el programa ("tsCZAPsME-xrzTExe3dwe") no es un nombre: cambia en cada carga. */
  const isKey = (s: string) => /^[\w-]{12,}$/.test(s) && /[a-z]/.test(s) && /[A-Z]/.test(s) && (/\d/.test(s) || (s.match(/[A-Z]{2}|[a-z][A-Z]/g) ?? []).length > s.length / 6);
  /** El único campo de su recuadro, con un título arriba que no está enlazado a él: se lo nombra como lo lee una persona. */
  const titleOf = (el: Element): string => {
    for (let e: Element | null = el, i = 0; e && i < 8; e = parentOf(e), i += 1) {
      const inside = e;
      if (all.some((o) => o !== el && isInput(o) && visible(o) && holds(inside, o))) return "";
      const before = e.previousElementSibling;
      const text = before && visible(before) && !holdsInput(before) ? clean((before as HTMLElement).innerText, 90) : "";
      if (text) return text.length <= 60 ? text : "";
    }
    return "";
  };
  const holdsInput = (el: Element): boolean => isInput(el) || kids(el).some(holdsInput);
  const nameOf = (el: Element, kind: RawControl["kind"]): string => {
    const root = el.getRootNode() as Document | ShadowRoot;
    const by = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => clean(root.getElementById?.(id)?.textContent)).join(" ");
    const direct = clean(by) || clean(el.getAttribute("aria-label"));
    if (direct) return direct;
    const label = clean(labelsOf(el).map((l) => ownText(l, isInput)).join(" "), 80);
    if (label) return label;
    if (kind === "button" || kind === "link" || kind === "check" || kind === "radio") {
      const text = clean((el as HTMLElement).innerText, 80) || (tag(el) === "input" ? clean((el as HTMLInputElement).value) : "");
      if (text) return text;
      const picture = el.querySelector("img[alt], svg title, [aria-label]");
      const alt = clean(picture?.getAttribute("alt") || picture?.getAttribute("aria-label") || picture?.textContent);
      if (alt) return alt;
    }
    const tip = ["title", "data-original-title", "data-bs-original-title", "data-tooltip", "data-tippy-content"].map((a) => clean(el.getAttribute(a))).find((t) => t && !isKey(t));
    const hint = tip || clean(el.getAttribute("placeholder"));
    if (hint) return hint;
    // El dibujo de un botón dice lo que hace; el texto de al lado puede ser de otra cosa ("3 Items" +).
    const icon = kind === "button" || kind === "link" ? iconOf(el) : "";
    if (icon) return icon;
    // Sin etiqueta: el texto que tiene justo antes, como lo leería una persona.
    for (let e: Element | null = el, i = 0; e && i < 3; e = parentOf(e), i += 1) {
      const before = e.previousElementSibling;
      const text = before && !holdsControl(before) && !isControl(before) ? ownText(before, isControl) : "";
      if (text) return clean(text, 80);
    }
    // Una casilla suelta lleva su texto al lado, a la derecha. La de una fila marca la fila, no el primer dato.
    if ((kind === "check" || kind === "radio") && !up(el, (e) => rowOf.has(e))) {
      for (let e: Element | null = el, i = 0; e && i < 3; e = parentOf(e), i += 1) {
        const next = e.nextElementSibling;
        const text = next && visible(next) && !holdsInput(next) ? clean((next as HTMLElement).innerText, 80) : "";
        if (text) return text;
      }
    }
    const title = isInput(el) ? titleOf(el) : "";
    if (title) return title;
    const id = [el.getAttribute("name"), el.id, el.getAttribute("data-testid")].map((v) => clean(v)).find((v) => v && !isKey(v));
    return (id ?? "").replace(/[-_]+/g, " ") || "(sin nombre)";
  };

  // --- Listas: tablas y grupos que se repiten --------------------------------
  const elements: Element[] = [];
  const lists: RawScan["lists"] = [];
  const rowOf = new Map<Element, { id: number; text: string }>();
  let rowId = 0;
  // Una contraseña que se muestra con el ojito pasa a ser un texto común: se recuerda que lo era.
  const known = Symbol.for("campo-secreto");
  const secret = (el: Element) => {
    const field = el as HTMLInputElement & { [known]?: true };
    if (field.type === "password" || /\b(current|new)-password\b/.test(el.getAttribute("autocomplete") ?? "")) field[known] = true;
    return field[known] === true;
  };
  const typedIn = all.filter((e) => isInput(e) && visible(e));
  const inputValue = (el: Element): string => {
    if (kinds.get(el) === "check" || kinds.get(el) === "radio") return (el as HTMLInputElement).checked || ["aria-checked", "aria-pressed"].some((a) => el.getAttribute(a) === "true") ? "[x]" : "[ ]";
    if (secret(el)) return "";
    if (tag(el) === "select") return Array.from((el as HTMLSelectElement).selectedOptions).map((o) => clean(o.textContent)).join(", ");
    return clean((el as HTMLInputElement).value ?? el.textContent);
  };
  const cellText = (el: Element): string => {
    const inputs = (typedIn.length === 0 ? [] : typedIn.filter((e) => holds(el, e))).map(inputValue).filter(Boolean);
    return clean([ownText(el, (e) => isInput(e) || kinds.get(e) === "button"), ...inputs].join(" "), 200);
  };
  const addRows = (columns: string[], rows: Array<{ el: Element; cells: string[] }>) => {
    const kept = rows.filter((r) => r.cells.some(Boolean));
    if (kept.length === 0) return;
    lists.push({
      columns,
      rows: kept.map((r) => {
        const id = (rowId += 1);
        rowOf.set(r.el, { id, text: clean(r.cells.filter(Boolean).join(" | "), 200) });
        return { id, cells: r.cells };
      }),
    });
  };
  const inList = new Set<Element>();
  const spanned: string[] = [];
  const isTable = (el: Element) => tag(el) === "table" || ["table", "grid", "treegrid"].includes(role(el));
  /**
   * Un tablero dibujado con una tabla: cada celda es una columna con tarjetas, no un dato. Se reconoce porque todas
   * las celdas tienen la misma caja adentro, sin texto propio, y esas cajas tienen elementos con varios datos.
   */
  const readBoard = (heads: Element[], rows: Element[][]): boolean => {
    const bare = (el: Element) => !Array.from(el.childNodes).some((n) => n.nodeType === Node.TEXT_NODE && clean(n.textContent));
    const inner = (el: Element) => kids(el).filter(visible);
    const columns = rows.map((cells) => {
      const boxes = cells.map((c) => ({ c, parts: inner(c) }));
      const used = boxes.filter((b) => b.parts.length > 0);
      if (used.length < 2 || boxes.some((b) => !bare(b.c) || b.parts.length > 1)) return undefined;
      let level = used.map((b) => b.parts[0] as Element);
      const alike = (list: Element[]) => list.every((e) => bare(e) && !isControl(e) && shape(e) === shape(list[0] as Element));
      if (!alike(level)) return undefined;
      // Una caja adentro de otra, igual en todas las columnas: las tarjetas están más adentro.
      while (level.every((e) => inner(e).length === 1) && alike(level.map((e) => inner(e)[0] as Element)) && level.some((e) => inner(inner(e)[0] as Element).length > 1 && inner(inner(e)[0] as Element).every((k) => blocks(k).length >= 2 && holdsControl(k)))) level = level.map((e) => inner(e)[0] as Element);
      const cards = level.map(inner);
      return cards.some((c) => c.length > 0) && cards.flat().every((k) => blocks(k).length >= 2 && holdsControl(k)) ? used.map((b, i) => ({ at: cells.indexOf(b.c), cards: cards[i] as Element[] })) : undefined;
    });
    if (columns.length === 0 || columns.some((c) => !c)) return false;
    // El título suele llevar la cuenta de tarjetas: sin los números, la columna es la misma antes y después.
    for (const c of columns.flatMap((x) => x ?? [])) addRows([clean((heads[c.at] ? ownText(heads[c.at] as Element, () => false) : "").replace(/\d+/g, ""), 60)], c.cards.map((el) => ({ el, cells: blocks(el) })));
    return true;
  };
  const readTable = (table: Element) => {
    const rows = all.filter((e) => (tag(e) === "tr" || role(e) === "row") && up(e, isTable) === table && visible(e));
    // Una sola pasada: buscar las celdas fila por fila tarda minutos en una tabla larga.
    const cells = new Map<Element, Element[]>(rows.map((r) => [r, []]));
    for (const e of rows.length === 0 ? [] : all) {
      if (!["td", "th"].includes(tag(e)) && !/cell|header/.test(role(e))) continue;
      const owner = up(e, (x) => cells.has(x));
      if (owner && owner !== e) cells.get(owner)?.push(e);
    }
    const cellsOf = (r: Element) => cells.get(r) ?? [];
    const isHead = (r: Element) => cellsOf(r).length > 0 && (tag(parentOf(r) ?? r) === "thead" || cellsOf(r).every((c) => tag(c) === "th" || role(c) === "columnheader"));
    const head = rows.find(isHead);
    // Una sola celda a todo el ancho, sin nada para usar, es un título de grupo o un aviso ("No hay datos"), no un registro.
    const wide = (r: Element) => cellsOf(r).length === 1 && ((cellsOf(r)[0] as HTMLTableCellElement).colSpan ?? 1) > 1 && !holdsControl(r);
    const notes = rows.filter((r) => !isHead(r) && wide(r));
    notes.forEach((r) => spanned.push(cellText(r)));
    if (readBoard(head ? cellsOf(head) : [], rows.filter((r) => !isHead(r) && !notes.includes(r)).map(cellsOf))) return;
    // Una tabla usada para acomodar la página, sin datos repetidos, no es una lista.
    addRows(head ? cellsOf(head).map((c) => ownText(c, () => false)) : [], rows.filter((r) => !isHead(r) && !notes.includes(r)).map((el) => ({ el, cells: cellsOf(el).map(cellText) })));
  };
  const holdsTable = (el: Element) => all.some((e) => e !== el && isTable(e) && holds(el, e) && visible(e));
  const shape = (el: Element) => `${tag(el)}.${el.getAttribute("class") ?? ""}`;
  const blocks = (el: Element): string[] => {
    if (kinds.get(el) === "button") return [];
    const parts = kids(el).filter(visible);
    const flat = parts.length === 0 || parts.every((k) => getComputedStyle(k).display.startsWith("inline")) || isControl(el);
    if (flat) return [cellText(el)].filter(Boolean);
    const loose = clean(Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(" "));
    return [loose, ...parts.flatMap(blocks)].filter(Boolean);
  };
  const isForm = (el: Element) => all.some((e) => holds(el, e) && ["field", "select", "file"].includes(kinds.get(e) ?? "") && visible(e));
  /** Lo que se ve, y todo lo que lo contiene. */
  const seen = new Set<Element>();
  for (const el of all) if (!seen.has(el) && visible(el)) for (let e: Element | null = el; e && !seen.has(e); e = parentOf(e)) seen.add(e);
  const seek = (el: Element) => {
    // Una caja sin tamaño puede tener colgado un panel flotante.
    if (!seen.has(el)) return;
    if (tag(el) === "nav" || tag(el) === "header" || tag(el) === "footer" || isControl(el)) return;
    if (isTable(el)) {
      inList.add(el);
      return readTable(el);
    }
    const parts = kids(el).filter((k) => seen.has(k));
    const groups = new Map<string, Element[]>();
    for (const k of parts) groups.set(shape(k), [...(groups.get(shape(k)) ?? []), k]);
    for (const group of groups.values()) {
      const first = group[0] as Element;
      const always = tag(first) === "li" || tag(first) === "article" || role(first) === "listitem";
      if (tag(first) === "option" || tag(first) === "label" || (group.length < 2 && !always)) continue;
      const rich = group.every((g) => blocks(g).length >= 2 || holdsControl(g));
      // Una sección con una tabla adentro no es un registro: los registros son las filas de esa tabla.
      if (!(always || rich) || group.some((g) => isForm(g) || holdsTable(g))) continue;
      for (const g of group) inList.add(g);
      addRows([], group.map((g) => ({ el: g, cells: blocks(g) })));
    }
    for (const k of parts) if (!inList.has(k)) seek(k);
  };
  seek(document.body);
  // Una fila que se abre con un clic, aunque adentro tenga otros controles: se ofrece su primer dato, que no es ninguno de ellos.
  const opens = new Set<Element>();
  for (const el of rowOf.keys()) {
    // Se nota por la manito o porque se llega a ella con el teclado.
    if (isControl(el) || !(pointer(el) || el.getAttribute("tabindex") === "0") || (parentOf(el) && pointer(parentOf(el) as Element))) continue;
    const cell = kids(el).find((k) => visible(k) && !isControl(k) && !holdsControl(k) && ownText(k, () => false));
    if (cell && !kids(el).some((k) => kinds.get(k) === "link" || all.some((e) => kinds.get(e) === "link" && holds(k, e)))) opens.add(cell);
  }

  // --- Qué se puede usar: lo que no está tapado --------------------------------
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const topAt = (x: number, y: number): Element | null => {
    let el = document.elementFromPoint(x, y);
    while (el) {
      let inner: Element | null | undefined;
      if (el.shadowRoot) inner = el.shadowRoot.elementFromPoint(x, y);
      else if (innerBody(el)) {
        const at = originOf(innerBody(el) as Element);
        inner = (innerBody(el) as Element).ownerDocument.elementFromPoint(x - at.x, y - at.y);
      }
      if (!inner || inner === el) break;
      el = inner;
    }
    return el;
  };
  /** Dónde empieza, en la ventana, la página a la que pertenece un elemento. */
  const originOf = (el: Element): { x: number; y: number } => {
    const at = { x: 0, y: 0 };
    for (let doc = el.ownerDocument, f = frameOf(el); doc !== document && f; doc = f.ownerDocument, f = frameOf(f)) {
      const box = f.getBoundingClientRect();
      at.x += box.left + f.clientLeft;
      at.y += box.top + f.clientTop;
    }
    return at;
  };
  // Un fondo que cubre toda la ventana y queda arriba de lo demás.
  const covers = (e: Element) => {
    const b = e.getBoundingClientRect();
    return getComputedStyle(e).position === "fixed" && b.width >= vw * 0.95 && b.height >= vh * 0.95;
  };
  const corner = topAt(3, 3);
  const modal = document.querySelector("dialog:modal");
  const backdrop = modal ?? (corner && up(corner, covers));
  const usable = (el: Element): boolean => {
    // Una casilla escondida se marca con su etiqueta. Una lista o un campo escondidos no se pueden usar así.
    const byLabel = ["check", "radio", "file"].includes(kinds.get(el) ?? "");
    const boxes = [el, ...(byLabel ? labelsOf(el) : [])].filter(visible);
    if (boxes.length === 0) return false;
    if (modal && !holds(modal, el)) return false;
    return boxes.some((b) => {
      const r = b.getBoundingClientRect();
      const at = originOf(b);
      const x = at.x + r.left + r.width / 2;
      const y = at.y + r.top + r.height / 2;
      const view = b.ownerDocument.defaultView ?? window;
      // También puede haber quedado fuera de la parte visible de un menú o un panel que se desplaza.
      // Hay menús largos que recién muestran su barra al pasarles el mouse. Uno plegado, en cambio, casi no tiene alto.
      const scrolls = (e: Element) => {
        const flow = getComputedStyle(e).overflowY;
        return /auto|scroll/.test(flow) || (flow === "hidden" && e.clientHeight >= 100 && (["nav", "ul", "ol", "aside"].includes(tag(e)) || ["menu", "navigation", "tree", "listbox"].includes(role(e))));
      };
      const panel = up(parentOf(b) ?? b, (e) => e.ownerDocument === b.ownerDocument && e.scrollHeight > e.clientHeight && scrolls(e));
      const p = panel && panel !== b.ownerDocument.body ? panel.getBoundingClientRect() : undefined;
      const scrolled = (p && (y - at.y < p.top || y - at.y >= p.bottom)) || x - at.x < 0 || y - at.y < 0 || x - at.x >= view.innerWidth || y - at.y >= view.innerHeight;
      if (scrolled || x < 0 || y < 0 || x >= vw || y >= vh) return !backdrop || holds(backdrop, b) || Boolean(up(b, (e) => getComputedStyle(e).position === "fixed"));
      const top = topAt(x, y);
      // Una barra pegada a un borde (la de "Guardar", el encabezado) tapa lo que pasa por debajo solo hasta desplazar la página.
      const bar = top && up(top, (e) => {
        const box = e.getBoundingClientRect();
        return /fixed|sticky/.test(getComputedStyle(e).position) && box.height < vh / 4 && box.width > vw / 2 && (box.top <= 1 || box.bottom >= vh - 1);
      });
      if (bar && !holds(bar, b) && !backdrop && document.documentElement.scrollHeight > vh && !up(b, (e) => getComputedStyle(e).position === "fixed")) return true;
      return !top || b.contains(top) || top.contains(b) || el.contains(top) || labelsOf(el).some((l) => l.contains(top));
    });
  };

  const placeOf = (el: Element): string | undefined => {
    const box = up(parentOf(el) ?? el, (e) => tag(e) === "fieldset" || ["radiogroup", "group", "region", "tabpanel"].includes(role(e)));
    if (!box) return undefined;
    const legend = kids(box).find((k) => tag(k) === "legend");
    return clean(box.getAttribute("aria-label") || legend?.textContent, 60) || undefined;
  };
  const controls: RawControl[] = [];
  let hidden = 0;
  for (const el of all) {
    const kind = kinds.get(el) ?? (opens.has(el) ? "link" : undefined);
    if (!kind) continue;
    if (!usable(el)) {
      if (visible(el)) hidden += 1;
      continue;
    }
    const item = up(el, (e) => rowOf.has(e));
    const row = item ? rowOf.get(item) : undefined;
    // "Elegí una opción..." se repite en todos los campos: el título dice cuál es.
    const place = placeOf(el) || ((isInput(el) && kind === "field" && (el as HTMLInputElement).readOnly) || (kind === "check" && !row) ? titleOf(el) : undefined);
    // Un botón con otros adentro ("Alice Moreno [editar] [quitar]") es un dato elegido, y el título dice de qué campo.
    const inner = kind === "button" && !row ? all.filter((o) => o !== el && kinds.has(o) && holds(el, o)) : [];
    const about = inner.length > 0 ? titleOf(el) : "";
    const input = el as HTMLInputElement;
    const testId = el.getAttribute("data-testid") ?? el.getAttribute("data-test") ?? el.getAttribute("data-cy") ?? undefined;
    const control: RawControl = { elementIndex: elements.push(el) - 1, kind, name: nameOf(el, kind) };
    if (row) Object.assign(control, { row: row.text, rowId: row.id });
    if (row && tag(el) === "a") control.href = (el as HTMLAnchorElement).href;
    if (about) Object.assign(control, { place: about, value: clean(ownText(el, (e) => inner.includes(e)), 200) });
    else if (place) control.place = place;
    if (testId) control.testId = testId;
    if (kind === "field") {
      control.value = clean(input.value ?? el.textContent, 2000);
      if (secret(el)) control.secret = true;
      if (["email", "number", "date", "time", "datetime-local", "month", "week", "url", "tel", "color", "range"].includes(input.type)) control.format = input.type;
    }
    if (kind === "select") {
      const options = Array.from((el as HTMLSelectElement).options);
      control.value = inputValue(el);
      control.options = options.slice(0, 80).map((o) => clean(o.textContent, 80));
    }
    if (kind === "check" || kind === "radio") control.checked = inputValue(el) === "[x]";
    const on = (name: string) => el.getAttribute(name) === "true";
    if (kind === "button" && (on("aria-checked") || on("aria-selected") || on("aria-pressed") || /(^|\s)(is-)?checked(\s|$)/.test(el.getAttribute("class") ?? ""))) control.chosen = true;
    if ((input.required || el.getAttribute("aria-required") === "true") && (input.value ?? control.value) === "") control.needed = true;
    if (input.disabled || el.getAttribute("aria-disabled") === "true") control.disabled = true;
    controls.push(control);
  }

  // --- Texto suelto ------------------------------------------------------------
  const headings = all.filter((e) => /^h[1-4]$/.test(tag(e)) && visible(e) && !up(e, (x) => rowOf.has(x))).map((e) => clean(e.textContent, 120)).filter(Boolean);
  const text: string[] = [];
  const isLabel = (e: Element) => tag(e) === "label" && holdsControlOrTarget(e);
  const holdsControlOrTarget = (e: Element) => Boolean((e as HTMLLabelElement).control) || holdsControl(e);
  const skipText = (e: Element) => isControl(e) || inList.has(e) || isLabel(e) || /^h[1-4]$|^legend$/.test(tag(e));
  const gather = (el: Element) => {
    if (skipText(el) || !visible(el)) return;
    const parts = kids(el).filter((k) => !skipText(k));
    const block = parts.every((k) => getComputedStyle(k).display.startsWith("inline"));
    if (block) {
      const line = ownText(el, skipText);
      if (line && !text.includes(line)) text.push(line);
      return;
    }
    const loose = clean(Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent).join(" "), 300);
    if (loose) text.push(loose);
    parts.forEach(gather);
  };
  gather(document.body);
  for (const line of spanned) if (line && !text.includes(line)) text.push(line);

  return { scan: { headings, controls, lists, text: text.slice(0, 80), covered: Boolean(backdrop) && hidden > 0 }, elements };
}
