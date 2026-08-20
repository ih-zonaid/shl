import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { logger } from "@/logger";

/**
 * Hosts the vendored ws-scrcpy server as a child process.
 *
 * ws-scrcpy (NetrisTV) is the battle-tested web client for scrcpy: it shows a
 * device-list picker, streams the screen over WebSocket, and injects touch /
 * keyboard input that works on emulators (unlike stock scrcpy's virtual
 * display, whose input events never reach the real UI).
 *
 * Instead of re-implementing that flow, we spawn the vendored server on a
 * dedicated local port and let the Shellular relay reverse-proxy `/emulator*`
 * to it. The result is the complete, proven ws-scrcpy experience served from
 * the same URL the Shellular CLI already advertises.
 */

const CONFIG_FILE_NAME = "ws-scrcpy.config.yaml";

export interface WsScrcpyHostOptions {
	/**
	 * The port ws-scrcpy should listen on. Defaults to a random free port so a
	 * leftover process from a crashed run can never block a new one.
	 */
	port?: number;
}

export class WsScrcpyHost {
	private child: ChildProcess | null = null;
	private configPath: string | null = null;
	private readyResolvers: Array<() => void> = [];
	private rejectResolvers: Array<(err: Error) => void> = [];
	private ready = false;
	private exited = false;

	private readonly requestedPort: number;
	private port = 0;

	constructor(options: WsScrcpyHostOptions = {}) {
		this.requestedPort = options.port ?? 0;
	}

	/** Resolves once the ws-scrcpy server is listening on `this.port`. */
	async whenReady(): Promise<void> {
		if (this.ready) return;
		if (this.exited) {
			throw new Error(
				"ws-scrcpy exited before it was ready. Check the logs above for the reason.",
			);
		}
		await new Promise<void>((resolve, reject) => {
			this.readyResolvers.push(resolve);
			this.rejectResolvers.push(reject);
		});
	}

	/** The base URL of the ws-scrcpy server (no trailing slash). */
	get url(): string {
		return `http://127.0.0.1:${this.port}`;
	}

	/**
	 * Spawn the vendored ws-scrcpy server. Throws if the vendored dist or its
	 * entry point can't be found.
	 */
	async start(): Promise<void> {
		const entry = this.entryPath();
		if (!entry) {
			throw new Error(
				"Vendored ws-scrcpy not found. Rebuild or reinstall the CLI package (`pnpm install`).",
			);
		}

		// Reserve a free port first, then hand it to ws-scrcpy, so a leftover
		// process from a previous (crashed) run can never hold us hostage.
		this.port =
			this.requestedPort > 0
				? this.requestedPort
				: await findFreePort().catch(() => 8090);
		const port = this.port;

		// Write a config pinning ws-scrcpy to our dedicated port and to only
		// track Android devices (no iOS).
		const dir = await mkdtemp(path.join(os.tmpdir(), "shellular-wsscrcpy-"));
		const configPath = path.join(dir, CONFIG_FILE_NAME);
		await writeFile(
			configPath,
			`runGoogTracker: true\nrunApplTracker: false\nserver:\n  - secure: false\n    port: ${port}\n`,
			"utf8",
		);
		this.configPath = configPath;

		const child = spawn(process.execPath, [entry], {
			env: {
				...process.env,
				WS_SCRCPY_CONFIG: configPath,
				// Let the vendored server reach adb through the same adb server.
				ADB_HOST: process.env.ADB_HOST ?? "127.0.0.1",
				ADB_PORT: process.env.ADB_PORT ?? "5037",
			},
			stdio: ["ignore", "pipe", "pipe"],
		});

		// When the child fails, its stderr is where the real reason shows up
		// (e.g. EADDRINUSE). Collect it so we can echo it on a failed start.
		let stderrTail = "";
		const captureStderr = (chunk: Buffer) => {
			stderrTail = (stderrTail + chunk.toString()).slice(-4096);
			logger.debug(`[ws-scrcpy] ${chunk.toString().trimEnd()}`);
		};

		this.child = child;
		child.stdout?.on("data", (chunk: Buffer) => {
			logger.debug(`[ws-scrcpy] ${chunk.toString().trimEnd()}`);
			if (chunk.toString().includes(`:${port}`)) {
				this.markReady();
			}
		});
		child.stderr?.on("data", captureStderr);
		child.on("exit", (code, signal) => {
			logger.warn(
				`[ws-scrcpy] exited (code=${code}, signal=${signal ?? "none"})`,
			);
			const wasReady = this.ready;
			if (code !== 0 && !wasReady && stderrTail) {
				logger.warn(
					`[ws-scrcpy] output before exit:\n${stderrTail.trimEnd()}`,
				);
			}
			this.child = null;
			this.ready = false;
			this.exited = true;
			if (!wasReady) this.rejectWaiters();
		});
		child.on("error", (err) => {
			logger.error("[ws-scrcpy] spawn failed:", err.message);
			this.exited = true;
			this.rejectWaiters();
		});
	}

	private rejectWaiters(): void {
		const rejectors = this.rejectResolvers;
		this.rejectResolvers = [];
		for (const reject of rejectors) {
			reject(
				new Error(
					"ws-scrcpy failed to start. See the [ws-scrcpy] log lines above for the reason.",
				),
			);
		}
	}

	private markReady(): void {
		if (this.ready) return;
		this.ready = true;
		const resolvers = this.readyResolvers;
		this.readyResolvers = [];
		for (const resolve of resolvers) resolve();
	}

	/** Stop the child process and remove its temp config. */
	async stop(): Promise<void> {
		this.child?.kill("SIGTERM");
		this.child = null;
		this.ready = false;
		this.exited = true;
		this.rejectWaiters();
		if (this.configPath) {
			await import("node:fs/promises").then((fs) =>
				fs.rm(path.dirname(this.configPath!), { recursive: true, force: true }),
			).catch(() => undefined);
			this.configPath = null;
		}
	}

	private entryPath(): string | null {
		// In source: packages/cli/src/local/ws-scrcpy-host.ts → two levels up to
		// packages/cli, then into the vendored package via node_modules.
		// In dist: packages/cli/dist/local.js → one level up to packages/cli.
		const here = path.dirname(fileURLToPath(import.meta.url));
		const packageRootCandidates = [
			path.resolve(here, "../../"), // src/local → packages/cli
			path.resolve(here, "../"), // dist → packages/cli
		];
		for (const root of packageRootCandidates) {
			const viaNodeModules = path.resolve(
				root,
				"node_modules/@shellular/ws-scrcpy/index.js",
			);
			if (existsSync(viaNodeModules)) return viaNodeModules;
		}
		// Fall back to the workspace layout (source checkout).
		const workspaceDirect = path.resolve(
			here,
			"../../../ws-scrcpy/index.js", // src/local → packages/cli → packages → ws-scrcpy
		);
		if (existsSync(workspaceDirect)) return workspaceDirect;
		return null;
	}
}

/** Bind an ephemeral server to reserve a free TCP port, then release it. */
function findFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once("error", reject);
		server.listen(0, "127.0.0.1", () => {
			const addr = server.address();
			const port = typeof addr === "object" && addr ? addr.port : 0;
			server.close(() => resolve(port));
		});
	});
}
