import { afterEach, expect, it, vi } from "vitest";
import { loadConfig } from "./config.js";

afterEach(() => vi.unstubAllEnvs());

it.each([["", "v3"], ["v3", "v3"], [" V2 ", "v2"]])("ASSIST_CORE=%j usa el motor %s", (value, core) => {
  vi.stubEnv("ASSIST_CORE", value);
  expect(loadConfig().assistCore).toBe(core);
});
