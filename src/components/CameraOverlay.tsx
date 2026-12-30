import { useEffect, useRef, useState } from "react";
import type { LoadedImage, Side } from "../types";
import LineUpCheck from "./LineUpCheck";

interface Props {
  historic: LoadedImage | null;
  onFile: (side: Side, file: File) => void;
  onCapture: (file: File) => void;
  onExit: () => void;
}

interface Ghost {
  tx: number;
  ty: number;
  scale: number;
}

const START: Ghost = { tx: 0, ty: 0, scale: 1 };

// The size slider is logarithmic so 100% (scale 1) sits dead centre, with equal
// travel to shrink (down to 1/FACTOR) or grow (up to FACTOR).
const SIZE_FACTOR = 2.5;

// Largest rect of a given aspect ratio that fits (centred) inside a box.
function containRect(boxW: number, boxH: number, aspect: number) {
  const boxAspect = boxW / boxH;
  let w = boxW;
  let h = boxH;
  if (aspect > boxAspect) h = boxW / aspect;
  else w = boxH * aspect;
  return { w, h, left: (boxW - w) / 2, top: (boxH - h) / 2 };
}

/**
 * Full-screen live "rephotography" mode. The camera fills the screen and the
 * old photo is ghosted on top; drag to move it, pinch (or the slider) to size
 * it, and fade it with opacity. Line the scene up under it and shoot — the
 * saved photo is cropped to exactly where the ghost sits, so it comes out the
 * same shape and framing as the old one: a matched before/after pair.
 */
export default function CameraOverlay({
  historic,
  onFile,
  onCapture,
  onExit,
}: Props) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const [streamError, setStreamError] = useState<string | null>(null);
  const [starting, setStarting] = useState(true);
  const [opacity, setOpacity] = useState(0.5);
  const [ghost, setGhost] = useState<Ghost>(START);
  const [captured, setCaptured] = useState<{
    url: string;
    file: File;
  } | null>(null);
  const [flash, setFlash] = useState(false);
  const [box, setBox] = useState({ w: 0, h: 0 });
  const [checkOpen, setCheckOpen] = useState(false);
  const [retryKey, setRetryKey] = useState(0);

  // Track the on-screen size so the capture can map the ghost's position back to
  // camera pixels (recomputed on rotate/resize).
  useEffect(() => {
    const update = () => {
      const el = videoRef.current;
      setBox({
        w: el?.clientWidth || window.innerWidth,
        h: el?.clientHeight || window.innerHeight,
      });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("orientationchange", update);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("orientationchange", update);
    };
  }, []);

  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  const gestureStart = useRef<{
    ghost: Ghost;
    dist: number;
    cx: number;
    cy: number;
  } | null>(null);

  useEffect(() => {
    let stream: MediaStream | null = null;
    let cancelled = false;

    const start = async () => {
      setStarting(true);
      setStreamError(null);
      const md = navigator.mediaDevices;
      const standalone =
        window.matchMedia?.("(display-mode: standalone)").matches === true ||
        (navigator as Navigator & { standalone?: boolean }).standalone === true;

      if (typeof window !== "undefined" && window.isSecureContext === false) {
        setStreamError(
          "The camera needs a secure (https) page. Open https://rephoto.nearmark.co.uk directly."
        );
        setStarting(false);
        return;
      }
      if (!md || !md.getUserMedia) {
        // On iOS/iPadOS the camera is often unreachable from a Home-Screen
        // (standalone) PWA even though it works in Safari; and Screen Time or
        // Lockdown Mode can remove it entirely.
        setStreamError(
          standalone
            ? "This installed app can't reach the camera on iPad. Open rephoto.nearmark.co.uk in Safari instead, then check Settings › Screen Time › Content & Privacy Restrictions › Camera is allowed."
            : "Safari isn't offering the camera here. Check Settings › Screen Time › Content & Privacy Restrictions › Camera is on (and Lockdown Mode is off), then tap Try again."
        );
        setStarting(false);
        return;
      }
      try {
        // Ask for a high-res rear stream (clamped gracefully via `ideal`) so
        // captures stay sharp.
        stream = await navigator.mediaDevices.getUserMedia({
          video: {
            facingMode: { ideal: "environment" },
            width: { ideal: 3840 },
            height: { ideal: 2160 },
          },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        streamRef.current = stream;
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          await videoRef.current.play().catch(() => {});
        }
        setStreamError(null);
      } catch (e) {
        const msg = e instanceof Error ? e.message : String(e);
        setStreamError(
          /denied|permission|notallowed/i.test(msg)
            ? "Camera access was blocked. Allow the camera for this site, then reopen this tab."
            : `Could not start the camera: ${msg}`
        );
      } finally {
        setStarting(false);
      }
    };

    start();
    return () => {
      cancelled = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
    // Re-run when the user taps "Try again" (e.g. after granting permission).
  }, [retryKey]);

  // Returning from the review screen mounts a fresh <video>, so re-attach the
  // live stream — otherwise it stays black.
  useEffect(() => {
    if (!captured && videoRef.current && streamRef.current) {
      videoRef.current.srcObject = streamRef.current;
      videoRef.current.play().catch(() => {});
    }
  }, [captured]);

  // Every newly-loaded photo starts centred at 100%, so each rephoto begins
  // fresh rather than inheriting the last one's position.
  useEffect(() => {
    setGhost(START);
  }, [historic]);

  // --- ghost positioning: drag = move, pinch = scale (no rotation) ---
  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture?.(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    beginGesture();
  };
  const beginGesture = () => {
    const pts = [...pointers.current.values()];
    if (pts.length === 2) {
      const [a, b] = pts;
      gestureStart.current = {
        ghost,
        dist: Math.hypot(b.x - a.x, b.y - a.y),
        cx: (a.x + b.x) / 2,
        cy: (a.y + b.y) / 2,
      };
    } else if (pts.length === 1) {
      gestureStart.current = { ghost, dist: 0, cx: pts[0].x, cy: pts[0].y };
    }
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const s = gestureStart.current;
    if (!s) return;
    const pts = [...pointers.current.values()];
    if (pts.length >= 2) {
      const [a, b] = pts;
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const cx = (a.x + b.x) / 2;
      const cy = (a.y + b.y) / 2;
      setGhost({
        scale: Math.max(
          0.2,
          Math.min(5, s.ghost.scale * (dist / (s.dist || 1)))
        ),
        tx: s.ghost.tx + (cx - s.cx),
        ty: s.ghost.ty + (cy - s.cy),
      });
    } else if (pts.length === 1) {
      setGhost({
        ...s.ghost,
        tx: s.ghost.tx + (pts[0].x - s.cx),
        ty: s.ghost.ty + (pts[0].y - s.cy),
      });
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    gestureStart.current = null;
    if (pointers.current.size > 0) beginGesture();
  };

  const shoot = () => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) {
      setStreamError("Camera frame not ready yet. Give it a second.");
      return;
    }
    const vw = v.videoWidth;
    const vh = v.videoHeight;
    const bw = box.w || window.innerWidth;
    const bh = box.h || window.innerHeight;
    // Where the ghost sits on screen: its object-fit: contain rect, moved and
    // scaled by the drag/pinch transform (origin = screen centre). The capture
    // grabs exactly this region so the new photo matches the old one's shape
    // and framing. With no historic loaded, capture the whole view.
    let g;
    if (historic) {
      const cr = containRect(bw, bh, historic.width / historic.height);
      const gw = cr.w * ghost.scale;
      const gh = cr.h * ghost.scale;
      g = {
        left: bw / 2 + ghost.tx - gw / 2,
        top: bh / 2 + ghost.ty - gh / 2,
        w: gw,
        h: gh,
      };
    } else {
      g = { left: 0, top: 0, w: bw, h: bh };
    }
    // Map screen coords -> camera source pixels (video is object-fit: cover,
    // centred in the box).
    const coverScale = Math.max(bw / vw, bh / vh);
    const sx = vw / 2 + (g.left - bw / 2) / coverScale;
    const sy = vh / 2 + (g.top - bh / 2) / coverScale;
    const sw = g.w / coverScale;
    const sh = g.h / coverScale;
    // Keep the crop inside the camera frame. If the ghost was dragged or zoomed
    // past an edge, the source rect would spill outside the video and those
    // pixels sample as black — a black band baked into the saved photo. Preserve
    // the historic aspect (shrink uniformly only if the rect is larger than the
    // frame), then shift inward so the whole rect sits on real pixels.
    const cx = sx + sw / 2;
    const cy = sy + sh / 2;
    const fit = Math.min(1, vw / sw, vh / sh);
    const rw = sw * fit;
    const rh = sh * fit;
    const rx = Math.min(Math.max(cx - rw / 2, 0), vw - rw);
    const ry = Math.min(Math.max(cy - rh / 2, 0), vh - rh);
    const outW = Math.max(1, Math.round(rw));
    const outH = Math.max(1, Math.round(rh));
    const c = document.createElement("canvas");
    c.width = outW;
    c.height = outH;
    c.getContext("2d")!.drawImage(v, rx, ry, rw, rh, 0, 0, outW, outH);
    setFlash(true);
    window.setTimeout(() => setFlash(false), 180);
    c.toBlob(
      (blob) => {
        if (!blob) return;
        const file = new File([blob], "rephoto-capture.jpg", {
          type: "image/jpeg",
        });
        setCaptured({ url: URL.createObjectURL(file), file });
      },
      "image/jpeg",
      0.95
    );
  };

  // Freeze the current camera frame for the line-up check (so pins can be
  // placed on a still image rather than a moving one).
  const grabFrame = (): { url: string } | null => {
    const v = videoRef.current;
    if (!v || !v.videoWidth) return null;
    const c = document.createElement("canvas");
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext("2d")!.drawImage(v, 0, 0);
    return { url: c.toDataURL("image/jpeg", 0.85) };
  };

  const retake = () => {
    if (captured) URL.revokeObjectURL(captured.url);
    setCaptured(null);
  };

  // Batch flow: drop the just-taken shot, load the next old photo, and go
  // straight back to the live camera with the new ghost — so you can rephoto a
  // stack of old photos one after another without leaving the camera.
  const nextPhoto = (f: File) => {
    if (captured) URL.revokeObjectURL(captured.url);
    setCaptured(null);
    onFile("historic", f);
  };

  const save = async () => {
    if (!captured) return;
    const nav = navigator as Navigator & {
      canShare?: (d: ShareData) => boolean;
      share?: (d: ShareData) => Promise<void>;
    };
    // Prefer the share sheet ("Save Image"); if cancelled, stay put rather than
    // dropping into the browser download screen.
    if (nav.share && nav.canShare && nav.canShare({ files: [captured.file] })) {
      try {
        await nav.share({ files: [captured.file], title: "Rephoto capture" });
      } catch {
        /* cancelled or failed */
      }
      return;
    }
    const a = document.createElement("a");
    a.href = captured.url;
    a.download = captured.file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
  };

  const useInAligner = () => {
    if (captured) onCapture(captured.file);
  };

  const ready = !streamError && !starting;
  const transform = `translate(${ghost.tx}px, ${ghost.ty}px) scale(${ghost.scale})`;

  // ---------- Review screen ----------
  if (captured) {
    return (
      <div className="cam cam--review">
        <div className="cam-review__grid">
          <figure className="cam-review__cell">
            <span className="cam-review__tag">Historic</span>
            {historic ? (
              <img src={historic.el.src} alt="historic" />
            ) : (
              <div className="cam-review__none">No historic loaded</div>
            )}
          </figure>
          <figure className="cam-review__cell">
            <span className="cam-review__tag">Your new photo</span>
            <img src={captured.url} alt="captured" />
          </figure>
        </div>
        {/* Primary loop: keep this shot, then move to the next old photo. The
            green primary (save) sits on the right, iOS-style. */}
        <div className="cam-review__bar">
          <label className="cam-btn strong">
            ＋ Next photo
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) nextPhoto(f);
                e.currentTarget.value = "";
              }}
            />
          </label>
          <button className="cam-btn primary" onClick={save}>
            ⇪ Save or share
          </button>
        </div>
        <p className="cam-review__hint">
          Save or share opens the iOS sheet; tap <strong>Save Image</strong>{" "}
          there to add this photo to your library.
        </p>
        {/* Alternatives: reshoot the same photo, or fine-tune on a big screen. */}
        <div className="cam-review__bar cam-review__bar--sub">
          <button className="cam-btn ghost" onClick={retake}>
            ↺ Retake this one
          </button>
          <button className="cam-btn ghost" onClick={useInAligner}>
            Use in aligner →
          </button>
        </div>
      </div>
    );
  }

  // ---------- Live camera ----------
  return (
    <div className="cam">
      <video ref={videoRef} className="cam-video" playsInline autoPlay muted />

      {historic && (
        <img
          className="cam-ghost"
          src={historic.el.src}
          alt=""
          style={{ opacity, transform }}
          draggable={false}
        />
      )}

      <div className="cam-grid" aria-hidden>
        <span /> <span /> <span /> <span />
      </div>

      {/* gesture surface for positioning the ghost */}
      {historic && (
        <div
          className="cam-gestures"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        />
      )}

      {flash && <div className="cam-flash" aria-hidden />}

      {/* top bar */}
      <div className="cam-top">
        <button className="cam-chip" onClick={onExit}>
          ⇄ Align photos
        </button>
        {historic && (
          <>
            <button
              className="cam-chip"
              onClick={() => setCheckOpen(true)}
              title="Check whether you're standing in the right place (left/right)"
            >
              ⟂ Line-up check
            </button>
            <label className="cam-chip">
              Change historic photo
              <input
                type="file"
                accept="image/*"
                hidden
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) onFile("historic", f);
                  e.currentTarget.value = "";
                }}
              />
            </label>
          </>
        )}
      </div>

      {checkOpen && historic && (
        <LineUpCheck
          historic={historic}
          grabFrame={grabFrame}
          onClose={() => setCheckOpen(false)}
        />
      )}

      {/* clear call to action when nothing is loaded yet */}
      {!historic && ready && (
        <div className="cam-load">
          <label className="cam-load__btn">
            <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="5" width="18" height="14" rx="2" />
              <circle cx="12" cy="12" r="3.2" />
            </svg>
            Load historic photo
            <input
              type="file"
              accept="image/*"
              hidden
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) onFile("historic", f);
                e.currentTarget.value = "";
              }}
            />
          </label>
          <p className="cam-load__sub">
            Ghost it over the scene, then line it up and shoot.
          </p>
        </div>
      )}

      {/* Thumb controls (only meaningful once a ghost is loaded). Size on the
          left, opacity on the right by the shutter. */}
      {historic && (
        <>
          <div className="cam-slider cam-slider--left">
            <input
              type="range"
              min={-1}
              max={1}
              step={0.005}
              value={Math.log(ghost.scale) / Math.log(SIZE_FACTOR)}
              aria-label="Ghost size"
              onChange={(e) =>
                setGhost((g) => ({
                  ...g,
                  scale: Math.pow(SIZE_FACTOR, Number(e.target.value)),
                }))
              }
            />
            <span className="cam-slider__label">
              {Math.round(ghost.scale * 100)}%
            </span>
          </div>
          <div className="cam-slider cam-slider--right">
            <input
              type="range"
              min={0}
              max={1}
              step={0.01}
              value={opacity}
              aria-label="Ghost opacity"
              onChange={(e) => setOpacity(Number(e.target.value))}
            />
            <span className="cam-slider__label">opacity</span>
          </div>
        </>
      )}

      {/* big shutter */}
      <button
        className="cam-shutter"
        onClick={shoot}
        disabled={!ready}
        aria-label="Take photo"
      >
        <span />
      </button>

      {(streamError || starting) && (
        <div className="cam-status">
          {streamError ? (
            <>
              <p>{streamError}</p>
              <div className="cam-status__actions">
                <button
                  className="cam-chip cam-chip--strong"
                  onClick={() => setRetryKey((k) => k + 1)}
                >
                  ↻ Try again
                </button>
                <button className="cam-chip" onClick={onExit}>
                  ← Back
                </button>
              </div>
            </>
          ) : (
            <p>Starting camera…</p>
          )}
        </div>
      )}
    </div>
  );
}
