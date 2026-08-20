/**
 * `SELF_HOSTED` (set via `--env selfHosted=true` at build time) is for a
 * browser build served BY the same process it should talk to — e.g.
 * shellular-local's static file server. There the correct server is always
 * "wherever this page was loaded from", so default to that instead of a
 * hardcoded address that would go stale the moment the host's LAN IP changes.
 * It's opt-in and separate from DEV_MODE so it never affects the real
 * Shellular dev/production builds, where the app and API intentionally live
 * on different domains.
 */
const selfHostedDefault =
	process.env.SELF_HOSTED && typeof window !== "undefined"
		? window.location.host
		: undefined;

export default {
	DATA_DIR: "/files",
	CACHE_DIR: "/cache",
	BROWSER_CACHE_NAME: "app-cache-v1",
	// Local-testing-only override so a dev build talks to the local central
	// server instead of production. Android has no "localhost" shortcut to the
	// host machine, so it needs the LAN IP; the browser build keeps "localhost"
	// since browsers treat it as a trustworthy origin, letting an https
	// dev-server page fetch it without tripping mixed-content blocking.
	DEFAULT_SERVER:
		selfHostedDefault ??
		(process.env.DEV_MODE
			? process.env.IS_ANDROID
				? "192.168.0.124:6969"
				: "localhost:6969"
			: "api.shellular.dev"),
};
