/**
 * One definition of every tunable, shared by the content script, the worker
 * and the settings page.
 *
 * Loaded as a plain script in all three (content_scripts can't be modules,
 * and the worker isn't one either), so it assigns to the global rather than
 * exporting. Everything lives under a single storage key, `cfg`, so a read is
 * one round trip and a partial write can't leave halves out of step.
 */
const LAB_DEFAULTS = {
	/**
	 * reel_server.py — photos, single frames and whole-video renders, all on
	 * one port. Loopback by default: it is a trustworthy origin, so http to it
	 * is never blocked as mixed content the way a LAN IP can be.
	 */
	server: "http://127.0.0.1:8090",

	/** Shorter side, in CSS px, below which an image is not worth swapping. */
	minSize: 96,

	/** Cap per one-shot run — the PC swaps serially at ~85ms each. */
	maxImages: 8,

	/** Images per auto-mode batch. */
	batch: 6,

	/** Queue ceiling; scrolling fast must not build an unbounded backlog. */
	maxQueue: 20,

	/** Coalesce bursts of observer callbacks into one request. */
	debounceMs: 250,

	/** Start swapping this many px before an image reaches the viewport. */
	marginPx: 300,

	/** Longest side of a captured video frame; faces swap fine well below this. */
	frameMaxPx: 1080,

	/** JPEG quality for that frame. Lower is a smaller upload, not a faster swap. */
	frameQuality: 0.85,

	/** Hostnames where auto mode arms itself on load. Matches subdomains. */
	autoHosts: [],
};

/** Merged shallowly: a stored config from an older version keeps working. */
function labMerge(stored) {
	return Object.assign({}, LAB_DEFAULTS, stored || {});
}

if (typeof globalThis !== "undefined") {
	globalThis.LAB_DEFAULTS = LAB_DEFAULTS;
	globalThis.labMerge = labMerge;
}
