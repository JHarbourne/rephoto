import type { CropRect, Pt, SimilarityTransform } from "../types";

/**
 * Similarity-transform maths for manual alignment.
 *
 * A similarity transform maps a modern-image point `m` into the historic frame
 * as `f = scale · R(rotation) · m + (tx, ty)`. It has four degrees of freedom
 * (position, rotation, uniform scale) and — crucially — no shear or perspective
 * term, so it can slide, turn and zoom the photo but can never bow or keystone
 * it. That is the whole point of the "simple" path: imprecise input moves the
 * photo slightly, it never melts the building.
 */

/** Map one modern-image point into historic-frame coordinates. */
export function mapPoint(t: SimilarityTransform, x: number, y: number): Pt {
  const cos = Math.cos(t.rotation);
  const sin = Math.sin(t.rotation);
  return {
    x: t.scale * (cos * x - sin * y) + t.tx,
    y: t.scale * (sin * x + cos * y) + t.ty,
  };
}

/** The four corners of the modern image, mapped into the historic frame. */
export function transformedCorners(
  t: SimilarityTransform,
  modernW: number,
  modernH: number
): Pt[] {
  return [
    mapPoint(t, 0, 0),
    mapPoint(t, modernW, 0),
    mapPoint(t, modernW, modernH),
    mapPoint(t, 0, modernH),
  ];
}

/**
 * Starting transform: fit the whole modern image inside the historic frame,
 * centred, upright. A neutral place to begin nudging from.
 */
export function fitTransform(
  frameW: number,
  frameH: number,
  modernW: number,
  modernH: number
): SimilarityTransform {
  const scale = Math.min(frameW / modernW, frameH / modernH);
  return {
    tx: (frameW - scale * modernW) / 2,
    ty: (frameH - scale * modernH) / 2,
    scale,
    rotation: 0,
  };
}

/**
 * Compose an incremental similarity (scale by `ds`, rotate by `dRot`) applied
 * about a pivot point `(px, py)` in frame coordinates, on top of `t`. Used for
 * pinch, wheel-zoom and the rotate/zoom controls — all of which want to keep
 * some anchor point fixed while they transform around it.
 */
export function applyAbout(
  t: SimilarityTransform,
  ds: number,
  dRot: number,
  px: number,
  py: number
): SimilarityTransform {
  const cos = Math.cos(dRot);
  const sin = Math.sin(dRot);
  const relx = t.tx - px;
  const rely = t.ty - py;
  return {
    tx: ds * (cos * relx - sin * rely) + px,
    ty: ds * (sin * relx + cos * rely) + py,
    scale: t.scale * ds,
    rotation: t.rotation + dRot,
  };
}

/** Set an absolute rotation, keeping the frame centre fixed. */
export function setRotationAboutCentre(
  t: SimilarityTransform,
  rotation: number,
  frameW: number,
  frameH: number
): SimilarityTransform {
  return applyAbout(t, 1, rotation - t.rotation, frameW / 2, frameH / 2);
}

/** Multiply the scale by `factor`, keeping the frame centre fixed. */
export function zoomAboutCentre(
  t: SimilarityTransform,
  factor: number,
  frameW: number,
  frameH: number
): SimilarityTransform {
  return applyAbout(t, factor, 0, frameW / 2, frameH / 2);
}

/**
 * Axis-aligned bounding box (in frame coordinates) of where the transformed
 * modern image actually lands, clamped to the historic frame. This is the
 * region that holds data in both photos — the sensible default crop.
 */
export function coverageOfTransform(
  t: SimilarityTransform,
  modernW: number,
  modernH: number,
  frameW: number,
  frameH: number
): CropRect {
  const corners = transformedCorners(t, modernW, modernH);
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const c of corners) {
    if (c.x < minX) minX = c.x;
    if (c.x > maxX) maxX = c.x;
    if (c.y < minY) minY = c.y;
    if (c.y > maxY) maxY = c.y;
  }
  minX = Math.max(0, minX);
  minY = Math.max(0, minY);
  maxX = Math.min(frameW, maxX);
  maxY = Math.min(frameH, maxY);
  if (maxX <= minX || maxY <= minY) {
    return { x: 0, y: 0, width: frameW, height: frameH };
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}
