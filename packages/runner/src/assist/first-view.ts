import type { Step } from "../schema.js";
import type { ObserverSnapshot } from "./types.js";

/** Pasos que no modifican la app: después de ellos la pantalla sigue siendo la inicial. */
const PASSIVE_ACTIONS: ReadonlySet<Step["action"]> = new Set(["goto", "waitForSelector", "snapshot", "hover"]);

type Address = { screen: string; params: Map<string, string> };

/** Separa pantalla y parámetros. El hash (`#/ruta`) también elige la pantalla. */
function parseAddress(url: string): Address {
  const [page = "", hash = ""] = url.split("#", 2);
  const [path = "", query = ""] = page.split("?", 2);
  const [route = "", hashQuery = ""] = hash.split("?", 2);
  return { screen: `${path}#${route}`, params: new Map([...new URLSearchParams(query), ...new URLSearchParams(hashQuery)]) };
}

/** `a` no pide nada distinto que `b`: `/lista` sirve para `/lista?guardado=1`, pero `?tab=x` no para `?tab=y`. */
function isBroaderOrEqual(a: Address, b: Address): boolean {
  return a.screen === b.screen && [...a.params].every(([name, value]) => b.params.get(name) === value);
}

export type FirstViewTracker = {
  observe: (snapshot: ObserverSnapshot) => void;
  beforeStep: (step: Step) => void;
  get: (url: string) => ObserverSnapshot | undefined;
};

/**
 * Recuerda cómo estaba cada pantalla antes de que el run actuara, para que el
 * juez note cambios que nadie pidió. Hasta la primera acción posterior se queda
 * con la vista más nueva: la primera puede ser una carga a medias.
 *
 * Entre las vistas que incluyen lo que muestra la URL actual, usa la más vieja:
 * muchas apps guardan y vuelven a `/lista?guardado=1`, y esa ya es posterior al
 * cambio. Si los parámetros difieren, el dossier se lo aclara al juez.
 */
export function createFirstViewTracker(): FirstViewTracker {
  const views = new Map<string, { snapshot: ObserverSnapshot; settled: boolean }>();
  return {
    observe(snapshot) {
      if (!views.get(snapshot.url)?.settled) views.set(snapshot.url, { snapshot, settled: false });
    },
    beforeStep(step) {
      if (PASSIVE_ACTIONS.has(step.action)) return;
      for (const view of views.values()) view.settled = true;
    },
    get(url) {
      const current = parseAddress(url);
      return [...views.values()].find((v) => v.settled && isBroaderOrEqual(parseAddress(v.snapshot.url), current))
        ?.snapshot;
    },
  };
}
