import "./Emulator.scss";
import Page from "components/Page";
import { getBaseServerUrl } from "lib/settings";
import { useEffect, useRef, useState } from "react";

interface VideoInfo {
	serial: string;
	width: number;
	height: number;
	codec: string;
}

type Status =
	| { state: "connecting" }
	| { state: "connected"; info: VideoInfo }
	| { state: "error"; message: string };

export default function EmulatorPage() {
	const [status, setStatus] = useState<Status>({ state: "connecting" });
	const canvasRef = useRef<HTMLCanvasElement | null>(null);
	const wsRef = useRef<WebSocket | null>(null);
	const decoderRef = useRef<VideoDecoder | null>(null);
	const configRef = useRef<Uint8Array | null>(null);

	useEffect(() => {
		let cancelled = false;

		async function run() {
			const base = await getBaseServerUrl();
			if (cancelled) return;
			const url = new URL(base);
			url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
			url.pathname = "/emulator/ws";
			connect(url.toString());
		}

		function connect(url: string) {
			const ws = new WebSocket(url);
			ws.binaryType = "arraybuffer";
			wsRef.current = ws;

			ws.onopen = () => setStatus({ state: "connecting" });
			ws.onmessage = (ev) => {
				if (typeof ev.data === "string") {
					handleJson(ev.data);
				} else {
					handleVideo(new Uint8Array(ev.data));
				}
			};
			ws.onclose = () => {
				if (!cancelled) {
					setStatus({
						state: "error",
						message: "Stream closed — reload to reconnect.",
					});
				}
			};
			ws.onerror = () => {
				setStatus({
					state: "error",
					message:
						"WebSocket error — is the emulator running and is --emulator enabled on the host?",
				});
			};
		}

		function handleJson(raw: string) {
			let msg: {
				t?: string;
				width?: number;
				height?: number;
				serial?: string;
				codec?: string;
				message?: string;
			};
			try {
				msg = JSON.parse(raw);
			} catch {
				return;
			}
			if (msg.t === "hello") {
				setStatus({
					state: "connected",
					info: {
						serial: msg.serial ?? "",
						width: msg.width ?? 0,
						height: msg.height ?? 0,
						codec: msg.codec ?? "h264",
					},
				});
			} else if (msg.t === "error") {
				setStatus({ state: "error", message: msg.message ?? "Server error" });
			}
		}

		function handleVideo(data: Uint8Array) {
			if (isConfiguration(data)) {
				try {
					configureDecoder(data);
				} catch (err) {
					setStatus({
						state: "error",
						message: err instanceof Error ? err.message : String(err),
					});
				}
				return;
			}
			decodeChunk(data, isKeyframe(data));
		}

		function configureDecoder(configData: Uint8Array) {
			if (typeof VideoDecoder === "undefined") {
				throw new Error("WebCodecs VideoDecoder not supported in this browser");
			}
			const decoder = new VideoDecoder({
				output: (frame) => {
					const canvas = canvasRef.current;
					if (!canvas) {
						frame.close();
						return;
					}
					try {
						canvas.width = frame.displayWidth;
						canvas.height = frame.displayHeight;
						const ctx = canvas.getContext("2d");
						if (ctx)
							ctx.drawImage(
								frame,
								0,
								0,
								frame.displayWidth,
								frame.displayHeight,
							);
					} finally {
						frame.close();
					}
				},
				error: (e) => {
					setStatus({ state: "error", message: `Video decoder: ${e.message}` });
				},
			});
			const codec = parseAvcCodec(configData);
			decoder.configure({ codec, optimizeForLatency: true });
			decoderRef.current?.close();
			decoderRef.current = decoder;
			configRef.current = configData;
		}

		function decodeChunk(data: Uint8Array, keyframe: boolean) {
			const decoder = decoderRef.current;
			const config = configRef.current;
			if (!decoder) return;
			try {
				if (keyframe && config) {
					const combined = new Uint8Array(config.length + data.length);
					combined.set(config, 0);
					combined.set(data, config.length);
					decoder.decode(
						new EncodedVideoChunk({
							type: "key",
							timestamp: 0,
							data: combined,
						}),
					);
					configRef.current = null;
					return;
				}
				decoder.decode(
					new EncodedVideoChunk({
						type: keyframe ? "key" : "delta",
						timestamp: 0,
						data,
					}),
				);
			} catch {
				// transient decode errors are non-fatal
			}
		}

		void run();
		return () => {
			cancelled = true;
			wsRef.current?.close();
			decoderRef.current?.close();
			decoderRef.current = null;
		};
	}, []);

	function send(obj: unknown) {
		const ws = wsRef.current;
		if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(obj));
	}

	function sendTouch(e: React.PointerEvent<HTMLCanvasElement>) {
		const canvas = canvasRef.current;
		if (!canvas) return;
		const info = status.state === "connected" ? status.info : null;
		if (!info) return;
		const rect = canvas.getBoundingClientRect();
		if (rect.width === 0 || rect.height === 0) return;
		const x = ((e.clientX - rect.left) / rect.width) * info.width;
		const y = ((e.clientY - rect.top) / rect.height) * info.height;
		send({
			t: "touch",
			action: 0,
			pointerId: 1,
			pointerX: x,
			pointerY: y,
			pressure: 1,
			videoWidth: info.width,
			videoHeight: info.height,
		});
	}

	const isReady = status.state === "connected";
	const info = isReady ? status.info : null;

	return (
		<Page title="Emulator">
			<div className="emulator">
				<div className="emulator-stage" data-ready={isReady}>
					<canvas
						ref={canvasRef}
						className="emulator-canvas"
						onPointerDown={sendTouch}
						style={
							info
								? { aspectRatio: `${info.width} / ${info.height}` }
								: undefined
						}
					/>
					{status.state === "connecting" && (
						<div className="emulator-overlay">Connecting to emulator…</div>
					)}
					{status.state === "error" && (
						<div className="emulator-overlay emulator-error">
							{status.message}
						</div>
					)}
				</div>
				{isReady && (
					<div className="emulator-toolbar">
						<button
							type="button"
							className="emulator-tool"
							onClick={() => send({ t: "back" })}
						>
							⏎
						</button>
						<button
							type="button"
							className="emulator-tool"
							onClick={() => send({ t: "home" })}
						>
							🏠
						</button>
						<button
							type="button"
							className="emulator-tool"
							onClick={() => send({ t: "power", mode: 0 })}
						>
							⏻
						</button>
						<button
							type="button"
							className="emulator-tool"
							onClick={() => send({ t: "rotate" })}
						>
							🔄
						</button>
						<button
							type="button"
							className="emulator-tool"
							onClick={() => send({ t: "clipboard", text: "" })}
						>
							📋
						</button>
					</div>
				)}
			</div>
		</Page>
	);
}

// ─── Annex-B / SPS helpers (mirror of the standalone viewer) ─────────────

function splitAnnexB(data: Uint8Array): Uint8Array[] {
	const units: Uint8Array[] = [];
	const starts: number[] = [];
	let i = 0;
	while (i < data.length - 3) {
		if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) {
			starts.push(i);
			i += 3;
		} else if (
			data[i] === 0 &&
			data[i + 1] === 0 &&
			data[i + 2] === 0 &&
			data[i + 3] === 1
		) {
			starts.push(i);
			i += 4;
		} else {
			i++;
		}
	}
	for (let s = 0; s < starts.length; s++) {
		const start = starts[s];
		const end = s + 1 < starts.length ? starts[s + 1] : data.length;
		let bodyStart = start;
		while (data[bodyStart] === 0) bodyStart++;
		bodyStart++;
		units.push(data.subarray(bodyStart, end));
	}
	return units;
}

function nalTypes(data: Uint8Array): number[] {
	return splitAnnexB(data).map((u) => u[0] & 0x1f);
}

function isConfiguration(data: Uint8Array): boolean {
	const types = nalTypes(data);
	return types.length > 0 && types.every((t) => t === 7 || t === 8);
}

function isKeyframe(data: Uint8Array): boolean {
	return nalTypes(data).includes(5);
}

function parseAvcCodec(configData: Uint8Array): string {
	const sps = splitAnnexB(configData).find((u) => (u[0] & 0x1f) === 7);
	if (!sps || sps.length < 4) return "avc1.42C01F";
	const hex = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
	return `avc1.${hex(sps[1])}${hex(sps[2])}${hex(sps[3])}`;
}
