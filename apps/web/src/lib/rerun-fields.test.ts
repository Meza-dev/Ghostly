import { describe, expect, it } from "vitest";
import { hasHiddenValue, ranOnCoreV3 } from "./rerun-fields";

describe("repetir una corrida del núcleo v3", () => {
  it("reconoce el motor por el cierre de la corrida", () => {
    expect(ranOnCoreV3([{ type: "run_end", payload: { ok: true, engine: "v3" } }])).toBe(true);
    expect(ranOnCoreV3([{ type: "run_end", payload: { ok: true } }])).toBe(false);
    expect(ranOnCoreV3([])).toBe(false);
  });
  it("detecta que falta la contraseña porque se guardó tapada", () => {
    expect(hasHiddenValue('Sign in with password "[REDACTED]" and open Reports')).toBe(true);
    expect(hasHiddenValue("Open Reports")).toBe(false);
  });
});
