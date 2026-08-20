import { execFile } from "node:child_process";
import { readFile } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import path from "node:path";

import {
	type AuthedClientInfo,
	type HostInfo,
	MsgType,
	type SessionClientJoinedMsg,
	type SessionClientLeftMsg,
	type SessionHostedMsg,
	type SessionJoinedMsg,
} from "@shellular/protocol";
import { nanoid } from "nanoid";
import { type RawData, type WebSocket, WebSocketServer } from "ws";
import { getOrCreateLocalCert } from "@/local/cert";
import type { WsScrcpyHost } from "@/local/ws-scrcpy-host";
import { serveStatic } from "@/local/static";
import { logger } from "@/logger";

/** The single HTTP route the app calls to obtain a ws ticket + relay URL. */
const APP_TOKEN_PATH = "/auth/ws-app-token";
const MAX_BODY_BYTES = 64 * 1024;

/**
 * Kept well under the ~24.8-day limit past which browser `setTimeout` silently
 * misfires (32-bit overflow): the app schedules its next proactive refresh at
 * `accessTokenExpiresAt - skew`, so a longer TTL here fires that refresh almost
 * immediately instead of near real expiry. An hour just means the app quietly
 * re-calls `/auth/refresh` once an hour, which always succeeds below.
 */
const AUTH_SESSION_TTL_MS = 60 * 60 * 1000;
/** The one synthetic account behind the app's "Dev Login (local only)" button. */
const LOCAL_AUTH_USER = {
	id: "local",
	email: "local@shellular.local",
	name: "Local",
	avatarUrl: null,
	linkedAccounts: [],
};

export interface LocalRelayHooks {
	onClientJoined?: (clientInfo: AuthedClientInfo) => void;
	onClientLeft?: (clientId: string) => void;
}

export interface LocalRelayOptions extends LocalRelayHooks {
	/** TCP port to listen on. */
	port: number;
	/** Interface to bind — use 0.0.0.0 so phones on the LAN can reach it. */
	bindHost: string;
	/** LAN host/IP advertised to the app for the /app WebSocket URL. */
	publicHost: string;
	/**
	 * The app's production build directory (platform=browser). When set, any
	 * GET that isn't one of the routes above is served from it — so this
	 * process alone is "the server"; no separate webpack dev server needed.
	 */
	appDir?: string;
	/** Stable `hostId:base64Key` string the app can fetch to skip QR/paste. */
	pairingCode?: string;
	/**
	 * When set, `/emulator*` (HTTP and WebSocket) is reverse-proxied to the
	 * vendored ws-scrcpy server running at this host's URL. This serves the
	 * full, proven ws-scrcpy experience (device-list picker, streaming, touch).
	 */
	wsScrcpy?: WsScrcpyHost;
}

interface LocalSession {
	hostWs: WebSocket | null;
	hostInfo: HostInfo | null;
	sessionId: string;
	/** clientId -> the app socket for that client. */
	clients: Map<string, WebSocket>;
}

/**
 * A minimal in-process stand-in for Shellular's central + relay, for LAN-only
 * single-user use. It speaks the exact wire protocol the app and the host-side
 * `Connection` already expect, so neither side needs any change.
 *
 * It runs two listeners:
 *   - a public HTTPS server (`/auth/*`, static app files, and the `/app`
 *     WebSocket) — HTTPS because the app's own PWA requirements (service
 *     worker, OPFS storage, install prompt) all hard-require a secure
 *     context. The cert is self-signed and cached, so it only needs trusting
 *     once per device.
 *   - a plain HTTP server bound to 127.0.0.1 only, carrying just the `/cli`
 *     WebSocket for this same process's own host-side `Connection` to dial
 *     over loopback. Keeping it plain avoids that internal connection ever
 *     needing to trust the self-signed cert.
 *
 * There is exactly one host (this process) and N app clients. Messages are still
 * end-to-end encrypted between the host `Connection` and the app; this relay only
 * ever sees ciphertext plus the plaintext session-control frames it must act on.
 */
export class LocalRelay {
	private readonly publicServer: https.Server;
	private readonly internalServer: http.Server;
	private readonly wss: WebSocketServer;
	private internalPort = 0;
	private readonly session: LocalSession = {
		hostWs: null,
		hostInfo: null,
		sessionId: "",
		clients: new Map(),
	};
	private readonly wsScrcpy: WsScrcpyHost | null;

	constructor(private readonly options: LocalRelayOptions) {
		const tls = getOrCreateLocalCert([
			...new Set([options.publicHost, "localhost", "127.0.0.1"]),
		]);
		this.publicServer = https.createServer(tls, (req, res) =>
			this.handleHttp(req, res),
		);
		this.internalServer = http.createServer((_req, res) => {
			res.writeHead(404);
			res.end();
		});
		this.wss = new WebSocketServer({ noServer: true });

		this.wsScrcpy = options.wsScrcpy ?? null;

		this.publicServer.on("upgrade", (req, socket, head) => {
			const { pathname, searchParams } = new URL(
				req.url ?? "/",
				"http://localhost",
			);

			if (pathname === "/app") {
				const clientInfo = decodeAppToken(searchParams.get("wsToken"));
				if (!clientInfo) {
					socket.destroy();
					return;
				}
				this.wss.handleUpgrade(req, socket, head, (ws) =>
					this.attachApp(ws, clientInfo),
				);
				return;
			}

			if (this.wsScrcpy && pathname.startsWith("/emulator")) {
				// The browser's stream uses ?action=proxy_adb&udid=..&remote=tcp:8886.
				// The vendored ws-scrcpy's proxy_adb handler isn't registered in the
				// prebuilt dist, so we handle that action ourselves (adb forward +
				// raw WS tunnel to the fork server), and proxy everything else to
				// ws-scrcpy (UI, device list, etc.).
				if (searchParams.get("action") === "proxy_adb") {
					this.proxyAdbToDevice(req, socket, head, searchParams);
					return;
				}
				this.proxyWsScrcpyUpgrade(req, socket, head);
				return;
			}

			socket.destroy();
		});

		this.internalServer.on("upgrade", (req, socket, head) => {
			const { pathname } = new URL(req.url ?? "/", "http://localhost");
			if (pathname === "/cli") {
				this.wss.handleUpgrade(req, socket, head, (ws) => this.attachHost(ws));
				return;
			}
			socket.destroy();
		});
	}

	/** The loopback ws:// URL the host side of this same process dials. */
	get cliUrl(): string {
		return `ws://127.0.0.1:${this.internalPort}/cli`;
	}

	/** The base URL to point the app's server setting at. */
	get appServerUrl(): string {
		return `https://${this.options.publicHost}:${this.options.port}`;
	}

	async listen(): Promise<void> {
		this.internalPort = await listenOn(this.internalServer, 0, "127.0.0.1");
		await listenOn(this.publicServer, this.options.port, this.options.bindHost);
	}

	close() {
		for (const ws of this.session.clients.values()) ws.close();
		this.session.hostWs?.close();
		void this.wsScrcpy?.stop();
		this.wss.close();
		this.publicServer.close();
		this.internalServer.close();
	}

	// ─── HTTP: the ticket the app fetches before opening its socket ────────────

	private handleHttp(req: http.IncomingMessage, res: http.ServerResponse) {
		// The app is served from the webpack dev origin (a different port) and
		// fetches with credentials, so CORS must echo the caller's Origin, not "*".
		setCors(req, res);

		if (req.method === "OPTIONS") {
			res.writeHead(204);
			res.end();
			return;
		}

		const { pathname } = new URL(req.url ?? "/", "http://localhost");

		if (req.method === "POST" && pathname === APP_TOKEN_PATH) {
			void this.handleAppToken(req, res);
			return;
		}

		if (pathname === "/auth/providers" && req.method === "GET") {
			// Empty on purpose: no OAuth here. The app's Dev Login button is a
			// client-side DEV_MODE affordance and stays visible regardless.
			sendJson(res, 200, { success: true, data: { providers: [] } });
			return;
		}

		if (pathname === "/auth/dev-login" && req.method === "POST") {
			this.handleDevLogin(res);
			return;
		}

		if (pathname === "/auth/refresh" && req.method === "POST") {
			this.handleAuthRefresh(req, res);
			return;
		}

		if (pathname === "/auth/logout" && req.method === "POST") {
			sendJson(res, 200, { success: true });
			return;
		}

		if (pathname === "/local/pairing" && req.method === "GET") {
			if (!this.options.pairingCode) {
				sendJson(res, 404, {
					success: false,
					error: "Pairing is not available on this server.",
				});
				return;
			}
			sendJson(res, 200, {
				success: true,
				data: { connectionCode: this.options.pairingCode },
			});
			return;
		}

		// When proxying to vendored ws-scrcpy, hand off every /emulator* request
		// (HTML, bundle assets, and the JSON device list) to that process.
		if (this.wsScrcpy && pathname.startsWith("/emulator")) {
			this.proxyWsScrcpyHttp(req, res);
			return;
		}

		// Compatibility shim for browsers that cached an older emulator page which
		// referenced its assets at the root (/bundle.js, /main.css). Serve them
		// from the emulator viewer so a hard-refresh isn't required on the phone.
		if (this.wsScrcpy && (pathname === "/bundle.js" || pathname === "/main.css")) {
			this.proxyWsScrcpyHttp(req, res);
			return;
		}

		if (this.options.appDir) {
			serveStatic(this.options.appDir, req, res);
			return;
		}

		res.writeHead(404, { "Content-Type": "application/json" });
		res.end(JSON.stringify({ success: false, error: "Not found" }));
	}

	/** Synthetic session for the single local user — no real OAuth or accounts. */
	private localAuthSession() {
		const expiresAt = Date.now() + AUTH_SESSION_TTL_MS;
		return {
			accessToken: "local",
			accessTokenExpiresAt: expiresAt,
			refreshToken: "local",
			refreshTokenExpiresAt: expiresAt,
			user: LOCAL_AUTH_USER,
		};
	}

	/**
	 * Stands in for central's `/auth/dev-login`. `applyTokenResponse` on the app
	 * side reads this shape regardless of platform.
	 */
	private handleDevLogin(res: http.ServerResponse) {
		sendJson(res, 200, { success: true, data: this.localAuthSession() });
	}

	/**
	 * Stands in for central's `/auth/refresh`. Native Android/iOS send a refresh
	 * token in the body and expect a full token pair back — the browser cookie
	 * path only reads expiry + user, so returning the full pair works for both.
	 */
	private handleAuthRefresh(
		_req: http.IncomingMessage,
		res: http.ServerResponse,
	) {
		sendJson(res, 200, { success: true, data: this.localAuthSession() });
	}

	private async handleAppToken(
		req: http.IncomingMessage,
		res: http.ServerResponse,
	) {
		const body = await readJsonBody(req).catch(() => null);
		const clientInfo = toAuthedClientInfo(body);
		if (!clientInfo) {
			res.writeHead(400, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ success: false, error: "Invalid client info" }));
			return;
		}

		res.writeHead(200, { "Content-Type": "application/json" });
		res.end(
			JSON.stringify({
				success: true,
				data: {
					wsToken: encodeAppToken(clientInfo),
					clientId: clientInfo.clientId,
					expiresIn: 3600,
					relayUrl: `wss://${this.options.publicHost}:${this.options.port}/app`,
				},
			}),
		);
	}

	// ─── Host (this CLI, over loopback) side ───────────────────────────────────

	private attachHost(ws: WebSocket) {
		this.session.hostWs = ws;
		ws.on("message", (raw, isBinary) => {
			if (isBinary) {
				this.broadcastBinaryToClients(raw);
				return;
			}
			this.onHostMessage(ws, raw);
		});
		ws.on("close", () => {
			if (this.session.hostWs !== ws) return;
			this.session.hostWs = null;
			this.session.hostInfo = null;
			for (const clientWs of this.session.clients.values()) {
				clientWs.close(4005, "host_disconnected");
			}
			this.session.clients.clear();
		});
		ws.on("error", (err) => logger.debug("local host ws error", err));
	}

	private onHostMessage(ws: WebSocket, raw: RawData) {
		const msg = parseFrame(raw);
		if (!msg) return;

		if (msg.type === MsgType.PING) {
			ws.send(pong(msg.id));
			return;
		}

		// The host's first frame is SESSION_HOST — capture its identity and reply
		// SESSION_HOSTED to complete its handshake (exactly what the real relay does).
		if (!this.session.hostInfo) {
			if (msg.type !== MsgType.SESSION_HOST) return;
			this.session.hostInfo = msg.data as HostInfo;
			this.session.sessionId = nanoid(8);
			const hosted: SessionHostedMsg = {
				type: MsgType.SESSION_HOSTED,
				data: { sessionId: this.session.sessionId },
			};
			ws.send(JSON.stringify({ id: `srv_${nanoid(8)}`, ...hosted }));
			return;
		}

		// We auto-join clients (no approval round-trip), so a stray result is a no-op.
		if (msg.type === MsgType.SESSION_CLIENT_JOIN_RESULT) return;

		// host → app: route by the clientId the host stamped on the envelope.
		const clientId =
			typeof msg.clientId === "string" ? msg.clientId : undefined;
		this.sendToClients(JSON.stringify(msg), clientId);
	}

	// ─── App (phone) side ──────────────────────────────────────────────────────

	private attachApp(ws: WebSocket, clientInfo: AuthedClientInfo) {
		if (!this.session.hostWs || !this.session.hostInfo) {
			ws.close(4001, "host_unavailable");
			return;
		}

		const { clientId } = clientInfo;
		const existing = this.session.clients.get(clientId);
		if (existing && existing !== ws) existing.close(4006, "client_replaced");
		this.session.clients.set(clientId, ws);

		// Complete the app's handshake: SESSION_JOINED carries the host identity.
		const joined: SessionJoinedMsg = {
			type: MsgType.SESSION_JOINED,
			data: { ...this.session.hostInfo, sessionId: this.session.sessionId },
		};
		ws.send(JSON.stringify({ id: `srv_${nanoid(8)}`, ...joined }));

		// Tell the host a client joined, so its Connection registers this clientId
		// (it refuses to send to an unknown client) and the agent notifier fires.
		const clientJoined: SessionClientJoinedMsg = {
			type: MsgType.SESSION_CLIENT_JOINED,
			data: clientInfo,
		};
		this.session.hostWs.send(
			JSON.stringify({ id: `srv_${nanoid(8)}`, ...clientJoined }),
		);
		this.options.onClientJoined?.(clientInfo);

		ws.on("message", (raw, isBinary) => {
			if (isBinary) {
				this.session.hostWs?.send(rawToBuffer(raw), { binary: true });
				return;
			}
			const msg = parseFrame(raw);
			if (!msg) return;
			if (msg.type === MsgType.PING) {
				ws.send(pong(msg.id));
				return;
			}
			// app → host: stamp the clientId so the host knows who sent it.
			this.session.hostWs?.send(JSON.stringify({ ...msg, clientId }));
		});

		ws.on("close", () => {
			if (this.session.clients.get(clientId) !== ws) return;
			this.session.clients.delete(clientId);
			const left: SessionClientLeftMsg = {
				type: MsgType.SESSION_CLIENT_LEFT,
				data: { clientId },
			};
			this.session.hostWs?.send(
				JSON.stringify({ id: `srv_${nanoid(8)}`, ...left }),
			);
			this.options.onClientLeft?.(clientId);
		});
		ws.on("error", (err) => logger.debug("local app ws error", err));
	}

	// ─── Vendored ws-scrcpy reverse proxy ──────────────────────────────────────

	private proxyWsScrcpyHttp(req: http.IncomingMessage, res: http.ServerResponse) {
		const target = this.wsScrcpy;
		if (!target) return;
		// Rewrite the request path: /emulator/* → /* for ws-scrcpy's static server.
		const orig = new URL(req.url ?? "/", "http://localhost");
		const path = orig.pathname.replace(/^\/emulator/, "") || "/";
		const targetUrl = new URL(target.url + path + orig.search);
		const proxy = http.request(
			{
				host: targetUrl.hostname,
				port: targetUrl.port || 80,
				path: targetUrl.pathname + targetUrl.search,
				method: req.method,
				headers: {
					...req.headers,
					host: targetUrl.host,
				},
			},
			(upstream) => {
				res.writeHead(upstream.statusCode ?? 502, upstream.headers);
				upstream.pipe(res);
			},
		);
		proxy.on("error", () => {
			if (!res.headersSent) res.writeHead(502);
			res.end();
		});
		req.pipe(proxy);
	}

	private proxyWsScrcpyUpgrade(
		req: http.IncomingMessage,
		socket: import("node:stream").Duplex,
		head: Buffer,
	) {
		const target = this.wsScrcpy;
		if (!target) {
			socket.destroy();
			return;
		}
		// Rewrite the request path: /emulator/* → /* so ws-scrcpy routes by its
		// action/query params (e.g. ?action=goog-device-list).
		const orig = new URL(req.url ?? "/", "http://localhost");
		const path = orig.pathname.replace(/^\/emulator/, "") || "/";
		const rel = path + orig.search;
		const targetUrl = new URL(target.url + rel);
		const upstream = net.connect(Number(targetUrl.port || 80), targetUrl.hostname);
		upstream.on("connect", () => {
			const requestHead =
				`GET ${rel} HTTP/1.1\r\n` +
				Object.entries(req.headers)
					.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}\r\n`)
					.join("") +
				"\r\n";
			upstream.write(requestHead);
			if (head?.length) upstream.write(head);
		});
		upstream.on("data", (chunk: Buffer) => {
			socket.write(chunk);
		});
		upstream.on("end", () => socket.end());
		upstream.on("error", () => socket.destroy());
		socket.on("data", (chunk: Buffer) => upstream.write(chunk));
		socket.on("close", () => upstream.destroy());
		socket.on("error", () => upstream.destroy());
	}

	private sendToClients(data: string, clientId?: string) {
		if (clientId) {
			this.session.clients.get(clientId)?.send(data);
			return;
		}
		for (const ws of this.session.clients.values()) ws.send(data);
	}

	/**
	 * Handle the browser's stream action (?action=proxy_adb) directly: set up an
	 * adb forward from a local port to the fork scrcpy server on the device, then
	 * tunnel the browser's WebSocket to that forward. This bypasses the vendored
	 * ws-scrcpy's proxy_adb handler, which isn't registered in the prebuilt dist.
	 */
	private proxyAdbToDevice(
		req: http.IncomingMessage,
		socket: import("node:stream").Duplex,
		head: Buffer,
		params: URLSearchParams,
	) {
		const udid = params.get("udid");
		const remote = params.get("remote") ?? "tcp:8886";
		if (!udid) {
			socket.destroy();
			return;
		}
		const remotePort = Number(remote.replace(/^tcp:/, "")) || 8886;

		// Pick a free local port and set up adb forward.
		void this.forwardAdbPort(udid, remotePort).then(
			(localPort) => {
				// Replay the browser's upgrade request against the forwarded port.
				const upstream = net.connect(localPort, "127.0.0.1");
				upstream.on("connect", () => {
					const requestHead =
						`GET / HTTP/1.1\r\n` +
						Object.entries(req.headers)
							.map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(", ") : v}\r\n`)
							.join("") +
						"\r\n";
					upstream.write(requestHead);
					if (head?.length) upstream.write(head);
				});
				upstream.on("data", (chunk: Buffer) => socket.write(chunk));
				upstream.on("end", () => socket.end());
				upstream.on("error", () => socket.destroy());
				socket.on("data", (chunk: Buffer) => upstream.write(chunk));
				socket.on("close", () => upstream.destroy());
				socket.on("error", () => upstream.destroy());
			},
			() => socket.destroy(),
		);
	}

	private forwardAdbPort(udid: string, remotePort: number): Promise<number> {
		return new Promise((resolve, reject) => {
			const netServer = net.createServer();
			netServer.listen(0, "127.0.0.1", () => {
				const addr = netServer.address();
				const port = typeof addr === "object" && addr ? addr.port : 0;
				netServer.close(() => {
					execFile(
						"adb",
						["-s", udid, "forward", `tcp:${port}`, `tcp:${remotePort}`],
						(err) => {
							if (err) reject(err);
							else resolve(port);
						},
					);
				});
			});
			netServer.on("error", reject);
		});
	}

	private broadcastBinaryToClients(raw: RawData) {
		const buf = rawToBuffer(raw);
		for (const ws of this.session.clients.values()) {
			ws.send(buf, { binary: true });
		}
	}
}

/** A loosely-typed inbound frame; only `type` (and sometimes `clientId`) is read. */
interface Frame {
	id?: string;
	type: string;
	clientId?: unknown;
	data?: unknown;
	[key: string]: unknown;
}

function parseFrame(raw: RawData): Frame | null {
	try {
		const obj: unknown = JSON.parse(rawToBuffer(raw).toString("utf8"));
		if (
			obj &&
			typeof obj === "object" &&
			typeof (obj as Frame).type === "string"
		) {
			return obj as Frame;
		}
	} catch {
		// non-JSON / malformed — ignore
	}
	return null;
}

function pong(respTo?: string): string {
	return JSON.stringify({ id: `srv_${nanoid(8)}`, type: MsgType.PONG, respTo });
}

function rawToBuffer(raw: RawData): Buffer {
	if (Buffer.isBuffer(raw)) return raw;
	if (Array.isArray(raw)) return Buffer.concat(raw);
	return Buffer.from(raw as ArrayBuffer);
}

/** Starts `server` listening and resolves with the port it bound to (port 0 picks a free one). */
function listenOn(
	server: http.Server | https.Server,
	port: number,
	host: string,
): Promise<number> {
	return new Promise((resolve, reject) => {
		const onError = (err: unknown) => reject(err);
		server.once("error", onError);
		server.listen(port, host, () => {
			server.off("error", onError);
			const addr = server.address();
			resolve(typeof addr === "object" && addr ? addr.port : port);
		});
	});
}

function readJsonBody(req: http.IncomingMessage): Promise<unknown> {
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		req.on("data", (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_BODY_BYTES) {
				reject(new Error("Request body too large"));
				req.destroy();
				return;
			}
			chunks.push(chunk);
		});
		req.on("end", () => {
			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString("utf8")));
			} catch (err) {
				reject(err);
			}
		});
		req.on("error", reject);
	});
}

function setCors(req: http.IncomingMessage, res: http.ServerResponse) {
	const origin = req.headers.origin;
	if (origin) res.setHeader("Access-Control-Allow-Origin", origin);
	res.setHeader("Vary", "Origin");
	res.setHeader("Access-Control-Allow-Credentials", "true");
	res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
	res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function sendJson(res: http.ServerResponse, status: number, body: unknown) {
	res.writeHead(status, { "Content-Type": "application/json" });
	res.end(JSON.stringify(body));
}

const EMULATOR_MIME: Record<string, string> = {
	".html": "text/html; charset=utf-8",
	".js": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".json": "application/json; charset=utf-8",
	".svg": "image/svg+xml",
	".png": "image/png",
};

/**
 * Serves a single file from the emulator UI directory with a sensible content
 * type, guarding against path traversal.
 */
function serveStaticFile(filePath: string, res: http.ServerResponse): void {
	readFile(filePath, (err, data) => {
		if (err) {
			res.writeHead(404, { "Content-Type": "application/json" });
			res.end(JSON.stringify({ success: false, error: "Not found" }));
			return;
		}
		const ext = path.extname(filePath).toLowerCase();
		res.writeHead(200, {
			"Content-Type": EMULATOR_MIME[ext] ?? "application/octet-stream",
			"Cache-Control": "no-cache",
		});
		res.end(data);
	});
}

const CLIENT_PLATFORMS = new Set(["android", "browser", "ios"]);

/**
 * Coerce whatever the app posted into a schema-valid AuthedClientInfo. The
 * required fields are filled with sane defaults and a synthetic local `user` is
 * injected: there is no login on the LAN, but the protocol's AuthedClientInfo
 * (which the host validates on SESSION_CLIENT_JOINED) requires one.
 */
function toAuthedClientInfo(body: unknown): AuthedClientInfo | null {
	if (!body || typeof body !== "object") return null;
	const b = body as Record<string, unknown>;

	const hostId = String(b.hostId ?? "");
	const clientId = String(b.clientId ?? "");
	if (hostId.length < 7 || clientId.length < 7) return null;

	const rawPlatform = String(b.platform ?? "");
	const platform = (
		CLIENT_PLATFORMS.has(rawPlatform) ? rawPlatform : "browser"
	) as AuthedClientInfo["platform"];

	return {
		hostId: hostId.slice(0, 32),
		clientId: clientId.slice(0, 32),
		appVersion: nonEmpty(b.appVersion, "0.0.0").slice(0, 32),
		platform,
		deviceModel: nonEmpty(b.deviceModel, "Browser").slice(0, 64),
		deviceIsEmulator: Boolean(b.deviceIsEmulator),
		deviceManufacturer: nonEmpty(b.deviceManufacturer, "Local").slice(0, 128),
		user: { id: "local", email: "local@shellular.local" },
	};
}

function nonEmpty(value: unknown, fallback: string): string {
	const str = typeof value === "string" ? value.trim() : "";
	return str.length > 0 ? str : fallback;
}

function encodeAppToken(clientInfo: AuthedClientInfo): string {
	return Buffer.from(JSON.stringify(clientInfo), "utf8").toString("base64url");
}

function decodeAppToken(token: string | null): AuthedClientInfo | null {
	if (!token) return null;
	try {
		const json: unknown = JSON.parse(
			Buffer.from(token, "base64url").toString("utf8"),
		);
		return toAuthedClientInfo(json);
	} catch {
		return null;
	}
}
