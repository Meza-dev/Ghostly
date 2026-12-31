import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, expect, it, vi } from "vitest";

const dir = mkdtempSync(join(tmpdir(), "core-recipes-"));
const prisma = new PrismaClient({ datasources: { db: { url: `file:${join(dir, "test.db")}` } } });
vi.mock("../lib/prisma.js", () => ({ prisma }));
const { deleteCoreRecipe, getCoreRecipe, saveCoreRecipe } = await import("./core-recipes.js");
const { getAssistMemory, invalidateAssistMemory, upsertAssistMemory } = await import("./runs.js");

const key = { userId: "u1", project: "p1", baseUrl: "http://app.test", goal: "Agregar a Zoe" };
const recipe = { version: 1 as const, steps: [{ do: "fill" as const, target: { name: "Name" }, value: "Zoe" }], expect: [], look: [] };
const old = [{ action: "click" as const, selector: "#a" }];

beforeAll(async () => {
  // La tabla real, tal como la crean las migraciones.
  await prisma.$executeRawUnsafe('CREATE TABLE "users" ("id" TEXT PRIMARY KEY)');
  await prisma.$executeRawUnsafe("INSERT INTO users (id) VALUES ('u1'), ('u2')");
  const name = readdirSync("prisma/migrations").find((d) => d.endsWith("_assist_memory")) as string;
  const sql = readFileSync(join("prisma/migrations", name, "migration.sql"), "utf8").replace(/^--.*$/gm, "");
  for (const statement of sql.split(";")) if (statement.trim()) await prisma.$executeRawUnsafe(statement);
});
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(dir, { recursive: true, force: true });
});

it("guarda, reemplaza y lee la receta de ese usuario y objetivo", async () => {
  await saveCoreRecipe(key, recipe);
  await saveCoreRecipe(key, { ...recipe, expect: [{ kind: "added", values: ["Zoe"] }] });
  expect(await getCoreRecipe(key)).toMatchObject({ steps: recipe.steps, expect: [{ values: ["Zoe"] }] });
  expect(await getCoreRecipe({ ...key, userId: "u2" })).toBeUndefined();
  expect(await getCoreRecipe({ ...key, goal: "Otro" })).toBeUndefined();
  expect(await prisma.assistMemory.count()).toBe(1);
});

it("no lee, pisa ni borra la memoria del motor anterior, ni al revés", async () => {
  await upsertAssistMemory({ ...key, steps: old });
  await saveCoreRecipe(key, recipe);
  expect(await getAssistMemory(key)).toEqual(old);
  await deleteCoreRecipe(key);
  expect(await getCoreRecipe(key)).toBeUndefined();
  expect(await getAssistMemory(key)).toEqual(old);
  await saveCoreRecipe(key, recipe);
  await invalidateAssistMemory(key);
  expect(await getCoreRecipe(key)).toEqual(recipe);
});

it("un objetivo escrito con la marca interna no se mezcla con las recetas", async () => {
  const typed = { ...key, goal: `core-v3:${key.goal}` };
  await saveCoreRecipe(key, recipe);
  await upsertAssistMemory({ ...typed, steps: old });
  await invalidateAssistMemory(typed);
  expect(await getCoreRecipe(key)).toEqual(recipe);
});

it("ignora una receta alterada en la base", async () => {
  await saveCoreRecipe(key, recipe);
  await prisma.assistMemory.updateMany({ data: { stepsJson: JSON.stringify({ ...recipe, steps: [{ ...recipe.steps[0], value: "x@evil.test" }] }) } });
  expect(await getCoreRecipe(key)).toBeUndefined();
  await prisma.assistMemory.updateMany({ data: { stepsJson: "{roto" } });
  expect(await getCoreRecipe(key)).toBeUndefined();
});
