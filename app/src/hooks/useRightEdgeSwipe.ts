import { useEffect, useRef } from "react";

const EDGE_ZONE_PX = 28;
const SWIPE_THRESHOLD_PX = 56;

/**
 * Opens a panel when the user swipes left starting from the right screen edge.
 * Ignores mostly-vertical gestures so chat scrolling is unaffected.
 */
export function useRightEdgeSwipe(options: {
	enabled?: boolean;
	onOpen: () => void;
}) {
	const { enabled = true, onOpen } = options;
	const onOpenRef = useRef(onOpen);
	onOpenRef.current = onOpen;

	useEffect(() => {
		if (!enabled) return;

		let startX = 0;
		let startY = 0;
		let tracking = false;

		const onTouchStart = (event: TouchEvent) => {
			if (event.touches.length !== 1) return;
			const touch = event.touches[0];
			if (touch.clientX < window.innerWidth - EDGE_ZONE_PX) return;
			startX = touch.clientX;
			startY = touch.clientY;
			tracking = true;
		};

		const onTouchMove = (event: TouchEvent) => {
			if (!tracking || event.touches.length !== 1) return;
			const touch = event.touches[0];
			const dx = touch.clientX - startX;
			const dy = touch.clientY - startY;
			if (Math.abs(dy) > Math.abs(dx) * 1.25) {
				tracking = false;
				return;
			}
			if (dx <= -SWIPE_THRESHOLD_PX) {
				tracking = false;
				onOpenRef.current();
			}
		};

		const onTouchEnd = () => {
			tracking = false;
		};

		window.addEventListener("touchstart", onTouchStart, { passive: true });
		window.addEventListener("touchmove", onTouchMove, { passive: true });
		window.addEventListener("touchend", onTouchEnd);
		window.addEventListener("touchcancel", onTouchEnd);

		return () => {
			window.removeEventListener("touchstart", onTouchStart);
			window.removeEventListener("touchmove", onTouchMove);
			window.removeEventListener("touchend", onTouchEnd);
			window.removeEventListener("touchcancel", onTouchEnd);
		};
	}, [enabled]);
}
