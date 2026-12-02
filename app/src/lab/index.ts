import lab from "bridge/lab";
import dialog from "bridge/dialog";

/** Landing page for the lab browser. */
export const LAB_START_URL = "https://www.facebook.com/reels";

/** Native LabService only exists on Android for now. */
export const LAB_ENABLED = process.env.PLATFORM === "android";

/**
 * reel_server.py — photos, single frames and whole-video renders, all on one
 * port. It used to be two servers; they shared the models and the chosen
 * face, so keeping them apart only meant configuring the same box twice.
 */
const DEFAULT_SERVER = "http://m4.local:8090";
const SERVER_KEY = "shellular:lab-server";

function stored(key: string, fallback: string): string {
	try {
		return localStorage.getItem(key) || fallback;
	} catch {
		return fallback;
	}
}

function store(key: string, url: string): void {
	try {
		localStorage.setItem(key, url);
	} catch {}
}

/**
 * Overridable at runtime so the machine's IP can change without a rebuild —
 * set it from the console with setServer().
 */
export function getServer(): string {
	return stored(SERVER_KEY, DEFAULT_SERVER);
}

export function setServer(url: string): void {
	store(SERVER_KEY, url);
}

/** True when something answers on `url`. no-cors: we only need "reachable". */
async function reachable(url: string): Promise<boolean> {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), 3000);
	try {
		await fetch(`${url.replace(/\/$/, "")}/`, {
			mode: "no-cors",
			signal: ctl.signal,
		});
		return true;
	} catch {
		return false;
	} finally {
		clearTimeout(timer);
	}
}

function normalize(input: string): string {
	let url = input.trim();
	if (!/^https?:\/\//i.test(url)) url = `http://${url}`;
	// A bare host or IP means the server's default port.
	if (!/:\d+(\/|$)/.test(url.replace(/^https?:\/\//i, ""))) url += ":8090";
	return url.replace(/\/$/, "");
}

/**
 * Asks for the swap server's address until one answers (or the user gives up
 * or accepts an unreachable one). Returns false if cancelled.
 */
export async function configureServer(): Promise<boolean> {
	let current = getServer();
	for (;;) {
		const input = await dialog.prompt(
			"Address of the machine running reel_server.py\n(e.g. 192.168.0.124 or m4.local)",
			current,
			"Lab server",
		);
		if (input === null || !input.trim()) return false;
		current = normalize(input);
		if (await reachable(current)) {
			setServer(current);
			return true;
		}
		const keep = await dialog.confirm(
			`Can't reach ${current}.\nIs reel_server.py running and are you on the same Wi-Fi?`,
			"Not reachable",
			{ confirmLabel: "Use anyway", cancelLabel: "Edit" },
		);
		if (keep) {
			setServer(current);
			return true;
		}
	}
}

/** Opens the lab browser, asking for the server address only if it's unreachable. */
export async function openLab(url: string = LAB_START_URL): Promise<void> {
	if (!(await reachable(getServer())) && !(await configureServer())) return;
	lab.open(url, getServer()).catch(console.error);
}
