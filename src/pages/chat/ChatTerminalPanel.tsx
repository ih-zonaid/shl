import "tabs/terminal/style.scss";
import "@xterm/xterm/css/xterm.css";
import { pushPage, toToTab } from "App";
import dialog from "bridge/dialog";
import AppMenu from "components/AppMenu";
import EmptyState from "components/EmptyState";
import actionStack from "lib/actionStack";
import { textifyEmoji } from "lib/emoji";
import TerminalTextview from "pages/terminal-textview";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useShellular } from "state";
import { getHostInfo } from "state/connection";
import {
	closeTerminal,
	type ProcessInfo,
	type RemoteTerminalInfo,
} from "state/terminals";
import TerminalContainer from "tabs/terminal/TerminalContainer";
import TerminalToolbar from "tabs/terminal/TerminalToolbar";

function storageKey(hostId: string, chatKey: string): string {
	return `chat_terminals_${hostId}_${chatKey}`;
}

function loadSessionIds(hostId: string, chatKey: string): string[] {
	try {
		const raw = localStorage.getItem(storageKey(hostId, chatKey));
		if (!raw) return [];
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed)
			? parsed.filter((x) => typeof x === "string")
			: [];
	} catch {
		return [];
	}
}

export default function ChatTerminalPanel({
	open,
	onClose,
	projectPath,
	chatKey,
}: {
	open: boolean;
	onClose: () => void;
	projectPath: string;
	/**
	 * Stable id of the chat this panel belongs to (chatTabId). Each chat gets
	 * its OWN set of terminal sessions even when two chats share the same
	 * project folder. Falls back to projectPath when absent.
	 */
	chatKey?: string;
}) {
	const {
		connectionStatus,
		createTerminal,
		setActiveTerminalId,
		getXterm,
		activeTerminals,
		terminalNames,
		terminalProcesses,
		renameTerminal,
	} = useShellular();
	const hostId = getHostInfo()?.id ?? null;
	const [mounted, setMounted] = useState(open);
	const [creating, setCreating] = useState(false);
	const [showPasteView, setShowPasteView] = useState(false);

	// Scope this panel's terminals to the chat (chatTabId), not just the
	// folder, so a chat doesn't inherit another chat's terminal sessions.
	const scopeKey = chatKey ?? projectPath;

	// Per-chat session registry. Kept in state + localStorage so terminals
	// from this chat survive closing the drawer and app restarts.
	const [sessionIds, setSessionIds] = useState<string[]>(() =>
		hostId ? loadSessionIds(hostId, scopeKey) : [],
	);

	// Keep the registry pruned to ids that still exist on the host (killed from
	// elsewhere, host restart, etc.).
	useEffect(() => {
		if (!hostId) return;
		const live = new Set(activeTerminals.map((t) => t.terminalId));
		const filtered = sessionIds.filter((id) => live.has(id));
		if (filtered.length !== sessionIds.length) {
			setSessionIds(filtered);
		}
	}, [activeTerminals, hostId, sessionIds]);

	useEffect(() => {
		if (!hostId) return;
		try {
			if (sessionIds.length > 0) {
				localStorage.setItem(
					storageKey(hostId, scopeKey),
					JSON.stringify(sessionIds),
				);
			} else {
				localStorage.removeItem(storageKey(hostId, scopeKey));
			}
		} catch {}
	}, [hostId, scopeKey, sessionIds]);

	const sessions = useMemo(
		() =>
			sessionIds
				.map((id) => activeTerminals.find((t) => t.terminalId === id))
				.filter((t): t is RemoteTerminalInfo => Boolean(t)),
		[activeTerminals, sessionIds],
	);

	const activeId = sessionIds[0] ?? null;

	useEffect(() => {
		if (!open || connectionStatus !== "connected") return;
		if (activeId) {
			setActiveTerminalId(activeId);
		}
	}, [activeId, connectionStatus, open, setActiveTerminalId]);

	useEffect(() => {
		if (!open || !activeId) return;
		requestAnimationFrame(() => {
			getXterm(activeId)?.focus();
		});
	}, [activeId, getXterm, open]);

	useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		const timer = window.setTimeout(() => setMounted(false), 220);
		return () => window.clearTimeout(timer);
	}, [open]);

	const switchTo = useCallback((id: string) => {
		setSessionIds((prev) => [id, ...prev.filter((other) => other !== id)]);
	}, []);

	const handleCreate = useCallback(async () => {
		if (connectionStatus !== "connected") return;
		setCreating(true);
		const id = await createTerminal({ cwd: projectPath });
		setCreating(false);
		if (!id) return;
		setSessionIds((prev) => [id, ...prev.filter((other) => other !== id)]);
	}, [connectionStatus, createTerminal, projectPath]);

	const handleRename = useCallback(async () => {
		if (!activeId) return;
		const currentName = activeId ? terminalNames[activeId] || "" : "";
		const result = await dialog.textInput(
			"Enter a name for this terminal",
			currentName,
			"Rename Terminal",
		);
		if (result !== null) {
			renameTerminal(activeId, result);
		}
	}, [activeId, renameTerminal, terminalNames]);

	const handleKill = useCallback(
		async (id: string) => {
			const confirmed = await dialog.confirm(
				"Are you sure you want to kill this terminal?",
			);
			if (!confirmed) return;
			closeTerminal(id);
			setSessionIds((prev) => {
				const next = prev.filter((other) => other !== id);
				if (next.length === 0) {
					onClose();
				}
				return next;
			});
		},
		[onClose],
	);

	const handleKillActive = useCallback(() => {
		if (activeId) void handleKill(activeId);
	}, [activeId, handleKill]);

	const handlePasteViewOpen = useCallback(() => {
		setShowPasteView(true);
		actionStack.push({
			id: "chat-terminal-pasteview",
			action: () => {
				setShowPasteView(false);
			},
		});
	}, []);

	const handlePasteViewClose = useCallback(() => {
		actionStack.remove("chat-terminal-pasteview");
		setShowPasteView(false);
		if (activeId) {
			getXterm(activeId)?.focus();
		}
	}, [activeId, getXterm]);

	const handleTextViewOpen = useCallback(() => {
		if (!activeId) return;
		pushPage(
			`chat-terminal-text-${activeId}`,
			<TerminalTextview terminalId={activeId} />,
		);
	}, [activeId]);

	const openFullTerminal = useCallback(() => {
		if (activeId) {
			setActiveTerminalId(activeId);
		}
		onClose();
		toToTab("terminals");
	}, [activeId, onClose, setActiveTerminalId]);

	if (!mounted) return null;

	const folderName =
		projectPath.split("/").filter(Boolean).pop() || projectPath;

	return (
		<div className={`chat-terminal-drawer ${open ? "is-open" : "is-closing"}`}>
			<button
				type="button"
				className="chat-terminal-drawer-backdrop"
				aria-label="Close terminal"
				onClick={onClose}
			/>
			<aside className="chat-terminal-drawer-panel">
				<header className="chat-terminal-drawer-header">
					<div className="chat-terminal-drawer-title">
						<span className="icon-terminal" aria-hidden="true" />
						<span>{folderName}</span>
					</div>
					<div className="chat-terminal-drawer-actions">
						<AppMenu
							buttonClassName="chat-terminal-drawer-icon-btn"
							ariaLabel="Terminal menu"
							placement="bottom end"
							items={[
								{
									icon: "icon-plus",
									label: "New Terminal",
									onClick: () => void handleCreate(),
								},
								{
									icon: "icon-clipboard",
									label: "Paste",
									onClick: () => {
										if (activeId) {
											getXterm(activeId)?.focus();
										}
										setTimeout(() => handlePasteViewOpen(), 300);
									},
								},
								{
									icon: "icon-type",
									label: "Select Text",
									onClick: handleTextViewOpen,
								},
								{
									icon: "icon-edit",
									label: "Rename",
									onClick: handleRename,
								},
								{
									icon: "icon-x",
									label: "Kill Terminal",
									onClick: () => void handleKillActive(),
									danger: true,
								},
							]}
						>
							<span className="icon-more-vertical" aria-hidden="true" />
						</AppMenu>
						<button
							type="button"
							className="chat-terminal-drawer-icon-btn haptic-trigger"
							onClick={onClose}
							aria-label="Close"
						>
							<span className="icon-x" aria-hidden="true" />
						</button>
					</div>
				</header>

				{sessions.length > 0 && (
					<nav
						className="chat-terminal-session-bar"
						aria-label="Terminal sessions"
					>
						{sessions.map((t, i) => (
							<button
								key={t.terminalId}
								type="button"
								className={`chat-terminal-session-chip haptic-trigger ${
									t.terminalId === activeId ? "is-active" : ""
								}`}
								onClick={() => switchTo(t.terminalId)}
								aria-pressed={t.terminalId === activeId}
							>
								<span className="chat-terminal-session-chip-name">
									{getDisplayName(t, i, terminalNames, terminalProcesses)}
								</span>
								<span
									className="chat-terminal-session-chip-close icon-x"
									aria-hidden="true"
									onPointerDown={(event) => {
										event.preventDefault();
										event.stopPropagation();
										void handleKill(t.terminalId);
									}}
								/>
							</button>
						))}
						<button
							type="button"
							className="chat-terminal-session-chip chat-terminal-session-chip--add haptic-trigger"
							onClick={() => void handleCreate()}
							aria-label="New terminal"
							disabled={connectionStatus !== "connected" || creating}
						>
							<span className="icon-plus" aria-hidden="true" />
						</button>
					</nav>
				)}

				<div className="chat-terminal-drawer-body">
					{creating || !activeId ? (
						<EmptyState
							message={
								connectionStatus !== "connected"
									? "Connect to a device to use terminals"
									: creating
										? "Starting terminal..."
										: "No terminals yet"
							}
							mascot={connectionStatus !== "connected" ? "sleep" : "loading"}
							action={
								connectionStatus === "connected" && !creating ? (
									<button type="button" onClick={() => void handleCreate()}>
										<span className="icon-plus" aria-hidden="true" />
										New Terminal
									</button>
								) : undefined
							}
						/>
					) : (
						<TerminalContainer
							activeTerminalId={activeId}
							terminals={sessions}
							menuItems={[
								{
									icon: "icon-type",
									label: "Select Text",
									onClick: handleTextViewOpen,
								},
								{
									icon: "icon-clipboard",
									label: "Paste",
									onClick: () => {
										getXterm(activeId)?.focus();
										setTimeout(() => handlePasteViewOpen(), 300);
									},
								},
							]}
						/>
					)}
				</div>

				{activeId && (
					<TerminalToolbar
						activeTerminalId={activeId}
						showPaste={showPasteView}
						onPasteOpen={handlePasteViewOpen}
						onPasteClose={handlePasteViewClose}
					/>
				)}

				<footer className="chat-terminal-drawer-footer">
					<button
						type="button"
						className="chat-terminal-open-full haptic-trigger"
						onClick={openFullTerminal}
					>
						Open full Terminal view
					</button>
				</footer>
			</aside>
		</div>
	);
}

function getDisplayName(
	terminal: RemoteTerminalInfo,
	index: number,
	names: Record<string, string>,
	processes: Record<string, ProcessInfo | null>,
): string {
	const customName = names[terminal.terminalId];
	const process = processes[terminal.terminalId];

	let name: string;
	if (customName && process) {
		name = `${customName}: ${process.name}`;
	} else if (customName) {
		name = customName;
	} else if (process) {
		name = process.name;
	} else {
		name = terminal.shell || `Terminal ${index + 1}`;
	}
	return textifyEmoji(name);
}
