/**
 * The floating buttons from LabService.java, as a popup.
 *
 * Actions only. Anything you set once and forget — the server address, the
 * face, the size and batch limits — lives on the settings page instead, the
 * way the gear FAB opened a sheet rather than growing more buttons.
 *
 * The Android version polled the page every 2s to decide whether to show the
 * reel button. A popup only exists while it is open, so it just asks once.
 */

const $ = (id) => document.getElementById(id);
const status = $("status");

let tabId = null;
let autoOn = false;

function say(text) {
	status.textContent = text || "";
}

async function toContent(msg) {
	try {
		return await chrome.tabs.sendMessage(tabId, msg);
	} catch {
		say("Not available on this page — try a normal http(s) tab.");
		return null;
	}
}

function paintAuto() {
	const b = $("auto");
	b.textContent = "Auto swap: " + (autoOn ? "on" : "off");
	b.classList.toggle("on", autoOn);
}

async function init() {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	tabId = tab?.id ?? null;
	if (tabId == null) return;

	const state = await chrome.runtime.sendMessage({ type: "getAuto", tabId });
	autoOn = !!(state && state.auto);
	paintAuto();

	// Only offer the render button when the page actually has a video — on a
	// page of photos the render side has nothing to say.
	const res = await chrome.tabs
		.sendMessage(tabId, { type: "hasVideo" })
		.catch(() => null);
	if (res && res.hasVideo) $("reel").hidden = false;
}

$("once").addEventListener("click", async () => {
	say("Swapping…");
	const res = await toContent({ type: "swapOnce" });
	if (res) say(res.msg);
});

$("auto").addEventListener("click", async () => {
	autoOn = !autoOn;
	await chrome.runtime.sendMessage({ type: "setAutoState", tabId, on: autoOn });
	const res = await toContent({ type: "setAuto", on: autoOn });
	paintAuto();
	if (res) say(res.msg);
});

$("reset").addEventListener("click", async () => {
	const res = await toContent({ type: "reset" });
	if (res) say(res.msg);
});

$("focus").addEventListener("click", async () => {
	const res = await toContent({ type: "toggleFocus" });
	if (res) {
		say(res.armed ? "Focus mode on" : "Focus mode off");
		window.close();
	}
});

$("reel").addEventListener("click", async () => {
	const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
	if (!tab?.url) return;
	say("Sending cookies and opening…");
	const res = await chrome.runtime.sendMessage({ type: "openReel", url: tab.url });
	if (res && res.error) say(res.error);
	else window.close();
});

$("settings").addEventListener("click", () => {
	chrome.runtime.openOptionsPage();
	window.close();
});

void init();
