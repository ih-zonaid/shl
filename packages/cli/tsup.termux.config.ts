import { defineConfig } from "tsup";

/**
 * Termux (Android aarch64) build.
 *
 * Bundles every pure-JS dependency — including the workspace packages, which
 * can't be resolved from npm on the device — into a single local.js. The only
 * things left external are modules that either ship native code or load it at
 * runtime, so the on-device install is just `npm install node-pty`.
 */
const nativeExternals = [
	"node-pty",
	"better-sqlite3",
	"@ff-labs/fff-node",
	// ws optional native accelerators
	"bufferutil",
	"utf-8-validate",
];

export default defineConfig({
	entry: ["src/local.ts"],
	outDir: "dist-termux",
	format: ["esm"],
	platform: "node",
	target: "node22",
	splitting: false,
	sourcemap: false,
	clean: true,
	dts: false,
	// Bundled CJS dependencies call `require()` (e.g. require("events")), which
	// ESM can't serve natively. Define a real `require` up front so esbuild's
	// dynamic-require helper can resolve them.
	banner: {
		js: [
			'import { createRequire as __termuxCreateRequire } from "node:module";',
			"const require = __termuxCreateRequire(import.meta.url);",
		].join("\n"),
	},
	external: nativeExternals,
	// Bundle everything *except* the native/runtime-loaded packages above.
	noExternal: [
		new RegExp(
			`^(?!(?:${nativeExternals
				.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
				.join("|")})(?:/|$)).*`,
		),
	],
});
