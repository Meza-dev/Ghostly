// Makes the starting data of the Directus exam. Usage: node directus-seed.mjs <folder where "npm i directus@11 sqlite3" was run>
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

const home = process.argv[2];
const dir = join(home, "seed");
mkdirSync(dir);
const env = {
  ...process.env, DB_CLIENT: "sqlite3", DB_FILENAME: "./data.db", SECRET: "local-exam-only-secret-0123456789abcdef", ADMIN_EMAIL: "demo@example.com",
  ADMIN_PASSWORD: "demo-pass-1", ADMIN_TOKEN: "local-exam-only", TELEMETRY: "false", HOST: "127.0.0.1", PORT: "18055",
};
const program = join(home, "node_modules/.bin/directus");
if (spawnSync(program, ["bootstrap"], { cwd: dir, env, stdio: "inherit" }).status !== 0) process.exit(1);
const server = spawn(program, ["start"], { cwd: dir, env, stdio: "inherit" });
const api = async (method, path, body) => {
  const res = await fetch(`http://127.0.0.1:18055${path}`, { method, headers: { authorization: "Bearer local-exam-only", "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
  return res;
};
while (!(await fetch("http://127.0.0.1:18055/server/ping").catch(() => undefined))?.ok) await new Promise((r) => setTimeout(r, 300));

const id = { field: "id", type: "integer", meta: { hidden: true, interface: "input", readonly: true }, schema: { is_primary_key: true, has_auto_increment: true } };
const text = (field, required = false) => ({ field, type: "string", meta: { interface: "input", required }, schema: { is_nullable: !required } });
const long = (field) => ({ field, type: "text", meta: { interface: "input-multiline" }, schema: {} });
const collection = (name, fields, show) => api("POST", "/collections", { collection: name, meta: { display_template: `{{${show}}}` }, schema: {}, fields: [id, ...fields] });
await collection("authors", [text("name", true), text("country")], "name");
await collection("books", [
  text("title", true), long("summary"), { field: "pages", type: "integer", meta: { interface: "input" }, schema: {} },
  { field: "in_print", type: "boolean", meta: { interface: "boolean", special: ["cast-boolean"] }, schema: { default_value: true } },
  { field: "genre", type: "string", meta: { interface: "select-dropdown", options: { choices: ["Novel", "Poetry", "Essay"].map((v) => ({ text: v, value: v.toLowerCase() })) } }, schema: {} },
  { field: "author", type: "integer", meta: { interface: "select-dropdown-m2o", display: "related-values", special: ["m2o"] }, schema: {} },
], "title");
await api("POST", "/relations", { collection: "books", field: "author", related_collection: "authors", schema: { on_delete: "SET NULL" } });
await collection("events", [text("name", true), { field: "day", type: "date", meta: { interface: "datetime" }, schema: {} }, text("city"), long("notes")], "name");
await api("POST", "/items/authors", [{ name: "Alice Moreno", country: "Chile" }, { name: "Bruno Katz", country: "Austria" }, { name: "Carla Vidal", country: "Peru" }]);
await api("POST", "/items/books", [
  { title: "The Glass River", summary: "A family crosses a frozen country.", pages: 320, in_print: true, genre: "novel", author: 1 },
  { title: "Salt and Stone", summary: "Poems about the coast.", pages: 96, in_print: true, genre: "poetry", author: 3 },
  { title: "Small Machines", summary: "On the tools we keep at home.", pages: 210, in_print: false, genre: "essay", author: 2 },
  { title: "Winter Letters", pages: 180, in_print: true, genre: "novel" },
]);
await api("POST", "/items/events", [
  { name: "Spring fair", day: "2027-09-25", city: "Rosario", notes: "Bring the big sign." },
  { name: "Reading night", day: "2027-05-14", city: "Mendoza", notes: "Starts at eight." },
  { name: "Poetry workshop", day: "2027-07-02", city: "Salta" },
]);
server.kill("SIGTERM");
