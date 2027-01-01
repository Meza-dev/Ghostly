import type { CoreStep, StepResult } from "./act.js";
import { linesOf } from "./act.js";
import { plain, type Screen } from "./screen.js";
import { fieldsOf, keeps, shows, viewKey, type View } from "./verify.js";

type Fields = View["fields"];
/** Un registro que se editó en un formulario abierto sobre su lista. Ese formulario no tiene dirección propia: no se puede recargar. */
export type Edited = {
  by: StepResult;
  url: string;
  /** Los clics que abrieron el formulario. El primero es el de la fila. */
  path: CoreStep[];
  row?: string;
  /** Cómo llegó cada campo y qué se escribió en él. */
  fields: Array<{ name: string; was: string; typed?: string }>;
};

const same = (a: string, b: string): boolean => plain(a) === plain(b) || (a.trim() !== "" && b.trim() !== "" && (shows(a, b) || shows(b, a)));
const accepted = (r: StepResult): boolean => r.sent.some((s) => s.status !== undefined && s.status < 400);

export function editedRecords(results: StepResult[]): Edited[] {
  const found = results.flatMap((by, at): Edited[] => {
    if (by.status !== "done" || !accepted(by) || by.before.controls.some((c) => c.secret)) return [];
    const key = viewKey(by.before.url);
    const now = fieldsOf(by.before);
    for (let i = at - 1; i >= 0; i -= 1) {
      const opener = results[i] as StepResult;
      if (opener.sent.length > 0 || viewKey(opener.before.url) !== key) return [];
      if (opener.step.do !== "click" || opener.status !== "done") continue;
      const behind = new Set(fieldsOf(opener.before).map((f) => f.name));
      const opened = fieldsOf(opener.after).filter((f) => !behind.has(f.name) && now.some((n) => n.name === f.name));
      if (opened.length === 0) continue;
      // El menú "⋮" de una fila abre opciones sueltas: el clic de la fila es el anterior.
      let from = i;
      while (from > 0 && results[from]?.control?.row === undefined && results[from - 1]?.step.do === "click" && results[from - 1]?.sent.length === 0 && viewKey((results[from - 1] as StepResult).before.url) === key) from -= 1;
      const row = results[from]?.control?.row;
      if (row === undefined) {
        // Sin fila puede ser "Agregar", que abre el formulario vacío, o "Editar" en la ficha de un registro, que se reconoce por sus datos.
        from = i;
        const known = linesOf(opener.before);
        if (!opened.some((f) => /\p{L}{3}/u.test(f.value) && known.some((t) => shows(t, f.value)))) return [];
      }
      const typed = new Map(results.slice(i + 1, at).flatMap((r) => (r.status === "done" && r.control ? [[r.control.place ? `${r.control.place}: ${r.control.name}` : r.control.name, true] as const] : [])));
      const fields = opened.flatMap((f): Edited["fields"] => {
        const end = now.filter((n) => n.name === f.name);
        // Dos campos con el mismo nombre no se distinguen; uno que cambió solo no se puede predecir.
        if (end.length !== 1 || opened.filter((o) => o.name === f.name).length !== 1) return [];
        const value = (end[0] as Fields[number]).value;
        if (typed.has(f.name)) return [{ name: f.name, was: f.value, typed: value }];
        return value === f.value ? [{ name: f.name, was: f.value }] : [];
      });
      return [{ by, url: opener.before.url, path: results.slice(from, i + 1).map((r) => r.step), ...(row !== undefined ? { row } : {}), fields }];
    }
    return [];
  });
  // Si el mismo registro se volvió a editar, cuenta cómo quedó al final.
  return found.filter((e, i) => !found.slice(i + 1).some((later) => later.url === e.url && (later.row === e.row || e.fields.some((f) => f.typed && shows(later.row ?? "", f.typed)))));
}

/** La fila del registro después de editarlo: los datos que se cambiaron ya no están como antes. */
export function rowAfter(edited: Edited, screen: Screen): string | undefined {
  const step = edited.path[0];
  if (edited.row === undefined || !step || !("target" in step) || !step.target) return undefined;
  const name = plain(step.target.name);
  const rows = [...new Set(screen.controls.filter((c) => plain(c.name) === name && c.row !== undefined).map((c) => c.row as string))];
  const old = plain(edited.row);
  const exact = rows.filter((r) => plain(r) === old);
  if (exact.length > 0) return exact.length === 1 ? exact[0] : undefined;
  const swapped = edited.fields.filter((f) => f.typed && f.was && shows(edited.row as string, f.was));
  const now = rows.filter((r) => swapped.length > 0 && swapped.every((f) => shows(r, f.typed as string)));
  // Un número se repite en otras filas: gana la que conserva más palabras de la de antes, si es una sola.
  const words = new Set(old.split(/[\s|]+/).filter(Boolean));
  const ranked = now.map((r) => ({ r, kept: new Set(plain(r).split(/[\s|]+/).filter((w) => words.has(w))).size })).sort((a, b) => b.kept - a.kept);
  return ranked[0] && ranked[0].kept > (ranked[1]?.kept ?? -1) ? ranked[0].r : undefined;
}

export type Reopened = { from: string[]; to: string[]; columns: string[]; lost: Array<{ name: string; was: string; now: string }> };
/** Cómo quedó cada campo. `lost`: los que nadie tocó y cambiaron. Sin los campos del formulario, no se abrió. */
export function compareFields(edited: Edited, now: Fields): Reopened | undefined {
  const pairs = edited.fields.flatMap((f) => {
    const at = now.filter((n) => n.name === f.name);
    return at.length === 1 ? [{ ...f, now: (at[0] as Fields[number]).value }] : [];
  });
  const loaded = pairs.some((p) => /\p{L}{2}|\d/u.test(p.now) && (same(p.now, p.typed ?? p.was) || p.was !== ""));
  if (!loaded || !edited.fields.every((f) => f.typed === undefined || pairs.some((p) => p.name === f.name))) return undefined;
  return {
    columns: pairs.map((p) => p.name), from: pairs.map((p) => p.was), to: pairs.map((p) => p.now),
    lost: pairs.filter((p) => p.typed === undefined && p.was !== "" && !(keeps(p.was, p.now) && keeps(p.now, p.was))).map(({ name, was, now: value }) => ({ name, was, now: value })),
  };
}
