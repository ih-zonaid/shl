import lab from "bridge/lab";

/** Landing page for the lab browser. */
export const LAB_START_URL = "https://www.facebook.com/reels";

/** Native LabService only exists on Android for now. */
export const LAB_ENABLED = process.env.PLATFORM === "android";

/**
 * reel_server.py — photos, single frames and whole-video renders, all on one
 * port. It used to be two servers; they shared the models and the chosen
 * face, so keeping them apart only meant configuring the same box twice.
 */
const DEFAULT_SERVER = "http://192.168.0.124:8090";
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

export function openLab(url: string = LAB_START_URL): void {
	lab.open(url, getServer()).catch(console.error);
}
