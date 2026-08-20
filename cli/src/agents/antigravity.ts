import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

import type * as acp from "@agentclientprotocol/sdk";
import type { AcpMessage, AiEvent } from "@shellular/protocol";

import { logger } from "@/logger";
import { BUILTIN_AGENT_DESCRIPTORS } from "./agents";
import { ACP } from "./base";
import { UnsupportedCapabilityError } from "./errors";
import type { LoadSessionResult, PromptCallbacks, PromptResult } from "./types";

/**
 * Antigravity has no ACP mode (`agy acp` does not exist), so this class does not
 * speak JSON-RPC to a subprocess like every other agent. Instead it:
 *
 * - lists/reads conversations from `~/.gemini/antigravity-cli`
 * - sends prompts by shelling out to `agy --conversation <id> --print <text>`
 *
 * Consequences worth knowing before editing:
 *
 * - Antigravity owns conversation IDs and offers no way to seed one, so new
 *   sessions cannot be created from Shellular (see `createSession`).
 * - `agy --conversation <unknown-id>` exits 0 and silently starts a *different*
 *   conversation, so the session must be verified on disk before prompting.
 * - `agy` prints nothing to stdout until it exits, so there is no token
 *   streaming yet. The transcript is read once the process closes.
 */
export class Antigravity extends ACP {
	/** Tracks in-flight `agy` processes so prompts can be interrupted. */
	private running = new Map<string, ReturnType<typeof spawn>>();
	/** Cached `history.jsonl` index, invalidated by file mtime. */
	private historyCache: {
		mtimeMs: number;
		entries: Map<string, HistoryEntry>;
	} | null = null;

	static create() {
		return new Antigravity(BUILTIN_AGENT_DESCRIPTORS.antigravity);
	}

	override async init(): Promise<acp.InitializeResponse> {
		const initResult = {
			protocolVersion: 1,
			agentInfo: {
				name: "antigravity",
				version: "1.0.0",
			},
			agentCapabilities: {
				loadSession: true,
				sessionCapabilities: {
					list: true,
				},
			},
		} as unknown as acp.InitializeResponse;
		(this as any).state = "ready";
		(this as any).initResult = initResult;
		return initResult;
	}

	override async listAiSessions(_cwd?: string): Promise<any[]> {
		const brainDir = brainRoot();
		try {
			if (!fs.existsSync(brainDir)) return [];
			const history = this.readHistoryIndex();
			const sessions: any[] = [];
			for (const entry of fs.readdirSync(brainDir, { withFileTypes: true })) {
				if (!entry.isDirectory()) continue;
				const sessionId = entry.name;
				const jsonlPath = transcriptPath(sessionId);
				const meta = history.get(sessionId);

				let title = meta?.display ?? "Antigravity Session";
				let mtime = 0;
				if (fs.existsSync(jsonlPath)) {
					mtime = fs.statSync(jsonlPath).mtimeMs;
					if (!meta) {
						const firstLine = readFirstLine(jsonlPath);
						const parsed = firstLine ? safeJsonParse(firstLine) : undefined;
						if (parsed && typeof parsed.content === "string") {
							title = parsed.content.slice(0, 50);
						}
					}
				} else {
					mtime = fs.statSync(path.join(brainDir, sessionId)).mtimeMs;
				}

				const session = {
					id: sessionId,
					title,
					// Real workspace comes from history.jsonl. Falling back to the
					// daemon's cwd would silently run the prompt in the wrong repo.
					workspacePath: meta?.workspace ?? process.cwd(),
					updatedAt: mtime,
					createdAt: mtime,
				};
				this.setSessionStore(sessionId, {
					session,
					messages: this.getMessages(sessionId),
				});
				sessions.push(session);
			}
			return sessions.sort((a, b) => b.updatedAt - a.updatedAt);
		} catch (err) {
			logger.warn("Antigravity: failed to list sessions", err);
			return [];
		}
	}

	override async listAiSessionsPage(cwd?: string, _cursor?: string) {
		const sessions = await this.listAiSessions(cwd);
		return { sessions, nextCursor: undefined };
	}

	/**
	 * Not supported: `agy` assigns conversation IDs itself and has no flag to
	 * seed one. Any ID minted here would be silently ignored, and the prompt
	 * would land in an unrelated conversation the app can never find again.
	 */
	override async createSession(): Promise<never> {
		throw new UnsupportedCapabilityError(
			this.id,
			"session/new (Antigravity sessions must be started with `agy`, then resumed here)",
		);
	}

	override async loadSession(
		params: acp.LoadSessionRequest,
		_clientId?: string,
	): Promise<LoadSessionResult> {
		const sessionId = params.sessionId;
		const messages = this.parseHistory(sessionId);
		this.rememberSession(sessionId, params.cwd, messages);
		return {
			response: { sessionId } as unknown as acp.LoadSessionResponse,
			messages,
			updates: [],
		};
	}

	override snapshotSession(
		params: acp.LoadSessionRequest,
		_clientId?: string,
	): LoadSessionResult {
		const sessionId = params.sessionId;
		const messages = this.parseHistory(sessionId);
		this.rememberSession(sessionId, params.cwd, messages);
		return {
			response: { sessionId } as unknown as acp.LoadSessionResponse,
			messages,
			updates: [],
		};
	}

	override async prompt(
		params: acp.PromptRequest,
		callbacks: PromptCallbacks = {},
		_clientId?: string,
	): Promise<PromptResult> {
		const sessionId = params.sessionId;
		const text = promptText(params.prompt);

		const fail = (message: string): never => {
			callbacks.onEvent?.({
				type: "error",
				properties: { sessionId, error: message },
			});
			throw new Error(message);
		};

		if (!text.trim()) fail("Antigravity: cannot send an empty prompt");

		// `agy --conversation <unknown-id>` exits 0 and quietly starts a brand new
		// conversation, so an unknown ID must be rejected here or the reply is lost.
		if (!fs.existsSync(path.join(brainRoot(), sessionId))) {
			fail(`Antigravity: conversation "${sessionId}" was not found on disk`);
		}

		const cwd = this.resolveCwd(sessionId);
		const previous = this.parseHistory(sessionId);

		const args = [
			"--conversation",
			sessionId,
			// Print mode is non-interactive: without this, any tool call blocks on a
			// permission prompt nobody can answer until --print-timeout (5m) expires.
			"--dangerously-skip-permissions",
			"--print",
			text,
		];

		let stderr = "";
		const proc = spawn("agy", args, {
			cwd,
			stdio: ["ignore", "ignore", "pipe"],
		});
		this.running.set(sessionId, proc);
		proc.stderr?.on("data", (chunk: Buffer) => {
			stderr += chunk.toString("utf8");
			if (stderr.length > 20_000) stderr = stderr.slice(-20_000);
		});

		try {
			const { code, signal, error } = await new Promise<{
				code: number | null;
				signal: NodeJS.Signals | null;
				error?: Error;
			}>((resolve) => {
				proc.on("error", (err) =>
					resolve({ code: null, signal: null, error: err }),
				);
				proc.on("close", (code, signal) => resolve({ code, signal }));
			});

			if (error) fail(`Antigravity: failed to run \`agy\`: ${error.message}`);
			if (signal) {
				// Interrupted by the user; the transcript still holds partial output.
				const messages = this.finishTurn(sessionId, previous, callbacks, {
					stopReason: "cancelled",
				});
				return {
					response: { stopReason: "cancelled" } as acp.PromptResponse,
					messages,
				};
			}
			if (code !== 0) {
				fail(
					`Antigravity: \`agy\` exited with code ${code}${
						stderr.trim() ? `: ${stderr.trim()}` : ""
					}`,
				);
			}

			// The final transcript line can land a moment after the process closes.
			const updated = await this.waitForNewSteps(sessionId, previous.length);
			if (updated.length <= previous.length) {
				fail(
					`Antigravity: \`agy\` finished without writing a reply${
						stderr.trim() ? `: ${stderr.trim()}` : ""
					}`,
				);
			}

			const messages = this.finishTurn(sessionId, previous, callbacks, {
				stopReason: "end_turn",
				updated,
			});
			return {
				response: { stopReason: "end_turn" } as acp.PromptResponse,
				messages,
			};
		} finally {
			this.running.delete(sessionId);
		}
	}

	/** The base implementation needs a live ACP connection, which never exists here. */
	override async interrupt(params: acp.CancelNotification) {
		this.running.get(params.sessionId)?.kill("SIGTERM");
	}

	override destroy() {
		for (const proc of this.running.values()) proc.kill("SIGTERM");
		this.running.clear();
		super.destroy();
	}

	// ─── internals ────────────────────────────────────────────────────────────

	/**
	 * Emit the assistant messages produced by this turn, then the end event, and
	 * refresh the stored session.
	 */
	private finishTurn(
		sessionId: string,
		previous: AcpMessage[],
		callbacks: PromptCallbacks,
		options: { stopReason: string; updated?: AcpMessage[] },
	): AcpMessage[] {
		const updated = options.updated ?? this.parseHistory(sessionId);
		for (const message of updated.slice(previous.length)) {
			if (message.role !== "assistant") continue;
			callbacks.onEvent?.(messageEvent(sessionId, message));
		}
		callbacks.onEvent?.({
			type: options.stopReason === "cancelled" ? "cancelled" : "end",
			properties: { sessionId, stopReason: options.stopReason },
		});

		const existing = this.getSession(sessionId);
		this.setSessionStore(sessionId, {
			session: {
				...(existing ?? {
					id: sessionId,
					createdAt: Date.now(),
					workspacePath: this.resolveCwd(sessionId),
				}),
				updatedAt: Date.now(),
			},
			messages: updated,
		});
		return updated;
	}

	/**
	 * Poll briefly for transcript lines written around process exit. Returns as
	 * soon as the transcript grows, or after a short grace period.
	 */
	private async waitForNewSteps(
		sessionId: string,
		previousCount: number,
	): Promise<AcpMessage[]> {
		let messages = this.parseHistory(sessionId);
		const deadline = Date.now() + 2_000;
		while (messages.length <= previousCount && Date.now() < deadline) {
			await new Promise((resolve) => setTimeout(resolve, 100));
			messages = this.parseHistory(sessionId);
		}
		return messages;
	}

	private resolveCwd(sessionId: string): string {
		const stored = this.getSession(sessionId)?.workspacePath;
		if (stored && fs.existsSync(stored)) return stored;
		const fromHistory = this.readHistoryIndex().get(sessionId)?.workspace;
		if (fromHistory && fs.existsSync(fromHistory)) return fromHistory;
		return process.cwd();
	}

	private rememberSession(
		sessionId: string,
		cwd: string | undefined,
		messages: AcpMessage[],
	) {
		const existing = this.getSession(sessionId);
		const meta = this.readHistoryIndex().get(sessionId);
		const workspacePath =
			meta?.workspace ?? existing?.workspacePath ?? (cwd || process.cwd());
		this.setSessionStore(sessionId, {
			session: {
				id: sessionId,
				title: existing?.title ?? meta?.display,
				createdAt: existing?.createdAt ?? Date.now(),
				updatedAt: Date.now(),
				workspacePath,
			},
			messages,
		});
	}

	/**
	 * `history.jsonl` is the only live source mapping a conversation to its
	 * workspace and original prompt. Lines without a conversationId are skipped.
	 */
	private readHistoryIndex(): Map<string, HistoryEntry> {
		const file = path.join(configRoot(), "history.jsonl");
		let mtimeMs: number;
		try {
			mtimeMs = fs.statSync(file).mtimeMs;
		} catch {
			return new Map();
		}
		if (this.historyCache?.mtimeMs === mtimeMs)
			return this.historyCache.entries;

		const entries = new Map<string, HistoryEntry>();
		try {
			for (const line of fs.readFileSync(file, "utf8").split("\n")) {
				if (!line) continue;
				const parsed = safeJsonParse(line);
				const id = parsed?.conversationId;
				if (typeof id !== "string" || !id) continue;
				const previous = entries.get(id);
				const timestamp =
					typeof parsed.timestamp === "number" ? parsed.timestamp : 0;
				entries.set(id, {
					workspace:
						typeof parsed.workspace === "string"
							? parsed.workspace
							: previous?.workspace,
					// Keep the first prompt as the title; later ones are follow-ups.
					display: previous?.display ?? textOrUndefined(parsed.display),
					timestamp: previous?.timestamp ?? timestamp,
				});
			}
		} catch (err) {
			logger.warn("Antigravity: failed to read history.jsonl", err);
			return new Map();
		}

		this.historyCache = { mtimeMs, entries };
		return entries;
	}

	private parseHistory(sessionId: string): AcpMessage[] {
		const jsonlPath = transcriptPath(sessionId);
		const messages: AcpMessage[] = [];
		if (!fs.existsSync(jsonlPath)) return messages;

		let contents: string;
		try {
			contents = fs.readFileSync(jsonlPath, "utf8");
		} catch (err) {
			logger.warn(`Antigravity: failed to read transcript ${sessionId}`, err);
			return messages;
		}

		let msgId = 0;
		for (const line of contents.split("\n")) {
			if (!line) continue;
			const parsed = safeJsonParse(line);
			if (!parsed) continue;
			if (parsed.type === "USER_INPUT") {
				messages.push({
					id: `msg-${msgId++}`,
					role: "user",
					parts: [{ type: "text", text: parsed.content ?? "" }],
					timestamp: timestampMs(parsed.created_at),
				});
			} else if (parsed.type === "PLANNER_RESPONSE") {
				const text = parsed.content;
				if (typeof text === "string" && text) {
					messages.push({
						id: `msg-${msgId++}`,
						role: "assistant",
						parts: [{ type: "text", text }],
						timestamp: timestampMs(parsed.created_at),
					});
				}
			}
		}
		return messages;
	}
}

interface HistoryEntry {
	workspace?: string;
	display?: string;
	timestamp: number;
}

/**
 * Must match the shape produced by `AcpTranscript.messageEvent`: the client
 * routes on `sessionId` and renders `text`/`message`.
 */
function messageEvent(sessionId: string, message: AcpMessage): AiEvent {
	return {
		type: "message",
		properties: {
			id: message.id,
			role: message.role,
			text: message.parts
				.filter((part) => part.type === "text")
				.map((part) => ("text" in part ? part.text : ""))
				.join(""),
			timestamp: message.timestamp ?? Date.now(),
			sessionId,
			message,
		},
	};
}

function configRoot(): string {
	const fromEnv = process.env.ANTIGRAVITY_CONFIG_DIR;
	if (fromEnv?.trim()) return path.resolve(fromEnv.trim());
	return path.resolve(os.homedir(), ".gemini/antigravity-cli");
}

function brainRoot(): string {
	return path.join(configRoot(), "brain");
}

function transcriptPath(sessionId: string): string {
	return path.join(
		brainRoot(),
		sessionId,
		".system_generated",
		"logs",
		"transcript.jsonl",
	);
}

function promptText(prompt: acp.PromptRequest["prompt"]): string {
	if (typeof prompt === "string") return prompt;
	if (!Array.isArray(prompt)) return "";
	return prompt
		.map((block: any) =>
			block?.type === "text" && typeof block.text === "string"
				? block.text
				: "",
		)
		.join("");
}

function readFirstLine(file: string): string | undefined {
	let fd: number | undefined;
	try {
		fd = fs.openSync(file, "r");
		const buffer = Buffer.alloc(1024);
		const bytesRead = fs.readSync(fd, buffer, 0, 1024, 0);
		if (bytesRead <= 0) return undefined;
		return buffer.toString("utf8", 0, bytesRead).split("\n")[0];
	} catch {
		return undefined;
	} finally {
		if (fd !== undefined) fs.closeSync(fd);
	}
}

function safeJsonParse(line: string): any | undefined {
	try {
		return JSON.parse(line);
	} catch {
		return undefined;
	}
}

function textOrUndefined(value: unknown): string | undefined {
	return typeof value === "string" && value ? value : undefined;
}

function timestampMs(value: unknown): number {
	if (typeof value !== "string") return Date.now();
	const parsed = Date.parse(value);
	return Number.isFinite(parsed) ? parsed : Date.now();
}
