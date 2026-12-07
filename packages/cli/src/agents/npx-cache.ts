import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

import { config, npxCommand } from "@/config";
import { logger } from "@/logger";

/**
 * `npx -y <pkg>` re-resolves the package against the npm registry on every
 * launch, which costs 6–15 s before the agent even starts (the agent itself
 * answers `initialize` in ~0.2 s). We install each npx-launched agent once
 * into a persistent prefix and then run its bin directly with node.
 *
 * Until the install finishes (it runs in the background) we fall back to the
 * original `npx` command, so behaviour is never worse than before. To pick up
 * a newer agent release, delete `~/.shellular/agent-pkgs`.
 */
const ROOT = path.join(config.SHELLULAR_DIR, "agent-pkgs");

interface Spawn {
	command: string;
	args: string[];
}

interface NpxLaunch {
	spec: string;
	name: string;
	rest: string[];
}

const installing = new Map<string, Promise<void>>();

function parseNpxLaunch(command: string, args: string[]): NpxLaunch | null {
	if (command !== npxCommand) return null;
	const i = args.findIndex((a) => !a.startsWith("-"));
	if (i === -1) return null;
	const spec = args[i];
	// "@scope/pkg@1.2.3" | "pkg@1.2.3" | "pkg" → bare package name
	const name = spec.replace(/^(@?[^@]+)@.*$/, "$1");
	return { spec, name, rest: args.slice(i + 1) };
}

function prefixFor(name: string): string {
	return path.join(ROOT, name.replace(/[^a-zA-Z0-9._-]/g, "_"));
}

function installedBin(name: string): string | null {
	try {
		const pkgDir = path.join(prefixFor(name), "node_modules", name);
		const pkg = JSON.parse(
			fs.readFileSync(path.join(pkgDir, "package.json"), "utf8"),
		) as { bin?: string | Record<string, string> };
		const bin =
			typeof pkg.bin === "string"
				? pkg.bin
				: (pkg.bin?.[name.split("/").pop() ?? ""] ??
					Object.values(pkg.bin ?? {})[0]);
		if (!bin) return null;
		const file = path.join(pkgDir, bin);
		return fs.existsSync(file) ? file : null;
	} catch {
		return null;
	}
}

function install(launch: NpxLaunch): Promise<void> {
	const existing = installing.get(launch.name);
	if (existing) return existing;
	const prefix = prefixFor(launch.name);
	fs.mkdirSync(prefix, { recursive: true });
	const p = new Promise<void>((resolve) => {
		const child = spawn(
			npxCommand.replace(/npx(\.cmd)?$/, "npm$1"),
			[
				"install",
				"--prefix",
				prefix,
				"--no-audit",
				"--no-fund",
				"--silent",
				launch.spec,
			],
			{ stdio: "ignore", shell: process.platform === "win32" },
		);
		child.on("error", (err) => {
			logger.debug(`agent prefetch failed for ${launch.spec}`, err);
			resolve();
		});
		child.on("exit", (code) => {
			logger.debug(`agent prefetch ${launch.spec} exited ${code}`);
			resolve();
		});
	}).finally(() => installing.delete(launch.name));
	installing.set(launch.name, p);
	return p;
}

/**
 * Swap an `npx -y <pkg> …` launch for `node <installed bin> …` when the package
 * is already installed; otherwise start installing it in the background and
 * return the launch unchanged.
 */
export function resolveSpawn(command: string, args: string[] = []): Spawn {
	const launch = parseNpxLaunch(command, args);
	if (!launch) return { command, args };
	const bin = installedBin(launch.name);
	if (bin) return { command: process.execPath, args: [bin, ...launch.rest] };
	void install(launch);
	return { command, args };
}

/** Start installing an agent's package now so its first launch is already fast. */
export function prefetchAgentPackage(command: string, args: string[] = []) {
	const launch = parseNpxLaunch(command, args);
	if (launch && !installedBin(launch.name)) void install(launch);
}
