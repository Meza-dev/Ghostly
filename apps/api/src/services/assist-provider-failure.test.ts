import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AiProviderError, redactOrTruncateText } from "@ghostly-io/runner";
import { msg } from "../i18n/pick.js";
import { completeJson } from "../llm/client.js";
import { LlmError } from "../llm/errors.js";
import { createHealer, createJudge, createStrategist } from "./assist-orchestrator.js";

vi.mock("../llm/client.js", () => ({ completeJson: vi.fn() }));
const complete = vi.mocked(completeJson);

const snapshot = { url: "https://example.test/", title: "x", capturedAt: "", treeMarkdown: "- button \"Guardar\"", nodeCount: 1, pageErrors: [] };
const base = { goal: "Guardar", baseUrl: "https://example.test", snapshot, history: [] };
const options = { llmTimeoutMs: 1_000, chunkSize: 3, lang: "es" as const };
const strategist = () => createStrategist(options)({ ...base, maxSteps: 3 });
const healer = () => createHealer(options)({ ...base, failedStep: { action: "click", selector: "#x" }, error: "timeout" });
const judge = () =>
  createJudge(options)({ goal: "Guardar", reason: "victory-candidate", recentActions: [], currentSnapshot: "", snapshotDiff: "", pageErrors: [], deterministicChecks: [] });

/** Avanza el reloj hasta que termine la espera entre intentos. */
async function settle<T>(promise: Promise<T>): Promise<PromiseSettledResult<T>> {
  const settled = Promise.allSettled([promise]);
  await vi.runAllTimersAsync();
  return (await settled)[0];
}

beforeEach(() => { vi.useFakeTimers(); complete.mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe("falla del proveedor de IA", () => {
  it.each([["estratega", strategist], ["reparador", healer], ["juez", judge]] as const)(
    "%s: reintenta una vez y después informa la falla",
    async (_name, call) => {
      complete.mockRejectedValue(new LlmError('HTTP 402: {"error":"cuenta 123"}', 502, "http"));
      const result = await settle<unknown>(call());
      expect(result.status).toBe("rejected");
      const reason = (result as PromiseRejectedResult).reason;
      expect(reason).toBeInstanceOf(AiProviderError);
      expect(reason.message).toContain("HTTP 402");
      expect(reason.message).not.toContain("cuenta 123");
      expect(complete).toHaveBeenCalledTimes(2);
    },
  );

  it("sigue normal si el segundo intento responde", async () => {
    complete.mockRejectedValueOnce(new LlmError("HTTP 503: x", 502, "http"));
    complete.mockResolvedValueOnce({ steps: [{ action: "click", selector: 'button:has-text("Guardar")' }], hasMore: false });
    const result = await settle(strategist());
    expect(result).toMatchObject({ status: "fulfilled", value: { steps: [{ step: { action: "click" } }] } });
  });

  it("informa el tiempo agotado", async () => {
    complete.mockRejectedValue(new LlmError("Timeout", 504, "http"));
    const result = await settle(strategist());
    expect((result as PromiseRejectedResult).reason.message).toMatch(/tiempo/i);
  });

  it.each(["en", "es"] as const)("el mensaje llega entero al usuario en %s", (lang) => {
    for (const text of [msg("assist.aiTimeout", lang), msg("assist.aiUnavailable", lang, { detail: "HTTP 402" })]) {
      expect(redactOrTruncateText(text)).toBe(text);
    }
  });

  it("una respuesta que no es JSON no cuenta como falla de conexión", async () => {
    complete.mockRejectedValue(new SyntaxError("Unexpected token"));
    expect(await settle(strategist())).toMatchObject({ status: "fulfilled" });
    expect(await settle(healer())).toMatchObject({ status: "fulfilled", value: { steps: [] } });
    expect(await settle(judge())).toMatchObject({ status: "fulfilled", value: { verdict: "inconclusive" } });
  });
});
