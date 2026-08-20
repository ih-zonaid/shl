import { pushPage } from "App";
import EmptyState from "components/EmptyState";
import { getFileIcon } from "lib/fileIcon";
import { joinRemotePath } from "lib/remotePath";
import { formatFileSize } from "lib/utils";
import EditorPage from "pages/editor";
import { useCallback, useEffect, useRef, useState } from "react";
import { useShellular } from "state";
import type { FileEntry, GitFileStatus } from "state/filesystem";

const GIT_STATUS_LABEL: Record<GitFileStatus, string> = {
	modified: "M",
	staged: "S",
	added: "A",
	deleted: "D",
	renamed: "R",
	untracked: "U",
	ignored: "I",
};

/** Return the parent directory path, or null if `p` is a filesystem root. */
function parentPath(p: string): string | null {
	if (!p) return null;
	const sep = p.includes("\\") && !p.includes("/") ? "\\" : "/";
	const norm = p.replace(/[\\/]+$/, "");
	if (!norm) return null;
	const idx = norm.lastIndexOf(sep);
	if (idx <= 0) {
		// Windows drive root like "C:" or "/" on POSIX
		if (norm.length === 1) return null;
		return norm.slice(0, idx + 1);
	}
	const parent = norm.slice(0, idx);
	return parent || null;
}

/** True when `child` is the project root or nested inside it. */
function isWithinProject(child: string, projectPath: string): boolean {
	if (!child || !projectPath) return false;
	const c = child.replace(/\\/g, "/").replace(/[\\/]+$/, "");
	const p = projectPath.replace(/\\/g, "/").replace(/[\\/]+$/, "");
	if (p.toLowerCase() === c.toLowerCase()) return true;
	const prefix = `${p.toLowerCase()}/`;
	return c.toLowerCase().startsWith(prefix);
}

export default function ChatFilesView({
	projectPath,
	active,
	refreshKey,
	onOpenFull,
}: {
	projectPath: string;
	active: boolean;
	/** Bump to trigger a re-fetch of the current folder (used by the drawer's refresh button). */
	refreshKey: number;
	onOpenFull: () => void;
}) {
	const { connectionStatus, listDir } = useShellular();
	const [currentPath, setCurrentPath] = useState(projectPath);
	const [entries, setEntries] = useState<FileEntry[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const navStackRef = useRef<string[]>([]);
	const currentPathRef = useRef(currentPath);
	currentPathRef.current = currentPath;
	const refreshKeyRef = useRef(refreshKey);

	const fetchDir = useCallback(
		async (path: string) => {
			setLoading(true);
			setError(null);
			try {
				const result = await listDir(path);
				result.sort((a, b) => {
					if (a.type !== b.type) return a.type === "directory" ? -1 : 1;
					return a.name.localeCompare(b.name);
				});
				setEntries(result);
				setCurrentPath(path);
			} catch (err) {
				setError((err as Error).message || "Failed to list directory");
			} finally {
				setLoading(false);
			}
		},
		[listDir],
	);

	// Reset to the project root when the folder changes.
	useEffect(() => {
		navStackRef.current = [];
		setCurrentPath(projectPath);
	}, [projectPath]);

	// Load whenever the view becomes active (drawer opened or tab selected) and
	// on explicit refresh requests (refreshKey bump → re-fetch current folder).
	useEffect(() => {
		if (!active || connectionStatus !== "connected") return;
		if (refreshKey !== refreshKeyRef.current) {
			refreshKeyRef.current = refreshKey;
			void fetchDir(currentPathRef.current);
			return;
		}
		if (entries.length === 0) void fetchDir(currentPathRef.current);
	}, [active, connectionStatus, entries.length, fetchDir, refreshKey]);

	const openEntry = useCallback(
		(entry: FileEntry) => {
			const targetPath = joinRemotePath(currentPath, entry.name);
			if (entry.type === "directory") {
				navStackRef.current.push(currentPath);
				void fetchDir(targetPath);
				return;
			}
			const pageId = `chat-file-${Date.now()}`;
			pushPage(
				pageId,
				<EditorPage
					filePath={targetPath}
					gitStatus={entry.gitStatus}
					pageId={pageId}
				/>,
			);
		},
		[currentPath, fetchDir],
	);

	const goBack = useCallback(() => {
		// Prefer the in-session nav stack (previous drilled folder).
		const prev = navStackRef.current.pop();
		if (prev) {
			void fetchDir(prev);
			return;
		}
		// Otherwise go up one folder — but never above the chat's project root,
		// so this view stays bounded to the current project.
		const parent = parentPath(currentPath);
		if (
			parent &&
			parent !== currentPath &&
			isWithinProject(parent, projectPath)
		) {
			navStackRef.current.push(currentPath);
			void fetchDir(parent);
		}
	}, [currentPath, fetchDir, projectPath]);

	const folderName =
		projectPath.split("/").filter(Boolean).pop() || projectPath;
	const rel =
		currentPath === projectPath
			? ""
			: currentPath.replace(projectPath, "").replace(/^[\\/]+/, "");
	// If we've navigated above the project root, show an explicit path crumb.
	const crumb = rel
		? currentPath.startsWith(projectPath)
			? `${folderName} / ${rel}`
			: currentPath
		: folderName;
	// Cannot go up once we reach the chat's project root (bounded explorer).
	const atRoot = !isWithinProject(parentPath(currentPath) ?? "", projectPath);

	if (connectionStatus !== "connected") {
		return <EmptyState message="Not connected" mascot="sleep" />;
	}

	return (
		<div className="chat-files">
			<div className="chat-files-crumb">
				<button
					type="button"
					className="chat-files-back haptic-trigger"
					disabled={atRoot}
					onClick={goBack}
					aria-label="Up one folder"
				>
					<span className="icon-chevron-left" aria-hidden="true" />
				</button>
				<span className="chat-files-crumb-text">{crumb}</span>
			</div>
			{loading && !entries.length ? (
				<EmptyState message="Loading files..." mascot="loading" />
			) : error ? (
				<EmptyState message={error} mascot="error" />
			) : entries.length === 0 ? (
				<EmptyState message="Empty folder" mascot="idle" />
			) : (
				<div className="chat-files-list">
					{entries.map((entry) => (
						<button
							key={entry.name}
							type="button"
							className="chat-files-row haptic-trigger"
							onClick={() => openEntry(entry)}
						>
							<span className="chat-files-row-icon">
								{entry.type === "directory" ? (
									<span className="icon-folder" aria-hidden="true" />
								) : (
									<span
										className={getFileIcon(entry.name)}
										aria-hidden="true"
									/>
								)}
							</span>
							<span className="chat-files-row-text">
								<span className="chat-files-row-name">{entry.name}</span>
								<span className="chat-files-row-meta">
									{entry.type === "directory"
										? "Folder"
										: formatFileSize(entry.size)}
								</span>
							</span>
							{entry.gitStatus && (
								<span className="git-file-status">
									{GIT_STATUS_LABEL[entry.gitStatus]}
								</span>
							)}
							{entry.type === "directory" && (
								<span className="icon-chevron-right" aria-hidden="true" />
							)}
						</button>
					))}
				</div>
			)}
			<button
				type="button"
				className="chat-files-open-full haptic-trigger"
				onClick={onOpenFull}
			>
				Open full Files view
			</button>
		</div>
	);
}
