import { useCallback, useEffect, useRef } from "react";
import type { LoadedImage, SimilarityTransform } from "../types";
import { applyAbout } from "../lib/similarity";

interface Props {
  historic: LoadedImage;
  modern: LoadedImage;
  transform: SimilarityTransform;
  /** Opacity of the modern "ghost" drawn over the historic photo. */
  opacity: number;
  onChange: (t: SimilarityTransform) => void;
}

/**
 * The simple alignment surface: the historic photo sits fixed underneath and
 * the modern photo floats over it as a semi-transparent "ghost" that you line
 * up by hand — like laying tracing paper over a picture.
 *
 *   • drag (one finger / mouse)      → move
 *   • pinch (two fingers)            → zoom + rotate about the pinch
 *   • scroll wheel                   → zoom about the cursor
 *
 * It only ever applies a similarity transform, so the photo can slide, turn and
 * scale but never distort. The canvas itself draws at display resolution for a
 * smooth gesture; the parent renders the full-resolution result separately.
 */
export default function ManualAlign({
  historic,
  modern,
  transform,
  opacity,
  onChange,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);

  // Latest transform, readable from inside event handlers without re-binding.
  const tRef = useRef(transform);
  tRef.current = transform;
  // Frame→display scale (display px per frame px).
  const kRef = useRef(1);
  // Active pointers in client coordinates, keyed by pointerId.
  const pointers = useRef<Map<number, { x: number; y: number }>>(new Map());
  // Baseline of the current two-finger gesture (distance + angle, frame coords).
  const pinch = useRef<{ dist: number; angle: number } | null>(null);

  const draw = useCallback(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    if (!canvas || !container) return;

    const dpr = window.devicePixelRatio || 1;
    const cssW = container.clientWidth;
    const k = cssW / historic.width;
    kRef.current = k;
    const cssH = historic.height * k;

    canvas.style.width = `${cssW}px`;
    canvas.style.height = `${cssH}px`;
    canvas.width = Math.max(1, Math.round(cssW * dpr));
    canvas.height = Math.max(1, Math.round(cssH * dpr));

    const ctx = canvas.getContext("2d")!;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cssW, cssH);

    // Historic photo, full, underneath.
    ctx.drawImage(historic.el, 0, 0, cssW, cssH);

    // Modern ghost on top, through the current transform (frame→display · T).
    const t = tRef.current;
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
    ctx.transform(k, 0, 0, k, 0, 0);
    ctx.transform(1, 0, 0, 1, t.tx, t.ty);
    ctx.rotate(t.rotation);
    ctx.scale(t.scale, t.scale);
    ctx.drawImage(modern.el, 0, 0);
    ctx.restore();

    // A thin outline of the modern frame, so its edges are findable even when
    // the ghost is faint or the two photos look almost identical.
    const cos = Math.cos(t.rotation);
    const sin = Math.sin(t.rotation);
    const corner = (x: number, y: number): [number, number] => [
      (t.scale * (cos * x - sin * y) + t.tx) * k,
      (t.scale * (sin * x + cos * y) + t.ty) * k,
    ];
    const [mw, mh] = [modern.width, modern.height];
    const c0 = corner(0, 0);
    const c1 = corner(mw, 0);
    const c2 = corner(mw, mh);
    const c3 = corner(0, mh);
    ctx.beginPath();
    ctx.moveTo(c0[0], c0[1]);
    ctx.lineTo(c1[0], c1[1]);
    ctx.lineTo(c2[0], c2[1]);
    ctx.lineTo(c3[0], c3[1]);
    ctx.closePath();
    ctx.strokeStyle = "rgba(245,161,30,0.9)";
    ctx.lineWidth = 1.5;
    ctx.stroke();
  }, [historic, modern, opacity]);

  useEffect(() => {
    draw();
  }, [draw, transform]);

  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const ro = new ResizeObserver(() => draw());
    ro.observe(container);
    return () => ro.disconnect();
  }, [draw]);

  // Wheel zoom about the cursor. Attached natively so we can preventDefault
  // (React's onWheel is passive and cannot stop the page scrolling).
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect();
      const k = kRef.current;
      const px = (e.clientX - rect.left) / k;
      const py = (e.clientY - rect.top) / k;
      const ds = Math.exp(-e.deltaY * 0.0015);
      onChange(applyAbout(tRef.current, ds, 0, px, py));
    };
    canvas.addEventListener("wheel", onWheel, { passive: false });
    return () => canvas.removeEventListener("wheel", onWheel);
  }, [onChange]);

  const frameMid = () => {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    const k = kRef.current;
    const pts = [...pointers.current.values()];
    const a = pts[0];
    const b = pts[1];
    return {
      k,
      rect,
      a: { x: (a.x - rect.left) / k, y: (a.y - rect.top) / k },
      b: { x: (b.x - rect.left) / k, y: (b.y - rect.top) / k },
    };
  };

  const onPointerDown = (e: React.PointerEvent) => {
    (e.target as Element).setPointerCapture(e.pointerId);
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pointers.current.size === 2) pinch.current = null; // start fresh
  };

  const onPointerMove = (e: React.PointerEvent) => {
    if (!pointers.current.has(e.pointerId)) return;
    const prev = pointers.current.get(e.pointerId)!;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const k = kRef.current;

    if (pointers.current.size === 1) {
      // One finger: translate by the drag delta (client → frame pixels).
      const dx = (e.clientX - prev.x) / k;
      const dy = (e.clientY - prev.y) / k;
      const t = tRef.current;
      onChange({ ...t, tx: t.tx + dx, ty: t.ty + dy });
      return;
    }

    if (pointers.current.size >= 2) {
      const { a, b } = frameMid();
      const dist = Math.hypot(b.x - a.x, b.y - a.y);
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
      const base = pinch.current;
      if (!base || dist === 0) {
        pinch.current = { dist: dist || 1, angle };
        return;
      }
      const ds = dist / base.dist;
      const dRot = angle - base.angle;
      onChange(applyAbout(tRef.current, ds, dRot, mid.x, mid.y));
      pinch.current = { dist, angle };
    }
  };

  const endPointer = (e: React.PointerEvent) => {
    pointers.current.delete(e.pointerId);
    pinch.current = null;
    // Re-baseline any remaining finger so the next move is a clean delta.
  };

  return (
    <div className="manual-align">
      <div ref={containerRef} className="manual-canvas-wrap">
        <canvas
          ref={canvasRef}
          className="manual-canvas"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={endPointer}
          onPointerCancel={endPointer}
          onPointerLeave={endPointer}
        />
      </div>
    </div>
  );
}
