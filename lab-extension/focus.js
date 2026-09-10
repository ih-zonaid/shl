/**
 * Focus mode — a distraction-free, one-at-a-time viewer over an image grid.
 *
 * Adapter #1 is Google Images: it reads the result tiles already loaded in the
 * DOM, pulls the full-res URL out of each tile's /imgres link (falling back to
 * the thumbnail if that URL hotlink-blocks), and nudges the page's own infinite
 * scroll when you get near the end. Any other page falls back to "every <img>
 * currently in the DOM over ~140px".
 *
 * Self-contained on purpose: its own message listener, its own UI inside a
 * shadow root so Google's stylesheet can't touch it. Nothing here fetches or
 * talks to reel_server.py — it only ever looks at what the page already has.
 */
(() => {
	if (window.__labFocusInstalled) return;
	window.__labFocusInstalled = true;

	const MIN_SIDE = 140; // generic collector: skip icons, spacers, avatars
	const LOOKAHEAD = 4; // ask Google for more when this close to the last tile
	const ZOOM_MIN = 1;
	const ZOOM_MAX = 8;

	const isGoogleImages = () =>
		/(^|\.)google\./.test(location.hostname) &&
		/[?&](udm=2|tbm=isch)/.test(location.search);

	// ─── Collecting images ───────────────────────────────────────

	function param(href, key) {
		try {
			return new URL(href, location.href).searchParams.get(key) || "";
		} catch {
			return "";
		}
	}

	/** Google result tiles → {full, thumb, page, title, el}. Order is DOM order. */
	function collectGoogle() {
		const out = [];
		const seen = new Set();
		for (const a of document.querySelectorAll('a[href*="/imgres?"]')) {
			const full = param(a.href, "imgurl");
			const img =
				a.querySelector("img") || a.parentElement?.querySelector("img");
			const thumb = img ? img.currentSrc || img.src || "" : "";
			const key = full || thumb;
			if (!key || seen.has(key)) continue;
			// the grey data: URI Google seeds every tile with before it scrolls in
			if (!full && /^data:/.test(thumb) && thumb.length < 200) continue;
			seen.add(key);
			out.push({
				full: full || thumb,
				thumb: thumb || full,
				page: param(a.href, "imgrefurl") || a.href,
				title: img?.alt || "",
				el: a,
			});
		}
		return out;
	}

	/** Everything else: every reasonably sized <img> currently in the DOM. */
	function collectGeneric() {
		const out = [];
		const seen = new Set();
		for (const img of document.images) {
			const src = img.currentSrc || img.src || "";
			if (!src || seen.has(src)) continue;
			const w = img.naturalWidth || img.width;
			const h = img.naturalHeight || img.height;
			if (w && h && w < MIN_SIDE && h < MIN_SIDE) continue;
			seen.add(src);
			out.push({
				full: src,
				thumb: src,
				page: img.closest("a")?.href || location.href,
				title: img.alt || "",
				el: img,
			});
		}
		return out;
	}

	const collect = () => (isGoogleImages() ? collectGoogle() : collectGeneric());

	// ─── State ───────────────────────────────────────────────────

	let host = null;
	let root = null;
	let stage = null;
	let track = null;
	let imgEl = null;
	let elCount = null;
	let elTitle = null;
	let elSrc = null;
	let elRaw = null;
	let elZoom = null;
	let elSwap = null;
	let elHires = null;

	let items = [];
	let idx = 0;
	let zoom = 1;
	let panX = 0;
	let panY = 0;
	let isOpen = false;
	let armed = false; // focus mode is "on": a click on a grid tile opens it
	let singleMode = false; // showing one clicked image only, no grid set
	let loadingMore = false;
	let swapping = false;
	let drag = null;

	// ─── UI ──────────────────────────────────────────────────────

	function build() {
		host = document.createElement("div");
		host.id = "lab-focus-host";
		host.style.cssText =
			"all:initial;position:fixed;inset:0;z-index:2147483647";
		root = host.attachShadow({ mode: "open" });
		root.innerHTML = `
			<style>
				:host { all: initial; }
				.wrap { position: fixed; inset: 0; background: #0b0b0d;
					font: 13px system-ui, sans-serif; color: #eee; overflow: hidden;
					user-select: none; touch-action: none; }
				.stage { position: absolute; inset: 0; overflow: hidden; cursor: default; }
				.stage.zoomed { cursor: grab; }
				.stage.zoomed.grabbing { cursor: grabbing; }
				.track { position: absolute; inset: 0; display: flex;
					align-items: center; justify-content: center; }
				img.shot { max-width: 96vw; max-height: 92vh; object-fit: contain;
					-webkit-user-drag: none; box-shadow: 0 8px 40px rgba(0,0,0,.6); }
				.arrow { position: absolute; top: 50%; transform: translateY(-50%);
					width: 46px; height: 92px; border: 0; border-radius: 9px;
					background: rgba(255,255,255,.08); color: #fff; font-size: 26px;
					line-height: 1; cursor: pointer; }
				.arrow:hover { background: rgba(255,255,255,.2); }
				.arrow.prev { left: 12px; } .arrow.next { right: 12px; }
				.bar { position: absolute; left: 0; right: 0; top: 0; display: flex;
					gap: 12px; align-items: center; padding: 9px 14px;
					background: linear-gradient(rgba(0,0,0,.6), transparent); }
				.bar .grow { flex: 1; overflow: hidden; text-overflow: ellipsis;
					white-space: nowrap; opacity: .8; }
				.bar a { color: #9cc2ff; text-decoration: none; white-space: nowrap; }
				.bar a:hover { text-decoration: underline; }
				button.txt { background: rgba(255,255,255,.1); color: #fff; border: 0;
					border-radius: 6px; padding: 5px 10px; cursor: pointer; }
				button.txt:hover { background: rgba(255,255,255,.22); }
				button.txt:disabled { opacity: .5; cursor: default; }
				button.swap { background: #2f6fed; }
				button.swap:hover { background: #4b83f5; }
				.foot { position: absolute; left: 0; right: 0; bottom: 0; display: flex;
					gap: 10px; align-items: center; justify-content: center; padding: 9px;
					background: linear-gradient(transparent, rgba(0,0,0,.6)); }
				.count { font-variant-numeric: tabular-nums; opacity: .85; }
				.zlabel { width: 46px; text-align: center; font-variant-numeric: tabular-nums; }
				.hint { opacity: .45; font-size: 11px; margin-left: 8px; }
			</style>
			<div class="wrap">
				<div class="stage">
					<div class="track"><img class="shot" alt=""></div>
				</div>
				<button class="arrow prev" title="Previous (←)">‹</button>
				<button class="arrow next" title="Next (→)">›</button>
				<div class="bar">
					<span class="count"></span>
					<span class="grow"></span>
					<a class="src" target="_blank" rel="noreferrer noopener">source ↗</a>
					<a class="raw" target="_blank" rel="noreferrer noopener">image ↗</a>
					<button class="txt hires" title="Fetch the full-size image from its source (o)">Full res</button>
					<button class="txt swap" title="Face swap this image (s)">Swap face</button>
					<button class="txt close" title="Close (Esc)">✕</button>
				</div>
				<div class="foot">
					<button class="txt zout" title="Zoom out (−)">−</button>
					<span class="zlabel">100%</span>
					<button class="txt zin" title="Zoom in (+)">+</button>
					<span class="hint">← → slide · wheel ± zoom · o full-res · s swap · Esc close</span>
				</div>
			</div>`;

		stage = root.querySelector(".stage");
		track = root.querySelector(".track");
		imgEl = root.querySelector("img.shot");
		elCount = root.querySelector(".count");
		elTitle = root.querySelector(".grow");
		elSrc = root.querySelector("a.src");
		elRaw = root.querySelector("a.raw");
		elZoom = root.querySelector(".zlabel");
		elSwap = root.querySelector(".swap");
		elHires = root.querySelector(".hires");

		root.querySelector(".prev").addEventListener("click", () => go(-1));
		root.querySelector(".next").addEventListener("click", () => go(1));
		root.querySelector(".close").addEventListener("click", () => setArmed(false));
		elSwap.addEventListener("click", swapFace);
		elHires.addEventListener("click", toggleHires);
		root.querySelector(".zin").addEventListener("click", () => setZoom(zoom * 1.4));
		root.querySelector(".zout").addEventListener("click", () => setZoom(zoom / 1.4));

		stage.addEventListener("wheel", onWheel, { passive: false });
		stage.addEventListener("pointerdown", onPointerDown);
		stage.addEventListener("pointermove", onPointerMove);
		stage.addEventListener("pointerup", onPointerUp);
		stage.addEventListener("pointercancel", onPointerUp);
		stage.addEventListener("dblclick", (e) =>
			setZoom(zoom > 1 ? 1 : 2.5, e.clientX, e.clientY),
		);

		document.documentElement.appendChild(host);
	}

	// ─── Rendering ───────────────────────────────────────────────

	function applyTransform() {
		imgEl.style.transform =
			"translate(" + panX + "px," + panY + "px) scale(" + zoom + ")";
		imgEl.style.transition = drag ? "none" : "transform .12s ease";
		stage.classList.toggle("zoomed", zoom > 1);
	}

	function render(dir) {
		const it = items[idx];
		if (!it) return;

		zoom = 1;
		panX = panY = 0;
		applyTransform();

		showCurrent();

		const many = items.length > 1;
		elCount.textContent = many ? idx + 1 + " / " + items.length : "";
		root.querySelector(".prev").style.display = many ? "" : "none";
		root.querySelector(".next").style.display = many ? "" : "none";
		elTitle.textContent = it.title || "";
		elSrc.href = it.page || "#";
		elSrc.style.display = it.page ? "" : "none";
		elRaw.href = it.full || "#";
		updateSwapBtn();
		updateHiresBtn();

		if (dir) {
			track.style.transition = "none";
			track.style.transform = "translateX(" + dir * 60 + "px)";
			requestAnimationFrame(() => {
				track.style.transition = "transform .18s ease";
				track.style.transform = "translateX(0)";
			});
		}

		preload();
		maybeLoadMore();
	}

	/**
	 * What goes in the <img>:
	 *   - the swapped result, if there is one and it's not toggled off;
	 *   - otherwise the page's own thumbnail — no network — by default;
	 *   - the full-size source image only once you ask for it (the Full res
	 *     button / `o`), falling back to the thumbnail if that URL won't load.
	 */
	function showCurrent() {
		const it = items[idx];
		if (!it) return;
		const swapped = it.swap && !it.showOrig;
		imgEl.onerror = () => {
			if (!swapped && it.hires && it.thumb && imgEl.src !== it.thumb) {
				it.hires = false;
				imgEl.src = it.thumb;
				updateHiresBtn();
				toast("Full-size image wouldn't load — showing the page thumbnail");
			}
		};
		imgEl.src = swapped ? it.swap : it.hires ? it.full : it.thumb;
	}

	function updateHiresBtn() {
		if (!elHires) return;
		const it = items[idx];
		const has = it && it.full && it.full !== it.thumb;
		elHires.style.display = has ? "" : "none";
		if (has) elHires.textContent = it.hires ? "Thumbnail" : "Full res";
	}

	function toggleHires() {
		const it = items[idx];
		if (!it || !it.full || it.full === it.thumb) return;
		it.hires = !it.hires;
		showCurrent();
		updateHiresBtn();
	}

	function preload() {
		// Thumbnails only — they're already in the page, so this is ~free and
		// keeps the default view network-silent.
		for (const j of [idx + 1, idx + 2, idx - 1]) {
			const it = items[j];
			if (it) new Image().src = it.thumb || it.full;
		}
	}

	// ─── Face swap ───────────────────────────────────────────────

	/**
	 * Swap whichever resolution is on screen: the page thumbnail by default
	 * (fast, and gstatic never hotlink-blocks the server), or the full-size
	 * source if you've asked for it with Full res. The server downloads by
	 * URL, so a data: source can't be swapped — fall through to the other one.
	 */
	function pickSwapUrl(it) {
		const order = it.hires ? [it.full, it.thumb] : [it.thumb, it.full];
		return order.find((u) => u && !u.startsWith("data:")) || "";
	}

	function updateSwapBtn() {
		if (!elSwap) return;
		if (swapping) {
			elSwap.textContent = "Swapping…";
			elSwap.disabled = true;
			return;
		}
		elSwap.disabled = false;
		const it = items[idx];
		elSwap.textContent = it && it.swap
			? it.showOrig
				? "Show swapped"
				: "Show original"
			: "Swap face";
	}

	async function swapFace() {
		if (swapping || !items.length) return;
		const it = items[idx];

		// Already have a result for this one — the button just flips the view.
		if (it.swap) {
			it.showOrig = !it.showOrig;
			showCurrent();
			updateSwapBtn();
			return;
		}

		const url = pickSwapUrl(it);
		if (!url) {
			toast("Can't swap this one — it has no downloadable URL");
			return;
		}

		swapping = true;
		updateSwapBtn();
		try {
			const res = await chrome.runtime.sendMessage({
				type: "swap",
				items: [{ id: "focus", src: url }],
				referer: it.page || location.href,
			});
			if (!res || res.error) {
				toast("Swap failed: " + ((res && res.error) || "no response"));
				return;
			}
			const uri = res.results && res.results.focus;
			if (!uri) {
				toast("No face found in this image");
				return;
			}
			it.swap = uri;
			it.showOrig = false;
			showCurrent();
		} finally {
			swapping = false;
			updateSwapBtn();
		}
	}

	// ─── Navigation ──────────────────────────────────────────────

	function go(delta) {
		if (!items.length) return;
		const next = idx + delta;
		if (next < 0 || next >= items.length) {
			if (next >= items.length) maybeLoadMore();
			return;
		}
		idx = next;
		render(delta);
	}

	/** Google appends tiles as you scroll; drive that when we run low. */
	function maybeLoadMore() {
		if (singleMode) return; // one clicked image — there is no "more"
		if (!isGoogleImages()) {
			refreshFromDom();
			return;
		}
		if (loadingMore || idx < items.length - LOOKAHEAD) return;
		loadingMore = true;
		const y = scrollY;
		scrollTo(0, document.body.scrollHeight);
		const more = [
			...document.querySelectorAll("input, button, div[role=button]"),
		].find((el) =>
			/more results/i.test(el.textContent || el.value || ""),
		);
		more?.click();
		setTimeout(() => {
			scrollTo(0, y);
			refreshFromDom();
			loadingMore = false;
		}, 900);
	}

	function refreshFromDom() {
		const fresh = collect();
		if (fresh.length > items.length) {
			items = fresh;
			elCount.textContent = idx + 1 + " / " + items.length;
		}
	}

	// ─── Zoom & pan ──────────────────────────────────────────────

	function setZoom(z, cx, cy) {
		z = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, z));
		if (cx != null && imgEl) {
			const r = imgEl.getBoundingClientRect();
			const ox = cx - (r.left + r.width / 2);
			const oy = cy - (r.top + r.height / 2);
			const k = z / zoom;
			panX = ox * (1 - k) + panX * k;
			panY = oy * (1 - k) + panY * k;
		}
		zoom = z;
		if (zoom === 1) panX = panY = 0;
		applyTransform();
		elZoom.textContent = Math.round(zoom * 100) + "%";
	}

	function onWheel(e) {
		e.preventDefault();
		setZoom(zoom * (e.deltaY < 0 ? 1.2 : 1 / 1.2), e.clientX, e.clientY);
	}

	function onPointerDown(e) {
		if (e.button) return;
		stage.setPointerCapture?.(e.pointerId);
		drag = {
			x0: e.clientX,
			y0: e.clientY,
			panX0: panX,
			panY0: panY,
			mode: zoom > 1 ? "pan" : "slide",
			moved: false,
		};
		if (drag.mode === "pan") stage.classList.add("grabbing");
	}

	function onPointerMove(e) {
		if (!drag) return;
		const dx = e.clientX - drag.x0;
		const dy = e.clientY - drag.y0;
		if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
		if (drag.mode === "pan") {
			panX = drag.panX0 + dx;
			panY = drag.panY0 + dy;
			applyTransform();
		} else {
			track.style.transition = "none";
			track.style.transform = "translateX(" + dx + "px)";
		}
	}

	function onPointerUp(e) {
		if (!drag) return;
		const dx = e.clientX - drag.x0;
		const wasDrag = drag;
		stage.classList.remove("grabbing");
		drag = null;

		if (wasDrag.mode === "slide") {
			track.style.transition = "transform .18s ease";
			track.style.transform = "translateX(0)";
			const threshold = Math.min(120, innerWidth * 0.15);
			if (dx <= -threshold) go(1);
			else if (dx >= threshold) go(-1);
			else if (!wasDrag.moved && (e.target === stage || e.target === track))
				close();
		}
	}

	// ─── Open / close ────────────────────────────────────────────

	function firstVisibleIndex() {
		for (let i = 0; i < items.length; i++) {
			const el = items[i].el;
			if (!el || !el.isConnected) continue;
			const r = el.getBoundingClientRect();
			if (r.bottom > 60 && r.top < innerHeight) return i;
		}
		return 0;
	}

	/** Show the overlay at a known index. Assumes items[] is already fresh. */
	function openIndexNow(i) {
		if (!items.length) return;
		hideHover();
		idx = Math.max(0, Math.min(items.length - 1, i));
		if (!host) build();
		host.style.display = "";
		isOpen = true;
		document.documentElement.style.overflow = "hidden";
		render(0);
	}

	function open(startIdx) {
		singleMode = false;
		items = collect();
		if (!items.length) {
			toast("Focus: no images found on this page");
			return;
		}
		openIndexNow(startIdx == null ? firstVisibleIndex() : startIdx);
	}

	/** Build one item straight from a clicked grid element, or null. */
	function itemFromEl(target) {
		const a = target.closest?.('a[href*="/imgres?"]');
		const img =
			(a && a.querySelector("img")) ||
			(target.tagName === "IMG" ? target : null) ||
			target.closest?.("a, figure, li, div")?.querySelector?.("img");
		const thumb = img ? img.currentSrc || img.src || "" : "";
		const full = a ? param(a.href, "imgurl") : thumb;
		if (!full && !thumb) return null; // click wasn't on an image tile
		return {
			full: full || thumb,
			thumb: thumb || full,
			page: a
				? param(a.href, "imgrefurl") || a.href
				: target.closest?.("a")?.href || location.href,
			title: img?.alt || "",
			el: a || img || target,
		};
	}

	/** Open the viewer on one picked tile — in the grid set if we can place it. */
	function openForEl(el) {
		const picked = itemFromEl(el);
		if (!picked) return;
		hideHover();
		const all = collect();
		let i = all.findIndex(
			(it) => it.full === picked.full || it.thumb === picked.thumb,
		);
		if (i >= 0) {
			// Part of the grid set — open there, keep next/prev.
			singleMode = false;
			items = all;
		} else {
			// Couldn't place it — show exactly this one, nothing else.
			singleMode = true;
			items = [picked];
			i = 0;
		}
		openIndexNow(i);
	}

	/** Capture-phase: while armed, a tile click opens focus instead of Google. */
	function onGridClick(e) {
		if (!armed || isOpen || e.button) return;
		if (e.target.closest?.("#lab-focus-fab, #lab-focus-hover")) return;
		if (!itemFromEl(e.target)) return; // not an image tile — let it through
		e.preventDefault();
		e.stopPropagation();
		e.stopImmediatePropagation();
		openForEl(e.target);
	}

	// ─── Hover button ────────────────────────────────────────────

	let hoverBtn = null;
	let hoverTile = null;

	/** The result tile at an event target / point, seeing through overlays. */
	function tileOf(target, x, y) {
		const check = (el) => {
			if (!el || el.nodeType !== 1) return null;
			if (el.id === "lab-focus-hover" || el.id === "lab-focus-fab") return null;
			if (el.closest?.("#lab-focus-host")) return null;
			const a = el.closest?.('a[href*="/imgres?"]');
			if (a) return a;
			if (el.tagName === "IMG" && (el.naturalWidth || el.width) >= 90)
				return el.closest("a") || el;
			return null;
		};
		let hit = check(target);
		if (!hit && x != null) {
			for (const el of document.elementsFromPoint(x, y)) {
				hit = check(el);
				if (hit) break;
			}
		}
		return hit;
	}

	function ensureHoverBtn() {
		if (hoverBtn) return hoverBtn;
		hoverBtn = document.createElement("button");
		hoverBtn.id = "lab-focus-hover";
		hoverBtn.type = "button";
		hoverBtn.textContent = "⛶ Focus";
		hoverBtn.style.cssText =
			"position:absolute;z-index:2147483640;display:none;" +
			"padding:4px 8px;border:0;border-radius:6px;background:rgba(18,18,20,.88);" +
			"color:#fff;font:12px/1 system-ui,sans-serif;cursor:pointer;" +
			"box-shadow:0 2px 8px rgba(0,0,0,.45)";
		const grab = (e) => {
			e.preventDefault();
			e.stopPropagation();
			e.stopImmediatePropagation();
		};
		hoverBtn.addEventListener("mousedown", grab, true);
		hoverBtn.addEventListener("click", (e) => {
			grab(e);
			if (hoverTile) openForEl(hoverTile);
		});
		document.documentElement.appendChild(hoverBtn);
		return hoverBtn;
	}

	function hideHover() {
		if (hoverBtn) hoverBtn.style.display = "none";
		hoverTile = null;
	}

	function onHover(e) {
		if (isOpen || !isGoogleImages()) return;
		if (e.target === hoverBtn) return; // stay put while pointer is on it
		const tile = tileOf(e.target, e.clientX, e.clientY);
		if (!tile) {
			hideHover();
			return;
		}
		const r = tile.getBoundingClientRect();
		if (r.width < 70 || r.height < 70) {
			hideHover();
			return;
		}
		hoverTile = tile;
		const b = ensureHoverBtn();
		b.style.left = r.left + scrollX + 6 + "px";
		b.style.top = r.top + scrollY + 6 + "px";
		b.style.display = "block";
	}

	function close() {
		isOpen = false;
		if (host) host.style.display = "none";
		document.documentElement.style.overflow = "";
	}

	/** Turn focus mode on/off. Arming also opens it at the first visible tile. */
	function setArmed(on) {
		armed = on;
		updateFab();
		if (on) {
			open();
			toast("Focus mode on — click any image, or ✕ to leave");
		} else {
			close();
			toast("Focus mode off");
		}
	}

	function toggle() {
		setArmed(!armed);
	}

	function onKey(e) {
		if (!isOpen) {
			// On the grid, Esc leaves focus mode entirely.
			if (armed && e.key === "Escape") {
				setArmed(false);
				e.preventDefault();
			}
			return;
		}
		switch (e.key) {
			case "ArrowRight":
			case " ":
				go(1);
				break;
			case "ArrowLeft":
				go(-1);
				break;
			case "Escape":
			case "f":
			case "F":
				close();
				break;
			case "+":
			case "=":
				setZoom(zoom * 1.3);
				break;
			case "-":
			case "_":
				setZoom(zoom / 1.3);
				break;
			case "0":
				setZoom(1);
				break;
			case "s":
			case "S":
				swapFace();
				break;
			case "o":
			case "O":
				toggleHires();
				break;
			default:
				return;
		}
		e.preventDefault();
		e.stopPropagation();
	}

	let toastEl = null;
	function toast(text) {
		clearTimeout(toast._t);
		if (!toastEl) {
			toastEl = document.createElement("div");
			toastEl.style.cssText =
				"position:fixed;left:50%;bottom:24px;transform:translateX(-50%);" +
				"z-index:2147483647;background:#222;color:#fff;padding:9px 14px;" +
				"border-radius:8px;font:13px system-ui,sans-serif;box-shadow:0 4px 16px rgba(0,0,0,.4)";
			document.documentElement.appendChild(toastEl);
		}
		toastEl.textContent = text;
		toastEl.style.display = "";
		toast._t = setTimeout(() => (toastEl.style.display = "none"), 2200);
	}

	// ─── Entry points ────────────────────────────────────────────

	function updateFab() {
		const b = document.getElementById("lab-focus-fab");
		if (!b) return;
		b.textContent = armed ? "⛶ Focus: on" : "⛶ Focus";
		b.style.background = armed ? "#1a7f37" : "#2f6fed";
	}

	function addFab() {
		if (!isGoogleImages() || document.getElementById("lab-focus-fab")) return;
		const b = document.createElement("button");
		b.id = "lab-focus-fab";
		b.title = "Toggle focus mode (Alt+Shift+F)";
		b.style.cssText =
			"position:fixed;right:16px;bottom:16px;z-index:2147483646;" +
			"padding:10px 15px;border:0;border-radius:999px;background:#2f6fed;" +
			"color:#fff;font:13px/1 system-ui,sans-serif;cursor:pointer;" +
			"box-shadow:0 4px 16px rgba(0,0,0,.35)";
		b.addEventListener("click", () => setArmed(!armed));
		document.documentElement.appendChild(b);
		updateFab();
	}

	window.addEventListener("keydown", onKey, true);
	// On window, not document: a window-phase capture listener runs before any
	// capture listener Google bound to document, so we get first refusal.
	window.addEventListener("click", onGridClick, true);
	window.addEventListener("mouseover", onHover, true);
	window.addEventListener("scroll", hideHover, { passive: true });

	chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
		if (msg.type === "toggleFocus") {
			toggle();
			reply?.({ ok: true, armed });
		}
		return false;
	});

	addFab();
	// Google swaps results in without a full reload on some in-page searches;
	// re-add the button if its host gets torn out. Coalesced so a scroll storm
	// of mutations costs one check per frame, not thousands.
	let fabQueued = false;
	new MutationObserver(() => {
		if (fabQueued) return;
		fabQueued = true;
		requestAnimationFrame(() => {
			fabQueued = false;
			addFab();
		});
	}).observe(document.documentElement, { childList: true, subtree: true });
})();
