import "../git-client/style.scss";
import { pushPage } from "App";
import EmptyState from "components/EmptyState";
import WorkingTreeDiffPage from "components/WorkingTreeDiffPage";
import FileBrowserPage from "pages/files";
import GitClientPage from "pages/git-client";
import { useCallback, useEffect, useState } from "react";
import {
	type GitWorkingTreeFile,
	type GitWorkingTreeStatus,
	useShellular,
} from "state";
import ChatFilesView from "./ChatFilesView";

const STATUS_LABEL: Record<GitWorkingTreeFile["status"], string> = {
	modified: "M",
	staged: "S",
	added: "A",
	deleted: "D",
	renamed: "R",
	untracked: "U",
	ignored: "I",
};

export default function ChatGitChangesPanel({
	open,
	onClose,
	projectPath,
	active,
	onSwitchTab,
}: {
	open: boolean;
	onClose: () => void;
	projectPath: string;
	/** When false, the panel body is hidden (another tab is active). */
	active: boolean;
	onSwitchTab: (tab: "files" | "git") => void;
}) {
	const { connectionStatus, runGitOperation } = useShellular();
	const [status, setStatus] = useState<GitWorkingTreeStatus | null>(null);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [mounted, setMounted] = useState(open);
	const [filesRefreshKey, setFilesRefreshKey] = useState(0);

	useEffect(() => {
		if (open) {
			setMounted(true);
			return;
		}
		const timer = window.setTimeout(() => setMounted(false), 220);
		return () => window.clearTimeout(timer);
	}, [open]);

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const result = await runGitOperation(projectPath, "status");
			setStatus(result.status ?? null);
		} catch (err) {
			setError((err as Error).message || "Failed to load git status");
			setStatus(null);
		} finally {
			setLoading(false);
		}
	}, [projectPath, runGitOperation]);

	useEffect(() => {
		if (!open || connectionStatus !== "connected") return;
		void load();
	}, [connectionStatus, load, open]);

	const openDiff = useCallback(
		(file: GitWorkingTreeFile) => {
			pushPage(
				`git-diff-${projectPath}-${file.path}`,
				<WorkingTreeDiffPage projectPath={projectPath} file={file} />,
			);
		},
		[projectPath],
	);

	const openGitClient = useCallback(() => {
		onClose();
		const folderName =
			projectPath.split("/").filter(Boolean).pop() || projectPath;
		pushPage(
			`git-client-${projectPath}`,
			<GitClientPage projectPath={projectPath} projectName={folderName} />,
		);
	}, [onClose, projectPath]);

	const openFullFiles = useCallback(() => {
		onClose();
		pushPage(
			`files-${projectPath}`,
			<FileBrowserPage title="Files" initialPath={projectPath} />,
		);
	}, [onClose, projectPath]);

	if (!mounted) return null;

	const staged = (status?.files ?? []).filter((file) => file.staged);
	const unstaged = (status?.files ?? []).filter((file) => file.unstaged);
	const totalChanges = staged.length + unstaged.length;
	const folderName =
		projectPath.split("/").filter(Boolean).pop() || projectPath;

	return (
		<div className={`chat-git-drawer ${open ? "is-open" : "is-closing"}`}>
			<button
				type="button"
				className="chat-git-drawer-backdrop"
				aria-label="Close git changes"
				onClick={onClose}
			/>
			<aside className="chat-git-drawer-panel">
				<header className="chat-git-drawer-header">
					<div className="chat-git-drawer-title">
						<span className="icon-git-branch" aria-hidden="true" />
						<span>{status?.branch ?? folderName}</span>
					</div>
					<div className="chat-git-drawer-actions">
						<button
							type="button"
							className="chat-git-drawer-icon-btn haptic-trigger"
							onClick={() => {
								setFilesRefreshKey((k) => k + 1);
								void load();
							}}
							disabled={loading}
							aria-label="Refresh"
						>
							<span className="icon-refresh-cw" aria-hidden="true" />
						</button>
						<button
							type="button"
							className="chat-git-drawer-icon-btn haptic-trigger"
							onClick={onClose}
							aria-label="Close"
						>
							<span className="icon-x" aria-hidden="true" />
						</button>
					</div>
				</header>

				<nav className="chat-left-tabs" aria-label="Chat tools">
					<button
						type="button"
						className={`chat-left-tab haptic-trigger${active ? " is-active" : ""}`}
						aria-pressed={!active}
						onClick={() => onSwitchTab("files")}
					>
						<span className="icon-folder" aria-hidden="true" />
						Files
					</button>
					<button
						type="button"
						className={`chat-left-tab haptic-trigger${!active ? " is-active" : ""}`}
						aria-pressed={active}
						onClick={() => onSwitchTab("git")}
					>
						<span className="icon-git-branch" aria-hidden="true" />
						Git
					</button>
				</nav>

				{active ? (
					<div className="chat-git-drawer-body">
						{loading && !status ? (
							<EmptyState message="Loading changes..." mascot="loading" />
						) : error ? (
							<EmptyState message={error} mascot="error" />
						) : !status?.hasGit ? (
							<EmptyState
								message="This folder is not a git repository"
								mascot="idle"
							/>
						) : totalChanges === 0 ? (
							<EmptyState message="No changes in this project" mascot="idle" />
						) : (
							<>
								{staged.length > 0 && (
									<section className="chat-git-section">
										<h3 className="chat-git-section-title">
											Staged
											<span className="chat-git-section-count">
												{staged.length}
											</span>
										</h3>
										{staged.map((file) => (
											<GitFileRow
												key={`staged:${file.path}`}
												file={file}
												onSelect={() => openDiff(file)}
											/>
										))}
									</section>
								)}
								{unstaged.length > 0 && (
									<section className="chat-git-section">
										<h3 className="chat-git-section-title">
											Changes
											<span className="chat-git-section-count">
												{unstaged.length}
											</span>
										</h3>
										{unstaged.map((file) => (
											<GitFileRow
												key={`unstaged:${file.path}`}
												file={file}
												onSelect={() => openDiff(file)}
											/>
										))}
									</section>
								)}
							</>
						)}
					</div>
				) : (
					<ChatFilesView
						projectPath={projectPath}
						active={open}
						refreshKey={filesRefreshKey}
						onOpenFull={openFullFiles}
					/>
				)}

				{active && (
					<footer className="chat-git-drawer-footer">
						<button
							type="button"
							className="chat-git-open-full haptic-trigger"
							onClick={openGitClient}
						>
							Open full Git view
						</button>
					</footer>
				)}
			</aside>
		</div>
	);
}

function GitFileRow({
	file,
	onSelect,
}: {
	file: GitWorkingTreeFile;
	onSelect: () => void;
}) {
	return (
		<button
			type="button"
			className="chat-git-file-row"
			data-git-status={file.status}
			onClick={onSelect}
		>
			<span className="git-file-status">{STATUS_LABEL[file.status]}</span>
			<span className="chat-git-file-text">
				<span className="chat-git-file-name">
					{file.path.split("/").pop() || file.path}
				</span>
				<span className="chat-git-file-path">{file.path}</span>
			</span>
			<span className="icon-chevron-right" aria-hidden="true" />
		</button>
	);
}
