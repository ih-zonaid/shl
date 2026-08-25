/**
 * Port of the Android lab browser's injected script (LabScript.java).
 *
 * Same primitive, same loop guards. The differences are all Chrome's:
 *
 *   - This runs in an isolated world, so our state is invisible to the page.
 *     Only the data-lab-* attributes are shared, exactly as on Android.
 *   - There is no __labBridge. Batches go out over chrome.runtime.sendMessage,
 *     which returns a promise, so the auto queue awaits its own batch instead
 *     of needing Java to call back into __labAutoDone.
 *   - Nothing here fetches. A content-script fetch is bound by the page's CORS
 *     policy; the service worker's is not. So the worker does all the network.
 */
(() => {
	if (window.__labInstalled) return;
	window.__labInstalled = true;

	/**
	 * Every tunable now comes from the settings page. Defaults are in place
	 * from the first line so nothing has to await a read before it can measure
	 * an image; the stored values land a tick later and, because the numbers
	 * are only ever read at the moment they are used, take effect immediately.
	 */
	let cfg = labMerge(null);

	const ready = chrome.storage.local.get("cfg").then(({ cfg: stored }) => {
		cfg = labMerge(stored);
	});

	// Saving in the settings page reaches open tabs without a reload.
	chrome.storage.onChanged.addListener((changes, area) => {
		if (area === "local" && changes.cfg) cfg = labMerge(changes.cfg.newValue);
	});

	let seq = 0;
	let busy = false;
	let videoTarget = null;

	// ─── Swap primitive ───────────────────────────────────────────

	function idOf(el) {
		let id = el.getAttribute("data-lab-id");
		if (!id) {
			id = "lab" + seq++;
			el.setAttribute("data-lab-id", id);
		}
		return id;
	}

	function srcOf(el) {
		return el.currentSrc || el.src || "";
	}

	/**
	 * data-lab-done is the loop guard: this sets it, and every path that could
	 * re-enqueue an element checks it. Without that, writing a data: URI into
	 * src trips our own attribute observer and swaps forever.
	 */
	function applySwap(id, uri) {
		const el = document.querySelector('[data-lab-id="' + id + '"]');
		if (!el) return false;
		// <picture><source srcset> outranks img.src, so the sources have to go
		// or the browser re-resolves straight back to the original.
		const p = el.parentElement;
		if (p && p.tagName === "PICTURE") {
			for (const s of p.querySelectorAll("source")) s.remove();
		}
		el.removeAttribute("srcset");
		el.removeAttribute("sizes");
		try {
			el.srcset = "";
		} catch {}
		el.src = uri;
		el.setAttribute("data-lab-done", "1");
		return true;
	}

	function applyAll(results) {
		if (!results) return 0;
		let applied = 0;
		for (const [id, uri] of Object.entries(results)) {
			if (uri && applySwap(id, uri)) applied++;
		}
		return applied;
	}

	function eligible(el) {
		if (!el.isConnected) return false;
		if (el.getAttribute("data-lab-done") === "1") return false;
		const s = srcOf(el);
		if (!s || s.startsWith("data:")) return false;
		const r = el.getBoundingClientRect();
		return r.width >= cfg.minSize && r.height >= cfg.minSize;
	}

	function onScreen(el, margin) {
		const r = el.getBoundingClientRect();
		return r.bottom > -margin && r.top < window.innerHeight + margin;
	}

	// ─── One-shot ─────────────────────────────────────────────────

	function collect() {
		const out = [];
		for (const im of document.querySelectorAll("img")) {
			if (out.length >= cfg.maxImages) break;
			if (!eligible(im) || !onScreen(im, 0)) continue;
			out.push({ id: idOf(im), src: srcOf(im) });
		}
		return out;
	}

	/**
	 * A visible video wins over images — on a reel page the images are avatars
	 * and thumbnails, which is never what the shortcut meant.
	 */
	async function swapOnce() {
		if (busy) return { ok: false, msg: "Busy" };
		busy = true;
		try {
			const capture = captureVideo();
			if (capture.ok) return await swapFrame(capture.frame);
			if (capture.err !== "novideo") {
				// A video is there but unreadable: say so rather than silently
				// swapping the avatars instead.
				return { ok: false, msg: "Frame capture failed: " + capture.err };
			}

			const items = collect();
			if (!items.length) return { ok: false, msg: "No swappable images in view" };

			const res = await chrome.runtime.sendMessage({
				type: "swap",
				items,
				referer: location.href,
			});
			if (!res || res.error) {
				return { ok: false, msg: "Swap failed: " + (res && res.error) };
			}
			const applied = applyAll(res.results);
			return {
				ok: true,
				msg:
					applied === 0
						? "No faces found in " + items.length + " image(s)"
						: "Swapped " + applied + " of " + items.length,
			};
		} finally {
			busy = false;
		}
	}

	// ─── Auto mode ────────────────────────────────────────────────

	let auto = null;

	function startAuto() {
		if (auto) {
			auto.rescan();
			return;
		}

		let queue = [];
		let inFlight = false;
		let timer = null;

		function enqueue(el) {
			if (!eligible(el)) return;
			if (queue.includes(el)) return;
			queue.push(el);
			// Backpressure: the oldest entries have scrolled away by now.
			while (queue.length > cfg.maxQueue) queue.shift();
			schedule();
		}

		function schedule() {
			if (timer || inFlight) return;
			timer = setTimeout(() => {
				timer = null;
				void drain();
			}, cfg.debounceMs);
		}

		async function drain() {
			if (inFlight || !queue.length) return;
			const items = [];
			while (queue.length && items.length < cfg.batch) {
				const el = queue.shift();
				if (!eligible(el) || !onScreen(el, cfg.marginPx)) continue;
				items.push({ id: idOf(el), src: srcOf(el) });
			}
			if (!items.length) return;

			inFlight = true;
			try {
				const res = await chrome.runtime.sendMessage({
					type: "swap",
					items,
					referer: location.href,
				});
				if (res && res.results) applyAll(res.results);
			} catch {
				// Worker restarted or the tab is going away; the next scroll retries.
			} finally {
				inFlight = false;
				if (queue.length) schedule();
			}
		}

		const io = new IntersectionObserver(
			(entries) => {
				for (const e of entries) if (e.isIntersecting) enqueue(e.target);
			},
			{ rootMargin: cfg.marginPx + "px" },
		);

		const watched = new WeakSet();
		function watch(el) {
			if (watched.has(el)) return;
			watched.add(el);
			io.observe(el);
		}
		function scan(root) {
			if (!root || !root.querySelectorAll) return;
			if (root.tagName === "IMG") {
				watch(root);
				return;
			}
			for (const im of root.querySelectorAll("img")) watch(im);
		}

		const mo = new MutationObserver((muts) => {
			for (const m of muts) {
				if (m.type === "attributes") {
					const t = m.target;
					if (!t || t.tagName !== "IMG") continue;
					const s = srcOf(t);
					// Our own write — ignoring it is what stops the infinite loop.
					if (!s || s.startsWith("data:")) continue;
					// A real src change means this element is recycled: swap it again.
					t.removeAttribute("data-lab-done");
					watch(t);
					if (onScreen(t, cfg.marginPx)) enqueue(t);
				} else {
					for (const n of m.addedNodes) if (n.nodeType === 1) scan(n);
				}
			}
		});
		mo.observe(document.documentElement, {
			childList: true,
			subtree: true,
			attributes: true,
			attributeFilter: ["src", "srcset"],
		});

		auto = {
			rescan: () => scan(document),
			stop() {
				try {
					io.disconnect();
				} catch {}
				try {
					mo.disconnect();
				} catch {}
				queue = [];
				inFlight = false;
				if (timer) clearTimeout(timer);
				auto = null;
			},
		};
		scan(document);
	}

	function stopAuto() {
		if (auto) auto.stop();
	}

	// ─── Video frames ─────────────────────────────────────────────

	function largestVideo(minSide) {
		let best = null;
		let area = 0;
		for (const v of document.querySelectorAll("video")) {
			const r = v.getBoundingClientRect();
			if (r.width < minSide || r.height < minSide) continue;
			if (r.bottom < 0 || r.top > window.innerHeight) continue;
			const a = r.width * r.height;
			if (a > area) {
				area = a;
				best = v;
			}
		}
		return best;
	}

	/**
	 * This works at all because reels play through MSE: the page appends the
	 * bytes itself and the element's src is a blob: URL it created, which is
	 * same-origin, so the canvas is not tainted. A plain cross-origin
	 * <video src> throws SecurityError here, and DRM draws black — both are
	 * reported back rather than guessed at.
	 */
	function captureVideo() {
		const best = largestVideo(50);
		if (!best) return { ok: false, err: "novideo" };
		if (!best.videoWidth || !best.videoHeight) return { ok: false, err: "nometa" };
		videoTarget = best;

		const s = Math.min(
			1,
			cfg.frameMaxPx / Math.max(best.videoWidth, best.videoHeight),
		);
		const c = document.createElement("canvas");
		c.width = Math.round(best.videoWidth * s);
		c.height = Math.round(best.videoHeight * s);
		const ctx = c.getContext("2d");
		try {
			ctx.drawImage(best, 0, 0, c.width, c.height);
		} catch (e) {
			return { ok: false, err: "draw: " + e };
		}

		// getImageData throws the same SecurityError as toDataURL but over a
		// 32px patch, so it doubles as the taint probe and the black test.
		try {
			const px = ctx.getImageData(
				Math.max(0, (c.width >> 1) - 16),
				Math.max(0, (c.height >> 1) - 16),
				32,
				32,
			).data;
			let lit = false;
			for (let k = 0; k < px.length; k += 4) {
				if (px[k] > 12 || px[k + 1] > 12 || px[k + 2] > 12) {
					lit = true;
					break;
				}
			}
			if (!lit) return { ok: false, err: "black" };
		} catch {
			return { ok: false, err: "tainted" };
		}

		try {
			return { ok: true, frame: c.toDataURL("image/jpeg", cfg.frameQuality) };
		} catch {
			return { ok: false, err: "tainted" };
		}
	}

	/** Pins the swapped frame over the player it came from. */
	function showFrame(uri) {
		const v = videoTarget;
		if (!v || !v.isConnected) return false;
		const r = v.getBoundingClientRect();

		let ov = document.getElementById("__labOverlay");
		if (!ov) {
			ov = document.createElement("img");
			ov.id = "__labOverlay";
			document.body.appendChild(ov);
		}
		ov.src = uri;
		// pointer-events:none so a click still reaches the player underneath.
		ov.style.cssText =
			"position:fixed;z-index:2147483647;pointer-events:none;object-fit:contain;" +
			"left:" +
			r.left +
			"px;top:" +
			r.top +
			"px;width:" +
			r.width +
			"px;height:" +
			r.height +
			"px";

		// A frozen frame pinned over moving video or a scrolled-away player is
		// worse than no frame at all.
		const kill = () => {
			const o = document.getElementById("__labOverlay");
			if (o) o.remove();
		};
		v.addEventListener("play", kill, { once: true });
		window.addEventListener("scroll", kill, { once: true, passive: true });
		return true;
	}

	async function swapFrame(frame) {
		const res = await chrome.runtime.sendMessage({
			type: "swapdata",
			image: frame,
		});
		if (!res || res.error) {
			return { ok: false, msg: "Swap failed: " + (res && res.error) };
		}
		if (!res.result) return { ok: false, msg: "No face found in this frame" };
		showFrame(res.result);
		return { ok: true, msg: "Frame swapped" };
	}

	// ─── Reset ────────────────────────────────────────────────────

	function reset() {
		const done = document.querySelectorAll("[data-lab-done]");
		for (const el of done) el.removeAttribute("data-lab-done");
		const o = document.getElementById("__labOverlay");
		if (o) o.remove();
		if (auto) auto.rescan();
		return {
			ok: true,
			msg: "Reset — " + done.length + " image(s) can be swapped again",
		};
	}

	// ─── Message plumbing ─────────────────────────────────────────

	chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
		switch (msg.type) {
			case "swapOnce":
				swapOnce().then(reply);
				return true;
			case "setAuto":
				if (msg.on) startAuto();
				else stopAuto();
				reply({ ok: true, msg: msg.on ? "Auto swap ON" : "Auto swap OFF" });
				return false;
			case "reset":
				reply(reset());
				return false;
			case "hasVideo":
				reply({ hasVideo: !!largestVideo(120) });
				return false;
			default:
				return false;
		}
	});

	/** Subdomains count: "facebook.com" covers "www.facebook.com". */
	function hostListed(hosts) {
		const here = location.hostname;
		return (hosts || []).some((h) => here === h || here.endsWith("." + h));
	}

	/**
	 * A fresh navigation gets a fresh content script, so this is where auto mode
	 * comes back — either because the tab was left in it, or because the site is
	 * on the settings page's list. This replaces the Android keep-alive timer.
	 */
	(async () => {
		await ready;
		let on = hostListed(cfg.autoHosts);
		try {
			const res = await chrome.runtime.sendMessage({ type: "hello" });
			if (res && res.auto) on = true;
			// Tell the worker either way, so the badge and the popup's toggle
			// agree with what the page is actually doing.
			if (on) await chrome.runtime.sendMessage({ type: "setAutoState", on: true });
		} catch {
			// No worker yet; the host list alone is enough to start.
		}
		if (on) startAuto();
	})();
})();
