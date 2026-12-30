/**
 * El juez compara el estado final con el objetivo y con cómo estaba la pantalla
 * antes de las acciones. Medido con 202 casos: sin esta evidencia aprobaba
 * pantallas donde la app hacía lo pedido y además rompía otro dato.
 */
import { describe, expect, it } from "vitest";
import { createFirstViewTracker } from "../first-view.js";
import { buildJudgeDossier, buildJudgeUserPrompt, JUDGE_SYSTEM_PROMPT } from "../judge.js";
import type { Step } from "../../schema.js";
import type { ObserverSnapshot } from "../types.js";

const URL_CLIENTS = "https://example.test/clientes";

function snapshot(treeMarkdown: string, url = URL_CLIENTS): ObserverSnapshot {
  return { url, title: "Clientes", capturedAt: "2026-01-01T00:00:00.000Z", treeMarkdown, nodeCount: 1, pageErrors: [] };
}

function promptFor(steps: Step[], initialSnapshot?: ObserverSnapshot): string {
  return buildJudgeUserPrompt(
    buildJudgeDossier({
      goal: "Cambiar la ciudad de Lucía a Bariloche",
      reason: "victory-candidate",
      history: steps.map((step) => ({ step, ok: true })),
      currentSnapshot: snapshot('- cell "Bariloche" [ref=e9]'),
      ...(initialSnapshot ? { initialSnapshot } : {}),
      pageErrors: [],
      deterministicChecks: [],
    }),
  );
}

describe("valores cargados en las acciones", () => {
  it("muestra el valor escrito en cada campo", () => {
    expect(promptFor([{ action: "fill", selector: "#ciudad", value: "Bariloche" }])).toContain('[ok] fill #ciudad = "Bariloche"');
  });

  it.each([
    "input[type=password]",
    "#passwd",
    "#contrasena",
    '[aria-label="Contraseña"]',
    "#clave",
    "#api-key",
    "#authToken",
    "#client_secret",
    "#pin",
    "[name=pin_code]",
    "#otpCode",
    "#pinCode",
    "#userPin",
    "#cvvInput",
    "#OTPCode",
    "#cardNumber",
    "#securityCode",
    '[aria-label="API key"]',
    '[aria-label="Card number"]',
    '[aria-label="Código de seguridad"]',
    "#pwd",
    '[aria-label="Número de tarjeta"]',
    "#otp",
    "#cvv",
    "#card-number",
  ])("oculta el valor de un campo secreto: %s", (selector) => {
    const prompt = promptFor([{ action: "fill", selector, value: "valor-secreto" }]);
    expect(prompt).not.toContain("valor-secreto");
    expect(prompt).toContain(`fill ${selector} = "[oculto]"`);
  });

  it("no confunde campos comunes con secretos", () => {
    for (const selector of ["#shipping", "[data-testid=customer-card] input", "#option", "#passenger-name", "#palabra-clave", "#palabraClave", "#pinnedNote", "#shippingCode"]) {
      expect(promptFor([{ action: "fill", selector, value: "dato" }])).toContain(`fill ${selector} = "dato"`);
    }
  });

  it("avisa cuando recorta un valor largo", () => {
    const prompt = promptFor([{ action: "fill", selector: "#notas", value: "a".repeat(5_000) }]);
    expect(prompt).toContain("(recortado: 5000 caracteres)");
    expect(prompt.length).toBeLessThan(2_000);
  });
});

describe("estado inicial de la pantalla", () => {
  it("lo incluye antes del snapshot actual y sin referencias internas", () => {
    const prompt = promptFor([], snapshot('- cell "Rosario" [ref=e9]'));
    const initial = prompt.indexOf('- cell "Rosario"\n');
    expect(initial).toBeGreaterThan(prompt.indexOf("Estado inicial de esta pantalla"));
    expect(initial).toBeLessThan(prompt.indexOf("Snapshot actual"));
  });

  it("le avisa al juez si la vista inicial tenía otros parámetros", () => {
    const note = "misma dirección con otros parámetros";
    expect(promptFor([], snapshot("antes", `${URL_CLIENTS}?page=2`))).toContain(note);
    expect(promptFor([], snapshot("antes"))).not.toContain(note);
  });

  it("aclara cuando no hay un estado inicial para comparar", () => {
    expect(promptFor([])).toContain("no hay un estado inicial para comparar");
  });
});

describe("createFirstViewTracker", () => {
  it("devuelve la pantalla como estaba antes de la primera acción", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("antes"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    views.observe(snapshot("después"));
    expect(views.get(URL_CLIENTS)?.treeMarkdown).toBe("antes");
  });

  it("no compara con una carga incompleta: hasta la primera acción vale la vista más nueva", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("Cargando..."));
    views.beforeStep({ action: "goto", url: "/clientes" });
    views.observe(snapshot("cinco clientes"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    expect(views.get(URL_CLIENTS)?.treeMarkdown).toBe("cinco clientes");
  });

  it("conserva el estado anterior aunque el run edite en otra pantalla y vuelva", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("antes"));
    views.observe(snapshot("formulario", `${URL_CLIENTS}/3`));
    views.beforeStep({ action: "fill", selector: "#ciudad", value: "Bariloche" });
    views.observe(snapshot("después"));
    expect(views.get(URL_CLIENTS)?.treeMarkdown).toBe("antes");
  });

  it("no devuelve nada para una pantalla nueva o que nadie tocó todavía", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("recién vista"));
    expect(views.get(URL_CLIENTS)).toBeUndefined();
    expect(views.get("https://example.test/pedidos")).toBeUndefined();
  });

  it("si la app vuelve a la misma ruta con otros parámetros, usa la vista de esa ruta", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("antes"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    views.observe(snapshot("después", `${URL_CLIENTS}?guardado=1`));
    expect(views.get(`${URL_CLIENTS}?guardado=1`)?.treeMarkdown).toBe("antes");
  });

  it("conserva la vista más vieja aunque haya otra acción después de volver", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("antes"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    views.observe(snapshot("después", `${URL_CLIENTS}?guardado=1`));
    views.beforeStep({ action: "click", selector: "#cerrar-aviso" });
    expect(views.get(`${URL_CLIENTS}?guardado=1`)?.treeMarkdown).toBe("antes");
  });

  it("prefiere la lista completa a una vista filtrada", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("filtrada", `${URL_CLIENTS}?q=ana`));
    views.observe(snapshot("completa"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    expect(views.get(URL_CLIENTS)?.treeMarkdown).toBe("completa");
  });

  it("no mezcla pantallas que se eligen con un parámetro", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("usuarios", "https://example.test/admin?tab=usuarios"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    expect(views.get("https://example.test/admin?tab=productos")).toBeUndefined();
  });

  it("no mezcla rutas distintas, tampoco con routers de hash", () => {
    const views = createFirstViewTracker();
    views.observe(snapshot("clientes", "https://example.test/#/clientes"));
    views.beforeStep({ action: "click", selector: "#guardar" });
    expect(views.get("https://example.test/#/pedidos")).toBeUndefined();
    expect(views.get("https://example.test/#!/pedidos")).toBeUndefined();
    expect(views.get("https://example.test/#/clientes?ok=1")?.treeMarkdown).toBe("clientes");
  });
});

describe("REGLA 6 del juez", () => {
  it("pide comparar dato por dato, también con el estado inicial", () => {
    expect(JUDGE_SYSTEM_PROMPT).toContain("REGLA 6 — Compará el estado final con el objetivo, dato por dato");
    expect(JUDGE_SYSTEM_PROMPT).toContain("Compará también con cómo estaba la pantalla al principio del run");
    expect(JUDGE_SYSTEM_PROMPT.indexOf("REGLA 6")).toBeLessThan(JUDGE_SYSTEM_PROMPT.indexOf("FORMATO DE RESPUESTA"));
  });
});
