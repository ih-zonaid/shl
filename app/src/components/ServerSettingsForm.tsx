import AppSelect from "components/AppSelect";
import {
	DEFAULT_SERVER_SETTINGS,
	loadSettings,
	normalizeDomain,
	type ServerProtocol,
	saveSettings,
} from "lib/settings";
import toast from "lib/toast";
import { useEffect, useState } from "react";

type ServerSettingsFormProps = {
	onSaved?: () => void;
	compact?: boolean;
};

export default function ServerSettingsForm({
	onSaved,
	compact = false,
}: ServerSettingsFormProps) {
	const [serverDomain, setServerDomain] = useState(
		DEFAULT_SERVER_SETTINGS.domain,
	);
	const [serverProtocol, setServerProtocol] = useState<ServerProtocol>(
		DEFAULT_SERVER_SETTINGS.protocol,
	);
	const [isSaving, setIsSaving] = useState(false);

	useEffect(() => {
		loadSettings().then((settings) => {
			setServerDomain(settings.server.domain);
			setServerProtocol(settings.server.protocol);
		});
	}, []);

	async function handleSave() {
		setIsSaving(true);
		try {
			const domain =
				normalizeDomain(serverDomain) || DEFAULT_SERVER_SETTINGS.domain;
			setServerDomain(domain);
			await saveSettings({
				server: { protocol: serverProtocol, domain },
			});
			toast("Server settings saved", 2000);
			onSaved?.();
		} catch (err) {
			console.error("Failed to save server settings:", err);
			toast("Couldn't save server settings", 2600);
		} finally {
			setIsSaving(false);
		}
	}

	const inputClass = compact
		? "w-full rounded-xl border border-card-border bg-popup-background px-3.5 py-3 text-[15px] text-primary-text focus:outline-none focus:border-accent"
		: "w-full bg-(--surface-soft) text-sm text-(--primary-text) rounded-md px-3 py-2 border border-(--card-border) focus:outline-none focus:border-(--accent)";

	const buttonClass = compact
		? "haptic-trigger flex min-h-[48px] w-full items-center justify-center rounded-xl border border-card-border bg-popup-background px-4 text-[15px] font-bold text-primary-text shadow-[var(--shadow)] transition-[background,transform] duration-150 active:scale-[0.98] disabled:opacity-50 sm:w-auto sm:min-w-[96px]"
		: "px-4 py-2 bg-(--surface-strong) text-(--primary-text) border border-(--card-border) text-sm font-medium rounded-md hover:bg-(--accent) hover:text-(--button-text) hover:border-transparent transition-colors disabled:opacity-50 shrink-0";

	return (
		<div className={compact ? "flex flex-col gap-3" : "flex flex-col gap-4"}>
			{compact && (
				<p className="text-[13px] leading-relaxed text-secondary-text">
					Point the app at your Shellular server. Use your machine&apos;s local
					IP if it changed, for example{" "}
					<span className="font-mono text-primary-text">192.168.1.42:6969</span>
					.
				</p>
			)}

			<div className={compact ? "flex flex-col gap-2" : undefined}>
				{!compact && (
					<label className="text-[13px] font-medium text-(--secondary-text)">
						Protocol
					</label>
				)}
				<AppSelect
					value={serverProtocol}
					onChange={(value) => setServerProtocol(value as ServerProtocol)}
					options={[
						{ value: "http", label: "HTTP" },
						{ value: "https", label: "HTTPS" },
					]}
					size={compact ? "compact" : "default"}
					ariaLabel="Server protocol"
				/>
			</div>

			<div className={compact ? "flex flex-col gap-2" : undefined}>
				{!compact && (
					<label className="text-[13px] font-medium text-(--secondary-text)">
						Server address
					</label>
				)}
				<div
					className={
						compact
							? "flex flex-col gap-2.5 sm:flex-row sm:items-center"
							: "flex flex-col sm:flex-row gap-3 w-full"
					}
				>
					<input
						type="text"
						value={serverDomain}
						onChange={(event) => setServerDomain(event.target.value)}
						placeholder="192.168.1.42:6969"
						className={inputClass}
						autoCapitalize="none"
						autoCorrect="off"
						spellCheck={false}
					/>
					<button
						type="button"
						className={buttonClass}
						onClick={handleSave}
						disabled={isSaving}
					>
						{isSaving ? "Saving..." : "Save"}
					</button>
				</div>
			</div>
		</div>
	);
}
