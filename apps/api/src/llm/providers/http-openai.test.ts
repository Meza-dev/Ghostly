import { afterEach, describe, expect, it, vi } from "vitest";
import type { ResolvedLlmConfig } from "../config.js";
import { HttpOpenAiProvider } from "./http-openai.js";

afterEach(() => vi.unstubAllGlobals());

const bodyFor = async (endpoint: string, direct?: boolean): Promise<Record<string, unknown>> => {
  const send = vi.fn(async (_url: string, _init: RequestInit) => new Response(JSON.stringify({ choices: [{ message: { content: "{}" } }] })));
  vi.stubGlobal("fetch", send);
  const provider = new HttpOpenAiProvider({ endpoint, apiKey: "k", model: "m" } as ResolvedLlmConfig);
  await provider.complete({ messages: [{ role: "user", content: "x" }], timeoutMs: 1_000, ...(direct ? { direct } : {}) });
  return JSON.parse(String(send.mock.calls[0]?.[1].body)) as Record<string, unknown>;
};

describe("HttpOpenAiProvider", () => {
  it("apaga el razonamiento solo si se pide y el servicio lo entiende", async () => {
    expect(await bodyFor("https://openrouter.ai/api/v1/chat/completions", true)).toMatchObject({ reasoning: { enabled: false } });
    expect(await bodyFor("https://openrouter.ai/api/v1/chat/completions")).not.toHaveProperty("reasoning");
    expect(await bodyFor("https://api.openai.com/v1/chat/completions", true)).not.toHaveProperty("reasoning");
  });
});
