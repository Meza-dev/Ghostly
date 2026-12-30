import { afterEach, describe, expect, it, vi } from "vitest";
import { completeJson, invalidateLlmProviderCache } from "./client.js";
import { LlmError } from "./errors.js";

const messages = [{ role: "user" as const, content: "hola" }];

afterEach(() => { vi.unstubAllEnvs(); invalidateLlmProviderCache(); });

describe("completeJson", () => {
  it("avisa cuando el proveedor elegido no está disponible", async () => {
    vi.stubEnv("ASSIST_LLM_PROVIDER", "cursor-cli");
    vi.stubEnv("CURSOR_AGENT_BIN", "/no/existe/agent");
    vi.stubEnv("ASSIST_CLI_BIN", "");
    vi.stubEnv("CURSOR_API_KEY", "");
    await expect(completeJson(messages, { timeoutMs: 1_000 })).rejects.toBeInstanceOf(LlmError);
  });

  it("sin proveedor configurado sigue devolviendo un objeto vacío", async () => {
    vi.stubEnv("ASSIST_LLM_PROVIDER", "http");
    for (const name of ["ASSIST_LLM_API_URL", "LLM_BASE_URL", "ASSIST_LLM_API_KEY", "OPENAI_API_KEY"]) vi.stubEnv(name, "");
    await expect(completeJson(messages, { timeoutMs: 1_000 })).resolves.toEqual({});
  });
});
