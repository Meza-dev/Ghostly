/**
 * Una falla al llamar a la IA corta el run como problema de entorno. Antes se
 * ocultaba como "sin pasos" o "salida malformada" y parecía un error del agente.
 */
import { describe, expect, it } from "vitest";
import { startFixtureApp } from "../../../test-fixtures/app.js";
import { AiProviderError } from "../ai-provider-error.js";
import { validateJudgeVerdict } from "../judge.js";
import { runAssistedFlow, type AssistedDeps, type AssistedRunResult } from "../pipeline.js";
import type { AssistedRunInput, JudgeDossier } from "../types.js";

const failing = async (): Promise<never> => {
  throw new AiProviderError("La IA no respondió (HTTP 402).");
};
const verdict = (value: "success" | "inconclusive") => async () => ({
  verdict: value,
  confidence: "high" as const,
  reasoning: "doble de test",
  evidence: ["doble de test"],
});

async function run(
  deps: Partial<AssistedDeps>,
  steps: AssistedRunInput["steps"],
  assist: Partial<NonNullable<AssistedRunInput["assist"]>> = {},
): Promise<AssistedRunResult> {
  const app = await startFixtureApp();
  try {
    return await runAssistedFlow(
      {
        baseUrl: app.baseUrl,
        steps,
        headless: true,
        captureA11yAfterEachStep: false,
        captureScreenshotAfterEachStep: false,
        recordVideoOnFailure: false,
        artifactsDir: "artifacts",
        defaultTimeoutMs: 1_500,
        assist: { v2: true, goal: "Crear una nota", maxHorizons: 2, stepsPerHorizon: 5, maxLoopMs: 30_000, maxHealingAttemptsPerStep: 0, ...assist },
      },
      { strategist: async () => ({ steps: [], hasMore: false }), healer: async () => ({ steps: [] }), judge: verdict("inconclusive"), ...deps },
    );
  } finally {
    await app.close();
  }
}

function expectEnvironmentFailure(result: AssistedRunResult): void {
  expect(result).toMatchObject({
    ok: false,
    verdict: "inconclusive-environment",
    verdictReason: "La IA no respondió (HTTP 402).",
    stopReason: "ai-provider-failed",
  });
  expect(result.events.at(-1)).toMatchObject({ type: "run_end", payload: { ok: false, verdict: "inconclusive-environment" } });
}

const brokenStep = [{ action: "click" as const, selector: "#no-existe" }];

describe("falla del proveedor de IA", () => {
  it("al planificar: corta el run y no consulta al juez", async () => {
    let judged = false;
    const judge = async () => ((judged = true), verdict("inconclusive")());
    expectEnvironmentFailure(await run({ strategist: failing, judge }, []));
    expect(judged).toBe(false);
  }, 60_000);

  it("al reparar un paso", async () => {
    const result = await run({ healer: failing }, brokenStep, { maxHealingAttemptsPerStep: 1 });
    expectEnvironmentFailure(result);
    expect(result.steps).toMatchObject([{ action: "click", ok: false }]);
  }, 60_000);

  it("al replanificar después de un paso fallido", async () => {
    const result = await run({ strategist: failing }, brokenStep);
    expectEnvironmentFailure(result);
    expect(result.steps).toMatchObject([{ action: "click", ok: false }]);
  }, 60_000);

  it("al juzgar el resultado", async () => {
    expectEnvironmentFailure(await run({ judge: failing }, [{ action: "goto", url: "/" }], { isFullPlan: true, maxHorizons: 1 }));
  }, 60_000);

  it("al juzgar después de un paso, sin mandar esa falla a reparar", async () => {
    let healed = false;
    const healer = async () => ((healed = true), { steps: [] });
    const steps = Array.from({ length: 4 }, () => ({ action: "goto" as const, url: "/" }));
    expectEnvironmentFailure(await run({ judge: failing, healer }, steps, { maxHealingAttemptsPerStep: 1 }));
    expect(healed).toBe(false);
  }, 60_000);

  it("un error común del planificador sigue saliendo como error", async () => {
    await expect(run({ strategist: async () => { throw new Error("bug interno"); } }, [])).rejects.toThrow("bug interno");
  }, 60_000);
});

describe("validateJudgeVerdict", () => {
  it("deja pasar la falla del proveedor sin repetir la llamada", async () => {
    let calls = 0;
    const call = async () => { calls += 1; return failing(); };
    await expect(validateJudgeVerdict(call)).rejects.toBeInstanceOf(AiProviderError);
    expect(calls).toBe(1);
  });
});

describe("el juez recibe el estado anterior a las acciones del run", () => {
  it("manda la pantalla inicial aunque la app ya haya cambiado", async () => {
    let dossier: JudgeDossier | undefined;
    const judge = async (d: JudgeDossier) => { dossier = d; return verdict("success")(); };
    const result = await run(
      { judge },
      [
        { action: "goto", url: "/" },
        { action: "fill", selector: '[data-testid="note-title-input"]', value: "Nota nueva" },
        { action: "click", selector: '[data-testid="save-note-button"]' },
        { action: "goto", url: "/?volver=1" },
      ],
      { isFullPlan: true, maxHorizons: 1, stepsPerHorizon: 10 },
    );
    expect(result.ok).toBe(true);
    expect(dossier?.currentSnapshot).toContain("/?volver=1");
    expect(dossier?.currentSnapshot).toContain("Nota nueva");
    expect(dossier?.initialSnapshot).toContain("Notas");
    expect(dossier?.initialSnapshot).not.toContain("Nota nueva");
  }, 60_000);
});
