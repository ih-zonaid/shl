/**
 * The page the "Swap face in this image" context menu opens.
 *
 * Chrome won't navigate a tab to a data: URI, so the right-click handler
 * stashes the image URL in session storage and opens this page instead; the
 * swap happens here, where the result has room and can fail loudly.
 *
 * It talks to the server directly rather than through background.js: this is
 * an extension page, so its fetch is covered by host_permissions and is not
 * bound by any page's CORS policy — the reason the worker owns the network
 * for content scripts doesn't apply here.
 */

const $ = (id) => document.getElementById(id);
const TIMEOUT_MS = 120000;

const shot = $("shot");
const msg = $("msg");
const title = $("title");
const toggle = $("toggle");
const openLink = $("open");

let original = "";
let swapped = "";
let showingSwapped = true;

function say(text) {
	msg.hidden = false;
	msg.textContent = text || "";
}

function show(uri) {
	shot.src = uri;
	shot.hidden = false;
	msg.hidden = true;
	toggle.hidden = !(original && swapped);
	toggle.textContent = showingSwapped ? "Show original" : "Show swapped";
	toggle.classList.toggle("on", showingSwapped);
}

/** Last path segment, decoded — the image's name, for the header. */
function nameOf(src) {
	try {
		if (src.startsWith("data:")) return "inline image";
		const path = new URL(src).pathname;
		return decodeURIComponent(path.split("/").filter(Boolean).pop() || "image");
	} catch {
		return "image";
	}
}

async function request(base, path, payload) {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
	try {
		const res = await fetch(base.replace(/\/$/, "") + path, {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify(payload),
			signal: ctl.signal,
		});
		const text = await res.text();
		if (!res.ok) throw new Error("HTTP " + res.status + ": " + text.slice(0, 200));
		return text ? JSON.parse(text) : {};
	} finally {
		clearTimeout(timer);
	}
}

async function init() {
	const key = new URLSearchParams(location.search).get("k");
	if (!key) {
		say("This page opens from the image's right-click menu.");
		return;
	}

	// One-shot: the entry is useless afterwards, whether or not this succeeds.
	const stored = (await chrome.storage.session.get(key))[key];
	await chrome.storage.session.remove(key).catch(() => {});

	if (!stored || !stored.src) {
		say("That image is no longer available — right-click it again.");
		return;
	}

	const { cfg } = await chrome.storage.local.get("cfg");
	const server = labMerge(cfg).server;
	original = stored.src;
	title.textContent = nameOf(stored.src);
	openLink.href = stored.src;
	openLink.hidden = false;

	try {
		const out = await request(server, "/swap", {
			items: [{ id: "one", src: stored.src }],
			referer: stored.referer || "",
		});
		swapped = (out.results || {}).one || "";
	} catch (e) {
		say(
			"Could not reach the swap server at " +
				server +
				".\n" +
				String(e.message || e) +
				"\n\nIs reel_server.py running?",
		);
		return;
	}

	if (!swapped) {
		// The server only returns images it actually swapped, so an empty
		// answer is "nothing to swap", not a failure.
		say("No face found in this image.");
		return;
	}
	show(swapped);
}

toggle.addEventListener("click", () => {
	showingSwapped = !showingSwapped;
	show(showingSwapped ? swapped : original);
});

void init();
