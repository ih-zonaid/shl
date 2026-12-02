/**
 * Port of LabSwapClient.java, plus the bits LabService.java owned.
 *
 * Everything that touches the network lives here on purpose. A content-script
 * fetch in MV3 is subject to the *page's* CORS policy, so it would need
 * reel_server.py to send Access-Control-Allow-Origin; a service-worker fetch
 * covered by host_permissions is exempt, so the server stays untouched.
 *
 * Only URLs go over the wire on the way out — the PC downloads the images
 * itself. Coming back are data URIs, which is the one direction the bytes have
 * to travel because the page needs them inline.
 */

importScripts("defaults.js");

/** Generous: the first request after boot queues behind ~10s of model load. */
const TIMEOUT_MS = 120000;

/** Short, because this one is only asking whether anything is listening. */
const PING_TIMEOUT_MS = 4000;

/** tabId -> auto mode. Rearmed after navigation when the content script says hello. */
const autoTabs = new Map();

async function getConfig() {
	const { cfg } = await chrome.storage.local.get("cfg");
	return labMerge(cfg);
}

function trim(url) {
	return (url || "").replace(/\/$/, "");
}

async function getServer() {
	return trim((await getConfig()).server);
}

async function post(path, body, contentType) {
	return request(await getServer(), path, {
		method: "POST",
		headers: { "Content-Type": contentType },
		body,
	});
}

async function request(base, path, init, timeout = TIMEOUT_MS) {
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), timeout);
	try {
		const res = await fetch(base + path, { ...init, signal: ctl.signal });
		const text = await res.text();
		if (!res.ok) {
			throw new Error("HTTP " + res.status + ": " + text.slice(0, 200));
		}
		return text ? JSON.parse(text) : {};
	} finally {
		clearTimeout(timer);
	}
}

function postJson(path, payload) {
	return post(path, JSON.stringify(payload), "application/json");
}

/** POST {items, referer} to /swap. Returns id -> data URI; misses are absent. */
async function swap(items, referer) {
	const out = await postJson("/swap", { items, referer });
	return out.results || {};
}

/**
 * POST one already-captured frame to /swapdata.
 *
 * The video path has no URL to hand over — the pixels only exist in the page —
 * so this is the one call that ships image bytes upstream.
 */
async function swapData(image) {
	const out = await postJson("/swapdata", { image });
	return out.result || null;
}

/**
 * Hand the server the browsing session's cookies.
 *
 * Sites gate most content behind a login now, and yt-dlp running server-side
 * has no session of its own. This browser does, so it lends it rather than
 * asking for a second account somewhere.
 *
 * POSTed rather than put in the URL: cookie headers run to a couple of
 * kilobytes and have no business in a request line or an access log.
 */
async function sendCookies(pageUrl) {
	const host = new URL(pageUrl).hostname;
	const cookies = await chrome.cookies.getAll({ url: pageUrl });
	if (!cookies.length) return;
	const header = cookies.map((c) => c.name + "=" + c.value).join("; ");
	const form = new URLSearchParams({ host, cookie: header }).toString();
	await post("/cookies", form, "application/x-www-form-urlencoded");
}

/**
 * Hands the page's own URL to the server and opens its UI in a tab. Everything
 * after this — face choice, progress, preview, playback — is the server's.
 *
 * /open reuses or starts the job and redirects straight to /watch, so the click
 * lands on this video rather than on the paste form. Cookies go first, ordered,
 * because /open starts the download immediately.
 */
async function openReel(pageUrl) {
	try {
		await sendCookies(pageUrl);
	} catch (e) {
		// Public videos still download without them.
		console.warn("could not send cookies", e);
	}
	const base = await getServer();
	await chrome.tabs.create({
		url: base + "/open?url=" + encodeURIComponent(pageUrl),
	});
}

/**
 * Is anything listening? Deliberately a bare GET of the root: it is the one
 * endpoint that exists regardless of which models loaded, and the settings
 * page only wants to distinguish "wrong address" from "wrong response".
 */
async function ping(server) {
	const base = trim(server) || (await getServer());
	const ctl = new AbortController();
	const timer = setTimeout(() => ctl.abort(), PING_TIMEOUT_MS);
	try {
		const res = await fetch(base + "/", { signal: ctl.signal });
		return { ok: true, status: res.status };
	} finally {
		clearTimeout(timer);
	}
}

// ─── Messages from content scripts, popup and settings ────────────

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
	(async () => {
		try {
			switch (msg.type) {
				case "hello":
					reply({ auto: !!autoTabs.get(sender.tab?.id) });
					return;
				case "swap":
					reply({ results: await swap(msg.items, msg.referer) });
					return;
				case "swapdata":
					reply({ result: await swapData(msg.image) });
					return;
				case "openReel":
					await openReel(msg.url);
					reply({ ok: true });
					return;
				case "ping":
					reply(await ping(msg.server));
					return;
				case "getAuto":
					reply({ auto: !!autoTabs.get(msg.tabId) });
					return;
				case "setAutoState":
					// The content script arms itself from autoHosts and reports it,
					// so the popup's toggle and the badge stay truthful.
					setAuto(msg.tabId ?? sender.tab?.id, msg.on);
					reply({ ok: true });
					return;
				default:
					reply({ error: "unknown message " + msg.type });
			}
		} catch (e) {
			reply({ error: String(e.message || e) });
		}
	})();
	return true;
});

function setAuto(tabId, on) {
	if (tabId == null) return;
	if (on) autoTabs.set(tabId, true);
	else autoTabs.delete(tabId);
	chrome.action.setBadgeText({ tabId, text: on ? "ON" : "" }).catch(() => {});
	chrome.action.setBadgeBackgroundColor({ color: "#E53935" }).catch(() => {});
}

chrome.tabs.onRemoved.addListener((tabId) => autoTabs.delete(tabId));

// ─── Keyboard shortcuts ───────────────────────────────────────────

chrome.commands.onCommand.addListener(async (command) => {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	if (!tab?.id) return;

	if (command === "swap-once") {
		await chrome.tabs.sendMessage(tab.id, { type: "swapOnce" }).catch(() => {});
		return;
	}
	if (command === "toggle-auto") {
		const on = !autoTabs.get(tab.id);
		setAuto(tab.id, on);
		await chrome.tabs.sendMessage(tab.id, { type: "setAuto", on }).catch(() => {});
		return;
	}
	if (command === "toggle-focus") {
		await chrome.tabs
			.sendMessage(tab.id, { type: "toggleFocus" })
			.catch(() => {});
	}
});

// ─── Right-click an image ────────────────────────────────────────

/**
 * Opens the swapped image full-size in its own tab.
 *
 * The tab is an extension page rather than a `data:` URL: Chrome refuses to
 * navigate a top-level document to data:, so the swap has to happen inside a
 * page we control. That also gives the swap somewhere to report failure —
 * "no face", "server down" — instead of opening a blank tab.
 *
 * Registration is idempotent: creating an existing id throws, and the menu
 * persists across worker restarts, so the error is simply ignored.
 */
const SWAP_IMAGE_MENU = "lab-swap-image";

chrome.contextMenus.create(
	{
		id: SWAP_IMAGE_MENU,
		title: "Swap face in this image",
		contexts: ["image"],
	},
	() => {
		// Expected on every start after the first; nothing to report.
		void chrome.runtime.lastError;
	},
);

chrome.contextMenus.onClicked.addListener(async (info) => {
	if (info.menuItemId !== SWAP_IMAGE_MENU || !info.srcUrl) return;
	// srcUrl can be a data: URI; the server decodes those too, so this one
	// path covers both http(s) images and inline ones.
	const key = "swap-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
	try {
		await chrome.storage.session.set({
			[key]: { src: info.srcUrl, referer: info.pageUrl || "" },
		});
	} catch (e) {
		console.error("could not stash image", e);
		return;
	}
	await chrome.tabs.create({
		url: chrome.runtime.getURL("viewer.html?k=" + encodeURIComponent(key)),
	});
});

// First run: land on the settings page, because the default server address is
// a guess and the face is not chosen yet.
chrome.runtime.onInstalled.addListener((details) => {
	if (details.reason === "install") chrome.runtime.openOptionsPage();
});
