#!/usr/bin/env node

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
	type HostInfo,
	MsgType,
	type SessionClientJoinedMsg,
} from "@shellular/protocol";
import chalk from "chalk";
import { Command } from "commander";

import { AgentsManager } from "@/agents";
import { config, ensureConfig } from "@/config";
import { connect } from "@/connection";
import { disableEncryption, getKeyBase64, initEncryption } from "@/encryption";
import { initFilesystemHandler } from "@/filesystem";
import { LocalRelay } from "@/local/server";
import { WsScrcpyHost } from "@/local/ws-scrcpy-host";
import { logger } from "@/logger";
import { initPortsHandler } from "@/ports";
import { cleanupProxy, initProxyHandler } from "@/proxy";
import { initBatteryStream, initSysmonHandler } from "@/sysmon";
import { initTerminalHandler } from "@/terminal";

/**
 * LAN-only Shellular host: a single process that serves the app directly.
 *
 * The normal CLI dials out to a regional relay it discovers through the central
 * server. This entry point skips both: it runs the rendezvous itself (see
 * LocalRelay), so nothing leaves your network and no account is involved.
 */

ensureConfig();

interface LocalCliOptions {
	port: string;
	host: string;
	advertise?: string;
	dir: string;
	appDir?: string;
	emulator?: boolean;
	e2ee?: boolean;
}

/**
 * This file lives at `packages/cli/{src,dist}/local.{ts,js}` — three levels
 * above the repo root either way (src/dist is one level under packages/cli,
 * which is one level under packages/, which is one level under the root) — so
 * the app's production build sits at the same relative path whether this is
 * run via tsx from src or as the built dist file.
 */
function defaultAppDir(): string {
	const here = path.dirname(fileURLToPath(import.meta.url));
	return path.resolve(here, "../../../app/platforms/browser/bundle");
}

/** First non-internal IPv4 address — the address a phone on the LAN can reach. */
function detectLanIp(): string {
	for (const addresses of Object.values(os.networkInterfaces())) {
		for (const address of addresses ?? []) {
			if (address.family === "IPv4" && !address.internal) {
				return address.address;
			}
		}
	}
	return "127.0.0.1";
}

/**
 * A stable host id for this machine. The app pairs by hostId (it comes out of
 * the paste code), so it must not change between runs — deriving it from the
 * machine id keeps it stable without persisting anything new. Kept inside the
 * protocol's 7..32 character bound.
 */
function localHostId(): string {
	const cleaned = config.MACHINE_ID.replace(/[^a-zA-Z0-9]/g, "");
	return `local-${cleaned.slice(0, 16) || "host"}`;
}

async function main(): Promise<void> {
	const program = new Command()
		.name("shellular-local")
		.description("LAN-only Shellular host — one process, no relay, no account.")
		.version(config.VERSION)
		.option("--port <port>", "Port to listen on", "8088")
		.option("--host <host>", "Interface to bind", "0.0.0.0")
		.option(
			"--advertise <host>",
			"LAN IP/hostname the app should connect to (auto-detected by default)",
		)
		.option("--dir <path>", "Working directory", os.homedir())
		.option(
			"--app-dir <path>",
			"Serve the app's production build (platform=browser) from this directory. " +
				"Defaults to app/platforms/browser/bundle in this repo, if it exists.",
		)
		.option(
			"--emulator",
			"Enable the Android emulator viewer (https://<host>:<port>/emulator). " +
				"Streams a connected Android emulator to any phone on the LAN.",
		)
		.option(
			"--no-e2ee",
			"Disable end-to-end encryption (LAN-only; skips encrypt/decrypt and base64 on every message)",
		)
		.parse(process.argv);

	const options = program.opts<LocalCliOptions>();

	const port = Number(options.port);
	if (!Number.isInteger(port) || port < 1 || port > 65535) {
		logger.error(chalk.red(`Invalid --port: ${options.port}`));
		process.exit(1);
	}

	const workDir = path.resolve(options.dir);
	const publicHost = options.advertise?.trim() || detectLanIp();

	let appDir: string | undefined = options.appDir
		? path.resolve(options.appDir)
		: defaultAppDir();
	if (appDir && !fs.existsSync(path.join(appDir, "index.html"))) {
		if (options.appDir) {
			logger.error(
				chalk.red(
					`--app-dir ${appDir} doesn't contain a built app (no index.html). Run the app's production build first.`,
				),
			);
			process.exit(1);
		}
		// No explicit --app-dir and the default location isn't built yet — fall
		// back to API-only mode rather than fail; printBanner explains this.
		appDir = undefined;
	}

	const e2ee = options.e2ee !== false;
	if (e2ee) await initEncryption();
	else disableEncryption();

	// When --emulator is used, serve the full, proven ws-scrcpy experience
	// (device-list picker + streaming + touch) via a vendored subprocess that
	// LocalRelay reverse-proxies under /emulator.
	let wsScrcpy: WsScrcpyHost | undefined;
	if (options.emulator) {
		wsScrcpy = new WsScrcpyHost();
		await wsScrcpy.start();
		await wsScrcpy.whenReady();
		logger.log(
			chalk.green(`✓ Emulator server (ws-scrcpy) ready on ${wsScrcpy.url}`),
		);
	}

	const hostId = localHostId();
	const hostInfo: HostInfo = {
		id: hostId,
		username: config.USERNAME,
		hostname: config.HOSTNAME,
		platform: config.PLATFORM,
		dir: workDir,
		machineId: config.MACHINE_ID,
		cliVersion: config.VERSION,
		// Self-update needs a supervisor (PM2); this foreground process has none.
		canSelfUpdate: false,
	};

	const agentsManager = new AgentsManager();
	const pairingCode = `${hostId}:${e2ee ? getKeyBase64() : ""}`;

	const relay = new LocalRelay({
		port,
		bindHost: options.host,
		publicHost,
		appDir,
		pairingCode,
		wsScrcpy,
		onClientJoined: (client) =>
			logger.log(
				chalk.green(
					`✓ App connected — ${client.clientId} (${client.deviceModel})`,
				),
			),
		onClientLeft: (clientId) =>
			logger.log(chalk.yellow(`✗ App disconnected — ${clientId}`)),
	});

	await relay.listen();

	// The host side connects to our own relay over loopback, so the existing
	// Connection (handshake, E2EE, message routing) is reused unchanged.
	const conn = await connect([relay.cliUrl], hostInfo, "local");
	initTerminalHandler(conn, workDir);
	initFilesystemHandler(conn, workDir);
	initSysmonHandler(conn);
	initBatteryStream(conn);
	initProxyHandler(conn);
	initPortsHandler(conn);
	agentsManager.handleConnection(conn);
	conn.on(MsgType.SESSION_CLIENT_JOINED, (msg: SessionClientJoinedMsg) => {
		agentsManager.notifyClient(msg.data.clientId);
	});

	printBanner({
		appUrl: `https://${publicHost}:${port}`,
		pasteCode: pairingCode,
		workDir,
		servingApp: Boolean(appDir),
		emulatorEnabled: Boolean(wsScrcpy),
		e2ee,
	});

	let shuttingDown = false;
	const shutdown = () => {
		if (shuttingDown) return;
		shuttingDown = true;
		logger.log("\nShutting down...");
		cleanupProxy();
		agentsManager.destroy();
		conn.close();
		relay.close();
		process.exit(0);
	};
	process.on("SIGINT", shutdown);
	process.on("SIGTERM", shutdown);
}

function printBanner({
	appUrl,
	pasteCode,
	workDir,
	servingApp,
	emulatorEnabled,
	e2ee,
}: {
	appUrl: string;
	pasteCode: string;
	workDir: string;
	servingApp: boolean;
	emulatorEnabled?: boolean;
	e2ee: boolean;
}) {
	const host = new URL(appUrl).host;
	const line = chalk.gray("─".repeat(52));
	logger.log();
	logger.log(chalk.bold.cyan(`Shellular Local (LAN-only) v${config.VERSION}`));
	logger.log(line);
	logger.log(`${chalk.gray("Working dir:".padEnd(14))}${workDir}`);
	logger.log(`${chalk.gray("Server:".padEnd(14))}${chalk.bold.white(appUrl)}`);
	if (emulatorEnabled) {
		logger.log(
			`${chalk.gray("Emulator:".padEnd(14))}${chalk.bold.white(`${appUrl}/emulator`)}`,
		);
	}
	logger.log(line);
	logger.log();

	if (servingApp) {
		logger.log("On your phone (same Wi-Fi):");
		logger.log(
			`  1. open  ${chalk.bold.white(appUrl)}  in the browser — accept the`,
		);
		logger.log("     certificate warning (self-signed, one-time per device).");
		logger.log(
			`  2. in the app: Settings → Server → Base domain, set it to ${chalk.bold.white(host)}`,
		);
		logger.log("     (one-time; it's remembered after that).");
		logger.log(
			'  3. optionally use "Add to Home Screen" so it opens like an app.',
		);
		logger.log(
			`  4. connect with this code (${chalk.bold("paste")} it — don't scan):`,
		);
	} else {
		logger.log(
			chalk.yellow(
				`No built app found — serving the API only. Build it with\n` +
					`${chalk.gray("  cd app && npx webpack --mode production --env platform=browser --env selfHosted=true")}\n` +
					"then restart, or point an already-running dev server's app at this server.",
			),
		);
		logger.log();
		logger.log("In the Shellular app:");
		logger.log(
			`  1. Settings → Server → Base domain, set it to ${chalk.bold.white(host)}`,
		);
		logger.log(
			`  2. connect with this code (${chalk.bold("paste")} it — don't scan):`,
		);
	}

	logger.log();
	logger.log(`     ${chalk.bold(pasteCode)}`);
	logger.log();
	logger.log(
		chalk.yellow(
			e2ee
				? "⚠  Keep that code private — it contains the end-to-end encryption key."
				: "⚠  E2EE is OFF (--no-e2ee): traffic is plaintext between app and host.",
		),
	);
	logger.log(chalk.gray("Nothing leaves your LAN. Press Ctrl+C to stop.\n"));
}

main().catch((err) => {
	logger.error(chalk.red(err instanceof Error ? err.message : String(err)));
	process.exit(1);
});
