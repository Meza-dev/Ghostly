import { Hono } from "hono";
import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  config: {
    artifactsDir: "/media",
    assistCore: "v2" as "v2" | "v3",
    assist: { enabled: true, llmTimeoutMs: 1000, maxGoalChars: 2000 },
    assistV2: { enabled: true, chunkSize: 3, maxLoopMs: 1000, maxHorizons: 1, stepsPerHorizon: 1, memoryMode: "runtime" },
  },
  runCoreFlow: vi.fn(),
  runAssistedFlow: vi.fn(),
  runFlow: vi.fn(),
  captureRecon: vi.fn(),
  aiReady: vi.fn(() => true),
  finalizeRun: vi.fn(async () => undefined),
  upsertAssistMemory: vi.fn(async () => undefined),
  getCoreRecipe: vi.fn(),
  saveCoreRecipe: vi.fn(async () => undefined),
  deleteCoreRecipe: vi.fn(async () => undefined),
}));
const result = { ok: true, verdict: "success", steps: [], durationMs: 1, startedAt: "", finishedAt: "", assistEvents: [] };

vi.mock("../llm/client.js", async (importOriginal) => ({ ...(await importOriginal<typeof import("../llm/client.js")>()), isLlmProviderConfigured: mocks.aiReady }));
vi.mock("../config.js", () => ({ loadConfig: () => mocks.config }));
vi.mock("../middleware/auth.js", () => ({
  authMiddleware: async (c: { set: (k: string, v: unknown) => void }, next: () => Promise<void>) => {
    c.set("user", { id: "u1" });
    await next();
  },
}));
vi.mock("../store/projects.js", () => ({ projectExistsForUser: async () => true }));
vi.mock("../store/runs.js", () => ({
  appendRunEvent: async () => undefined,
  createRunningRun: async () => undefined,
  finalizeRun: mocks.finalizeRun,
  getAssistMemory: async () => null,
  getAllRuns: async () => [],
  getRun: async () => null,
  invalidateAssistMemory: async () => undefined,
  upsertAssistMemory: mocks.upsertAssistMemory,
}));
vi.mock("../store/core-recipes.js", () => ({
  getCoreRecipe: mocks.getCoreRecipe, saveCoreRecipe: mocks.saveCoreRecipe, deleteCoreRecipe: mocks.deleteCoreRecipe,
}));
vi.mock("@ghostly-io/runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@ghostly-io/runner")>()),
  runCoreFlow: mocks.runCoreFlow,
  runAssistedFlow: mocks.runAssistedFlow,
  runFlow: mocks.runFlow,
  captureRecon: mocks.captureRecon,
}));

const { runRouter } = await import("./run.js");
const { planRouter } = await import("./plan.js");

beforeEach(() => {
  vi.clearAllMocks();
  mocks.runCoreFlow.mockResolvedValue(result);
  mocks.aiReady.mockReturnValue(true);
  mocks.getCoreRecipe.mockResolvedValue(undefined);
  mocks.runAssistedFlow.mockResolvedValue(result);
  mocks.runFlow.mockResolvedValue(result);
});

async function start(assist: Record<string, unknown> = {}, model = "m") {
  const goal = "agregar un cliente";
  const response = await new Hono().route("/v1", runRouter).request("/v1/run", {
    method: "POST",
    body: JSON.stringify({
      baseUrl: "http://app.test", project: "p1", steps: [{ action: "goto", url: "/" }],
      assisted: { goal, model, generatedAt: new Date().toISOString(), promptVersion: "x" },
      assist: { v2: true, goal, ...assist },
    }),
  });
  expect(response.status).toBe(202);
  await vi.waitFor(() => expect(mocks.finalizeRun).toHaveBeenCalled());
}

it("con ASSIST_CORE=v2 vuelve al motor anterior", async () => {
  mocks.config.assistCore = "v2";
  await start();
  expect(mocks.runAssistedFlow).toHaveBeenCalledOnce();
  expect(mocks.runCoreFlow).not.toHaveBeenCalled();
});

it("usa el núcleo nuevo y no toca la memoria guardada", async () => {
  mocks.config.assistCore = "v3";
  await start();
  expect(mocks.runCoreFlow.mock.calls[0]?.[0]).toMatchObject({ assist: { goal: "agregar un cliente" } });
  expect(mocks.runAssistedFlow).not.toHaveBeenCalled();
  expect(mocks.upsertAssistMemory).not.toHaveBeenCalled();
});

it("un plan escrito va al núcleo nuevo con sus pasos, sin usar ni guardar corridas", async () => {
  mocks.config.assistCore = "v3";
  mocks.runCoreFlow.mockResolvedValue({ ...result, recipe });
  await start({ isFullPlan: true, memoryMode: "adaptive" });
  expect(mocks.runAssistedFlow).not.toHaveBeenCalled();
  expect(mocks.runCoreFlow.mock.calls[0]?.[0]).toMatchObject({ steps: [{ action: "goto", url: "/" }], assist: { isFullPlan: true } });
  expect(mocks.runCoreFlow.mock.calls[0]?.[1].ask).toBeTypeOf("function");
  expect(mocks.getCoreRecipe).not.toHaveBeenCalled();
  expect(mocks.saveCoreRecipe).not.toHaveBeenCalled();
});

it("un plan escrito corre sin IA si se pide o si no hay ninguna configurada", async () => {
  mocks.config.assistCore = "v3";
  await start({ isFullPlan: true, ai: false });
  mocks.finalizeRun.mockClear();
  mocks.aiReady.mockReturnValue(false);
  await start({ isFullPlan: true });
  expect(mocks.runCoreFlow.mock.calls.map((c) => c[1].ask)).toEqual([undefined, undefined]);
});

it("con ASSIST_CORE=v2 un plan escrito vuelve al motor anterior", async () => {
  mocks.config.assistCore = "v2";
  await start({ isFullPlan: true });
  expect(mocks.runAssistedFlow).toHaveBeenCalledOnce();
});

it("con el motor anterior, un plan que llega por MCP no usa la IA si no se la pidieron", async () => {
  mocks.config.assistCore = "v2";
  await start({ isFullPlan: true }, "ghostly-mcp");
  expect([mocks.runFlow.mock.calls.length, mocks.runAssistedFlow.mock.calls.length]).toEqual([1, 0]);
  mocks.finalizeRun.mockClear();
  await start({ isFullPlan: true, ai: true }, "ghostly-mcp");
  expect([mocks.runFlow.mock.calls.length, mocks.runAssistedFlow.mock.calls.length]).toEqual([1, 1]);
});

it("con el núcleo nuevo, pedir el plan no abre la app ni consulta a la IA", async () => {
  mocks.config.assistCore = "v3";
  const app = new Hono<{ Variables: { user: { id: string } } }>();
  app.use("*", async (c, next) => {
    c.set("user", { id: "u1" });
    await next();
  });
  const response = await app.route("/v1", planRouter).request("/v1/plan", {
    method: "POST", body: JSON.stringify({ project: "p1", baseUrl: "http://app.test", goal: "g", mode: "v2" }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ ok: true, draft: { steps: [{ action: "snapshot" }] } });
  expect(mocks.captureRecon).not.toHaveBeenCalled();
});

const recipe = { version: 1, steps: [{ do: "press", key: "Enter" }], expect: [], look: [] };
it("repite lo guardado y guarda la corrida aprobada", async () => {
  mocks.config.assistCore = "v3";
  mocks.getCoreRecipe.mockResolvedValue(recipe);
  mocks.runCoreFlow.mockResolvedValue({ ...result, recipe });
  await start({ memoryMode: "adaptive" });
  expect(mocks.runCoreFlow.mock.calls[0]?.[2]).toMatchObject({ recipe });
  expect(mocks.saveCoreRecipe).toHaveBeenCalledWith(expect.objectContaining({ userId: "u1", project: "p1", goal: "agregar un cliente" }), recipe);
});

it("con la memoria apagada no lee ni guarda", async () => {
  mocks.config.assistCore = "v3";
  mocks.runCoreFlow.mockResolvedValue({ ...result, recipe });
  await start({ memoryMode: "off" });
  expect(mocks.getCoreRecipe).not.toHaveBeenCalled();
  expect(mocks.saveCoreRecipe).not.toHaveBeenCalled();
});

it.each([
  ["fail-app-bug", 0], ["inconclusive-environment", 0], ["fail-agent-lost", 1],
])("al repetir con resultado %s borra lo guardado %i veces", async (verdict, times) => {
  mocks.config.assistCore = "v3";
  mocks.getCoreRecipe.mockResolvedValue(recipe);
  mocks.runCoreFlow.mockResolvedValue({ ...result, ok: false, verdict });
  await start({ memoryMode: "adaptive" });
  expect(mocks.deleteCoreRecipe).toHaveBeenCalledTimes(times);
});

it("una corrida que se cae antes de empezar guarda el motivo", async () => {
  mocks.config.assistCore = "v3";
  mocks.runCoreFlow.mockRejectedValue(new Error("browser missing\nlong help"));
  await start({ isFullPlan: true });
  expect(mocks.finalizeRun).toHaveBeenCalledWith(expect.objectContaining({ status: "fail", verdict: "inconclusive-environment", verdictReason: "browser missing" }));
});

it("sin IA, un plan escrito también corre con el asistido apagado y con el motor anterior", async () => {
  mocks.config.assistCore = "v3";
  mocks.config.assistV2.enabled = false;
  try {
    await start({ isFullPlan: true });
    expect(mocks.runCoreFlow.mock.calls[0]?.[1].ask).toBeUndefined();
  } finally {
    mocks.config.assistV2.enabled = true;
  }
  mocks.config.assistCore = "v2";
  mocks.finalizeRun.mockClear();
  await start({ isFullPlan: true, ai: false });
  expect(mocks.runAssistedFlow).not.toHaveBeenCalled();
  expect(mocks.runFlow).toHaveBeenCalledOnce();
});
