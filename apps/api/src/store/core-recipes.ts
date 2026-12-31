import crypto from "node:crypto";
import { readRecipe, type Recipe } from "@ghostly-io/runner";
import { prisma } from "../lib/prisma.js";

type Key = { userId: string; project: string; baseUrl: string; goal: string };

/**
 * Corridas aprobadas del núcleo v3, para repetirlas sin volver a planear.
 * Usan la misma tabla que la memoria del motor anterior, con el proyecto
 * marcado: ninguno de los dos lee, pisa ni borra lo del otro. Se marca el
 * proyecto y no el objetivo porque su identificador no lo escribe el usuario.
 */
const mark = ({ userId, project, baseUrl, goal }: Key) => ({ userId, project: `core-v3:${project}`, baseUrl, goal });

export async function getCoreRecipe(key: Key): Promise<Recipe | undefined> {
  const where = { userId_project_baseUrl_goal: mark(key) };
  const found = await prisma.assistMemory.findUnique({ where });
  if (!found) return undefined;
  await prisma.assistMemory.update({ where, data: { hits: { increment: 1 } } }).catch(() => undefined);
  try {
    return readRecipe(JSON.parse(found.stepsJson), key.goal);
  } catch {
    return undefined;
  }
}

export async function saveCoreRecipe(key: Key, recipe: Recipe): Promise<void> {
  const stepsJson = JSON.stringify(recipe);
  await prisma.assistMemory.upsert({
    where: { userId_project_baseUrl_goal: mark(key) },
    create: { id: crypto.randomUUID(), ...mark(key), stepsJson },
    update: { stepsJson },
  });
}

export async function deleteCoreRecipe(key: Key): Promise<void> {
  await prisma.assistMemory.deleteMany({ where: mark(key) });
}
