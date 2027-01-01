import type { BrowserContext, Page, Request } from "playwright";

export type Exchange = { method: string; url: string; status?: number; body?: string; document: boolean; /** Dirección de la pantalla que lo hizo; una navegación no lleva. */ from?: string; /** Salió y se cortó sin respuesta. */ failed?: true; /** Lo cortó la propia página al irse a otra. */ cut?: true };

const SHARED = /^(?:(?:a\.run|lovable|ondigitalocean)\.app|supabase\.co|azurestaticapps\.net|s3(?:[.-][\w-]+)?\.amazonaws\.com|(?:[\w-]+\.)?elb\.amazonaws\.com|(?:com?|org|net|gov?|gob|edu|ac|mil|ltd|plc|ne|or|nom|ind)\.[a-z]{2}|(?:vercel|netlify|web|firebaseapp|herokuapp|onrender|fly|pages|workers|surge|glitch|github|gitlab|azurewebsites|cloudfront|ngrok|ngrok-free|railway|deno|streamlit|repl|replit|render|trycloudflare|loca|amplifyapp|appspot)\.(?:app|dev|io|com|net|sh|me|co|lt))$/;

/** Mismo sitio: mismo host, o hermanos bajo el mismo dominio (app.x.com y api.x.com). */
export function sameSite(url: string, baseUrl: string): boolean {
  try {
    const a = new URL(url).hostname;
    const b = new URL(baseUrl).hostname;
    if (a === b) return true;
    if (/^[\d.]+$|:/.test(b) || !b.includes(".")) return false;
    const root = b.split(".").slice(b.startsWith("www.") ? 1 : 0).join(".");
    const parent = root.split(".").length > 2 ? root.split(".").slice(1).join(".") : root;
    // "co.uk" o "vercel.app" no son de nadie: sus subdominios son sitios de personas distintas.
    if (SHARED.test(parent)) return a === root || a.endsWith(`.${root}`);
    return a === parent || a.endsWith(`.${parent}`);
  } catch {
    return false;
  }
}

/** Un worker no tiene pantalla, y Playwright lo avisa con un error. */
const screenOf = (req: Request): string | undefined => {
  try {
    return req.frame().page().url();
  } catch {
    return undefined;
  }
};

const CHANGES_DATA = new Set(["POST", "PUT", "PATCH", "DELETE"]);
/** Una consulta colgada (long polling) no puede frenar la corrida para siempre. */
const STALE_MS = 15_000;

/**
 * Un archivo (script, imagen, fuente) que no responde en este tiempo no frena la pantalla. El navegador
 * nunca avisa que terminó el script de un worker compartido, el de los avisos en vivo.
 */
const SILENT_FILE_MS = 4_000;
const FILES = new Set(["script", "image", "font", "media", "stylesheet", "manifest", "texttrack"]);

/** Una consulta idéntica que se repite sola es un sondeo de fondo, no algo que la pantalla esté esperando. */
const POLL_REPEATS = 3;
const POLL_WINDOW_MS = 12_000;

/** Registra los pedidos de la página: qué se envió, qué respondió la app y si todavía falta algo. */
export class NetworkWatch {
  private readonly pending = new Map<Request, number>();
  /** Archivos que ya se quedaron sin responder una vez: no se los vuelve a esperar. */
  private readonly silent = new Set<string>();
  private readonly starts = new Map<string, number[]>();
  /** Cuántos envíos salieron hacia cualquier lado, también a otros sitios y avisos sin respuesta. Repetir un clic los duplicaría. */
  out = 0;
  /** Pedidos que pueden modificar datos, en orden. */
  readonly sent: Exchange[] = [];
  /** Respuestas 5xx del sitio. */
  readonly crashes: Exchange[] = [];
  constructor(source: Page | BrowserContext, baseUrl: string) {
    const target = source as Page;
    const known = new Map<Request, Exchange>();
    target.on("request", (req) => {
      if (CHANGES_DATA.has(req.method())) this.out += 1;
      if (!sameSite(req.url(), baseUrl) || ["eventsource", "websocket", "ping"].includes(req.resourceType())) return;
      this.pending.set(req, Date.now());
      this.starts.set(req.url(), [...(this.starts.get(req.url()) ?? []).slice(-9), Date.now()]);
      const item: Exchange = { method: req.method(), url: req.url(), document: req.resourceType() === "document" };
      const from = item.document ? undefined : screenOf(req);
      if (from) item.from = from;
      known.set(req, item);
      if (CHANGES_DATA.has(item.method)) {
        const body = req.postData();
        if (body) item.body = body;
        this.sent.push(item);
      }
    });
    target.on("response", (res) => {
      const item = known.get(res.request());
      if (!item) return;
      item.status = res.status();
      if (item.status >= 500) this.crashes.push(item);
    });
    const done = (req: Request) => {
      this.pending.delete(req);
      known.delete(req);
    };
    target.on("requestfinished", done);
    target.on("requestfailed", (req) => {
      const item = known.get(req);
      // Cambiar de página corta los pedidos en curso: la app pudo recibirlos igual.
      if (item && item.status === undefined) item[/ERR_ABORTED/.test(req.failure()?.errorText ?? "") ? "cut" : "failed"] = true;
      done(req);
    });
  }
  busy(): boolean {
    const now = Date.now();
    return Array.from(this.pending).some(([req, since]) => now - since < STALE_MS && !this.polled(req, now) && !this.isSilent(req, now - since));
  }
  private isSilent(req: Request, waited: number): boolean {
    if (!FILES.has(req.resourceType())) return false;
    if (waited >= SILENT_FILE_MS) this.silent.add(req.url());
    return this.silent.has(req.url());
  }
  private polled(req: Request, now: number): boolean {
    if (req.method() !== "GET") return false;
    const recent = (this.starts.get(req.url()) ?? []).filter((t) => now - t < POLL_WINDOW_MS);
    // Espaciados: tres pedidos juntos son la misma pantalla cargando, no un sondeo.
    const spaced = recent.filter((t, i) => i === 0 || t - (recent[i - 1] as number) > 300);
    return spaced.length >= POLL_REPEATS;
  }
}

const fingerprint = () => {
  const marks: string[] = [];
  // Las páginas internas del mismo sitio también son la pantalla.
  const docs: Document[] = [document];
  for (let doc = docs.shift(); doc; doc = docs.shift()) {
    marks.push(`${doc.location.href}|${doc.readyState}|${doc.getElementsByTagName("*").length}|${doc.body?.innerText ?? ""}|${Array.from(doc.querySelectorAll("input,select,textarea")).map((e) => (e as HTMLInputElement).value + (e as HTMLInputElement).checked).join("|")}`);
    for (const f of Array.from(doc.querySelectorAll("iframe"))) {
      try {
        if (f.contentDocument) docs.push(f.contentDocument);
      } catch {
        // De otro sitio: no se puede leer.
      }
    }
  }
  return marks.join("|");
};

/** Espera a que la app termine: sin pedidos pendientes y con la pantalla quieta. */
export async function settle(page: Page, watch: NetworkWatch, maxMs = 20_000): Promise<void> {
  const end = Date.now() + maxMs;
  let last = "";
  let quiet = 0;
  while (Date.now() < end && !page.isClosed()) {
    const now = await page.evaluate(fingerprint).catch(() => "");
    quiet = now && now === last && !watch.busy() ? quiet + 1 : 0;
    if (quiet >= 2) return;
    last = now;
    await page.waitForTimeout(120);
  }
}
