/**
 * The settings page.
 *
 * The face picker is the server's page in an iframe rather than a native
 * rebuild, for the same reason LabSheet.java was just a WebView: the server
 * owns the faces and the models, and a second copy of that screen would only
 * be somewhere for them to drift apart.
 */

const $ = (id) => document.getElementById(id);

/** Fields that map straight to a cfg key, with how to read them back. */
const NUMBERS = [
	"minSize",
	"maxImages",
	"batch",
	"maxQueue",
	"debounceMs",
	"marginPx",
	"frameMaxPx",
	"frameQuality",
];

function setStatus(el, text, cls) {
	el.textContent = text;
	el.className = "status" + (cls ? " " + cls : "");
}

function fill(cfg) {
	$("server").value = cfg.server;
	for (const key of NUMBERS) $(key).value = cfg[key];
	$("autoHosts").value = (cfg.autoHosts || []).join("\n");
}

function read() {
	const cfg = { server: $("server").value.trim() || LAB_DEFAULTS.server };
	for (const key of NUMBERS) {
		const n = Number($(key).value);
		// A blank or nonsense field falls back rather than writing NaN into
		// storage, where it would silently break every comparison downstream.
		cfg[key] = Number.isFinite(n) && n > 0 ? n : LAB_DEFAULTS[key];
	}
	cfg.autoHosts = $("autoHosts")
		.value.split("\n")
		.map((s) => s.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
		.filter(Boolean);
	return cfg;
}

// ─── Face picker ──────────────────────────────────────────────────

function faceUrl() {
	return ($("server").value.trim() || LAB_DEFAULTS.server).replace(/\/$/, "") + "/photo";
}

function loadFace() {
	const frame = $("face");
	const fallback = $("faceFallback");
	fallback.hidden = true;
	frame.hidden = false;
	// Cache-busted: the picker's state changes on the server, and a bfcached
	// iframe would keep showing the face you just replaced.
	frame.src = faceUrl() + "?t=" + Date.now();
}

$("reloadFace").addEventListener("click", loadFace);
$("openFace").addEventListener("click", () => {
	chrome.tabs.create({ url: faceUrl() });
});

// A framing refusal doesn't fire onerror — the load "succeeds" into an empty
// document — so this only catches an outright network failure. The visible
// fallback text covers the X-Frame-Options case.
$("face").addEventListener("error", () => {
	$("face").hidden = true;
	$("faceFallback").hidden = false;
});

// ─── Server test ──────────────────────────────────────────────────

$("test").addEventListener("click", async () => {
	const el = $("testStatus");
	setStatus(el, "Checking…");
	const res = await chrome.runtime.sendMessage({
		type: "ping",
		server: $("server").value.trim(),
	});
	if (res && res.ok) {
		setStatus(el, "Reachable — HTTP " + res.status, "ok");
		loadFace();
	} else {
		setStatus(el, (res && res.error) || "No response", "bad");
	}
});

// ─── Save / reset ─────────────────────────────────────────────────

$("save").addEventListener("click", async () => {
	const cfg = read();
	await chrome.storage.local.set({ cfg });
	fill(cfg);
	setStatus($("saveStatus"), "Saved", "ok");
	// Open tabs pick this up through the storage listener in content.js, so
	// there is nothing to reload.
	setTimeout(() => setStatus($("saveStatus"), ""), 2000);
});

$("reset").addEventListener("click", async () => {
	await chrome.storage.local.set({ cfg: LAB_DEFAULTS });
	fill(LAB_DEFAULTS);
	setStatus($("saveStatus"), "Restored defaults", "ok");
	loadFace();
});

// ─── Init ─────────────────────────────────────────────────────────

(async () => {
	const { cfg } = await chrome.storage.local.get("cfg");
	fill(labMerge(cfg));
	loadFace();
})();
