import type { DiffLineAnnotation, SelectedLineRange } from "@pierre/diffs";
import DiffView, { DiffWordWrapToggle } from "components/DiffView";
import EmptyState from "components/EmptyState";
import Page from "components/Page";
import { nanoid } from "nanoid";
import {
	type GitReviewComment,
	type GitReviewLocation,
	getReviewCode,
	normalizeReviewSelection,
} from "pages/git-client/reviewComments";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
	type GitWorkingTreeFile,
	type GitWorkingTreeFileDiff,
	useShellular,
} from "state";

export default function WorkingTreeDiffPage({
	projectPath,
	file,
	reviewComments,
	onReviewCommentsChange,
}: {
	projectPath: string;
	file: GitWorkingTreeFile;
	reviewComments?: GitReviewComment[];
	onReviewCommentsChange?: (comments: GitReviewComment[]) => void;
}) {
	const { connectionStatus, runGitOperation } = useShellular();
	const [diff, setDiff] = useState<GitWorkingTreeFileDiff | null>(null);
	const [loading, setLoading] = useState(true);
	const [error, setError] = useState<string | null>(null);
	const [wordWrap, setWordWrap] = useState(false);
	const [comments, setComments] = useState<GitReviewComment[]>(
		() => reviewComments?.map((comment) => ({ ...comment })) ?? [],
	);
	const [selection, setSelection] = useState<SelectedLineRange | null>(null);
	const [draft, setDraft] = useState("");

	const load = useCallback(async () => {
		setLoading(true);
		setError(null);
		try {
			const result = await runGitOperation(projectPath, "diff", {
				file: file.path,
			});
			setDiff(result.diff ?? null);
		} catch (err) {
			setError((err as Error).message || "Failed to load diff");
		} finally {
			setLoading(false);
		}
	}, [file.path, projectPath, runGitOperation]);

	useEffect(() => {
		if (connectionStatus === "connected") void load();
	}, [connectionStatus, load]);

	const reviewLocation = selection ? normalizeReviewSelection(selection) : null;
	const annotations = useMemo<DiffLineAnnotation<ReviewAnnotation>[]>(() => {
		const next: DiffLineAnnotation<ReviewAnnotation>[] = comments.map(
			(comment) => ({
				side: comment.side,
				lineNumber: comment.endLine,
				metadata: { type: "comment" as const, comment },
			}),
		);
		if (reviewLocation) {
			next.push({
				side: reviewLocation.side,
				lineNumber: reviewLocation.endLine,
				metadata: { type: "draft" as const, location: reviewLocation },
			});
		}
		return next;
	}, [comments, reviewLocation]);

	const updateComments = (next: GitReviewComment[]) => {
		setComments(next);
		onReviewCommentsChange?.(next);
	};

	const addComment = (location: GitReviewLocation) => {
		const body = draft.trim();
		if (!body || !diff) return;
		updateComments([
			...comments,
			{
				id: nanoid(),
				path: file.path,
				side: location.side,
				startLine: location.startLine,
				endLine: location.endLine,
				body,
				code: getReviewCode(diff.oldText, diff.newText, location),
			},
		]);
		setDraft("");
		setSelection(null);
	};

	const cancelDraft = () => {
		setDraft("");
		setSelection(null);
	};

	return (
		<Page
			title={file.path.split("/").pop() || file.path}
			subtitle={
				onReviewCommentsChange
					? `${file.path} · Select line numbers to comment`
					: file.path
			}
			className={`diff-page${onReviewCommentsChange ? " git-review-diff-page" : ""}`}
			rightSlot={
				<DiffWordWrapToggle wordWrap={wordWrap} onChange={setWordWrap} />
			}
		>
			{loading ? (
				<EmptyState message="Loading diff..." mascot="loading" />
			) : error ? (
				<EmptyState message={error} mascot="error" />
			) : diff?.binary ? (
				<EmptyState
					message="Binary file diff not available"
					mascot="thinking"
				/>
			) : diff && diff.oldText === diff.newText ? (
				<EmptyState message="No textual changes" mascot="idle" />
			) : diff ? (
				<DiffView<ReviewAnnotation>
					path={diff.path}
					oldText={diff.oldText}
					newText={diff.newText}
					wordWrap={wordWrap}
					lineAnnotations={onReviewCommentsChange ? annotations : undefined}
					selectedLines={selection}
					onLineSelectionEnd={
						onReviewCommentsChange
							? (range) => {
									setDraft("");
									setSelection(range);
								}
							: undefined
					}
					renderAnnotation={(annotation) => {
						const metadata = annotation.metadata;
						return metadata.type === "draft" ? (
							<ReviewDraft
								location={metadata.location}
								value={draft}
								onChange={setDraft}
								onAdd={addComment}
								onCancel={cancelDraft}
							/>
						) : (
							<ReviewCommentCard
								comment={metadata.comment}
								onRemove={() =>
									updateComments(
										comments.filter(
											(comment) => comment.id !== metadata.comment.id,
										),
									)
								}
							/>
						);
					}}
				/>
			) : null}
		</Page>
	);
}

type ReviewAnnotation =
	| { type: "draft"; location: GitReviewLocation }
	| { type: "comment"; comment: GitReviewComment };

function ReviewDraft({
	location,
	value,
	onChange,
	onAdd,
	onCancel,
}: {
	location: GitReviewLocation;
	value: string;
	onChange: (value: string) => void;
	onAdd: (location: GitReviewLocation) => void;
	onCancel: () => void;
}) {
	const textareaRef = useRef<HTMLTextAreaElement>(null);
	useEffect(() => {
		textareaRef.current?.focus();
	}, []);
	const side = location.side === "additions" ? "R" : "L";
	const range =
		location.startLine === location.endLine
			? `${side}${location.startLine}`
			: `${side}${location.startLine}–${side}${location.endLine}`;
	return (
		<div className="git-review-annotation git-review-draft">
			<div className="git-review-annotation-heading">
				<span className="git-review-local-mark" aria-hidden="true">
					<span className="icon-message-square" />
				</span>
				<strong>Local comment</strong>
				<span className="git-review-location">Comment on {range}</span>
			</div>
			<textarea
				ref={textareaRef}
				value={value}
				onChange={(event) => onChange(event.target.value)}
				onKeyDown={(event) => {
					if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
						event.preventDefault();
						onAdd(location);
					}
				}}
				placeholder="Request change"
				aria-label={`Comment on ${range}`}
			/>
			<div className="git-review-annotation-actions">
				<button type="button" className="git-review-cancel" onClick={onCancel}>
					Cancel
				</button>
				<button
					type="button"
					className="git-review-add"
					onClick={() => onAdd(location)}
					disabled={!value.trim()}
				>
					Comment
				</button>
			</div>
		</div>
	);
}

function ReviewCommentCard({
	comment,
	onRemove,
}: {
	comment: GitReviewComment;
	onRemove: () => void;
}) {
	const side = comment.side === "additions" ? "R" : "L";
	const range =
		comment.startLine === comment.endLine
			? `${side}${comment.startLine}`
			: `${side}${comment.startLine}–${side}${comment.endLine}`;
	return (
		<div className="git-review-annotation git-review-comment">
			<div className="git-review-annotation-heading">
				<span className="git-review-local-mark" aria-hidden="true">
					<span className="icon-message-square" />
				</span>
				<strong>Local comment</strong>
				<span className="git-review-location">Comment on {range}</span>
				<button type="button" onClick={onRemove} aria-label="Remove comment">
					<span className="icon-x" aria-hidden="true" />
				</button>
			</div>
			<p>{comment.body}</p>
		</div>
	);
}
