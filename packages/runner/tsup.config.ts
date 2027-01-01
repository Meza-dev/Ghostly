import { defineConfig } from "tsup";

export default defineConfig((options) => ({
  entry: ["src/index.ts"],
  format: ["esm"],
  platform: "node",
  target: "node20",
  // En modo watch no se borra dist: la API ya lo está usando.
  clean: !options.watch,
  sourcemap: true,
  dts: true,
  bundle: true,
  splitting: false,
  treeshake: true,
  external: ["playwright"],
}));
