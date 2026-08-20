import { defineConfig } from "tsup";

export default defineConfig({
	entry: ["src/main.ts", "src/local.ts"],
	format: ["cjs", "esm"], // Build for commonJS and ESmodules
	dts: true, // Generate declaration file (.d.ts)
	splitting: false,
	sourcemap: false,
	clean: true,
});
