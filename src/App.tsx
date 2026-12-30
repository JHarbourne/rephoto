import { useCallback, useEffect, useMemo, useState } from "react";
import CameraOverlay from "./components/CameraOverlay";
import ImagePanel from "./components/ImagePanel";
import ManualAlign from "./components/ManualAlign";
import PreviewPanel from "./components/PreviewPanel";
import { align, alignManual, completePairs, minPoints } from "./lib/align";
import {
  buildAlignmentJSON,
  exportAlignmentJSON,
  exportImages,
} from "./lib/export";
import {
  fitTransform,
  setRotationAboutCentre,
  zoomAboutCentre,
} from "./lib/similarity";
import { loadOpenCV } from "./opencv/loadOpenCV";
import type {
  AlignMethod,
  AlignmentResult,
  CropRect,
  LoadedImage,
  Pair,
  PreviewMode,
  Selection,
  Side,
  SimilarityTransform,
  WarpType,
} from "./types";

let pairCounter = 0;
const nextId = () => `p${++pairCounter}`;

function loadImageFile(file: File): Promise<LoadedImage> {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const el = new Image();
    el.onload = () => {
      resolve({
        el,
        width: el.naturalWidth,
        height: el.naturalHeight,
        name: file.name,
      });
    };
    el.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("Could not load image"));
    };
    el.src = url;
  });
}

type View = "align" | "camera";

export default function App() {
  const [view, setView] = useState<View>("camera");
  const [cvReady, setCvReady] = useState(false);
  const [historic, setHistoric] = useState<LoadedImage | null>(null);
  const [modern, setModern] = useState<LoadedImage | null>(null);
  // Alignment method. "manual" (drag/pinch/rotate — simple, can't distort) is
  // the default; "points" is the clever homography/TPS path, kept for careful
  // desktop work.
  const [method, setMethod] = useState<AlignMethod>("manual");
  const [transform, setTransform] = useState<SimilarityTransform | null>(null);
  const [manualOpacity, setManualOpacity] = useState(0.5);

  const [pairs, setPairs] = useState<Pair[]>([]);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [addMode, setAddMode] = useState(true);
  const [warpType, setWarpType] = useState<WarpType>("homography");
  // TPS stiffness, 0 = exact (can ripple) … 1 = stiff/straight. A little
  // stiffness by default keeps flat walls flat while still tracking points.
  const [smoothing, setSmoothing] = useState(0.25);
  const [result, setResult] = useState<AlignmentResult | null>(null);
  const [crop, setCrop] = useState<CropRect | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Preview controls.
  const [mode, setMode] = useState<PreviewMode>("slider");
  const [opacity, setOpacity] = useState(0.5);
  const [sliderPos, setSliderPos] = useState(0.5);
  const [blinkSpeed, setBlinkSpeed] = useState(500);
  const [showPoints, setShowPoints] = useState(true);

  useEffect(() => {
    loadOpenCV().then(
      () => setCvReady(true),
      (err) => setError(err instanceof Error ? err.message : String(err))
    );
  }, []);

  const readyCount = useMemo(() => completePairs(pairs).length, [pairs]);
  const need = minPoints(warpType);
  const canAlign = cvReady && !!historic && !!modern && readyCount >= need;

  const doAlign = useCallback(() => {
    if (!historic || !modern) return;
    try {
      const r = align(historic, modern, pairs, {
        warpType,
        cubic: true,
        smoothing,
      });
      setResult(r);
      setError(null);
    } catch (e) {
      setResult(null);
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [historic, modern, pairs, warpType, smoothing]);

  // Live preview (points mode): recompute automatically (debounced) as the
  // control points change.
  useEffect(() => {
    if (method !== "points") return;
    if (!canAlign) {
      if (readyCount < need) setResult(null);
      return;
    }
    const id = window.setTimeout(doAlign, 180);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [method, canAlign, pairs, warpType, historic, modern, smoothing]);

  // When both photos are loaded in manual mode, seed a starting transform that
  // fits the modern photo into the historic frame.
  useEffect(() => {
    if (method === "manual" && historic && modern && !transform) {
      setTransform(
        fitTransform(historic.width, historic.height, modern.width, modern.height)
      );
    }
  }, [method, historic, modern, transform]);

  // Live preview (manual mode): re-render the aligned result (debounced) as the
  // transform changes. Cheap — it's just a canvas draw, no solver.
  useEffect(() => {
    if (method !== "manual" || !historic || !modern || !transform) return;
    const id = window.setTimeout(() => {
      try {
        setResult(alignManual(historic, modern, transform));
        setError(null);
      } catch (e) {
        setResult(null);
        setError(e instanceof Error ? e.message : String(e));
      }
    }, 80);
    return () => window.clearTimeout(id);
  }, [method, historic, modern, transform]);

  const handleFile = async (side: Side, file: File) => {
    try {
      const img = await loadImageFile(file);
      if (side === "historic") setHistoric(img);
      else setModern(img);
      setResult(null);
      setCrop(null);
      setTransform(null); // refit the manual overlay to the new photo
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const handlePlace = (side: Side, x: number, y: number) => {
    setPairs((prev) => {
      const other: Side = side === "historic" ? "modern" : "historic";
      const idx = prev.findIndex((p) => !p[side] && p[other]);
      if (idx >= 0) {
        const cp = [...prev];
        cp[idx] = { ...cp[idx], [side]: { x, y } };
        return cp;
      }
      return [...prev, { id: nextId(), [side]: { x, y } }];
    });
  };

  const handleMove = (pairId: string, side: Side, x: number, y: number) => {
    setPairs((prev) =>
      prev.map((p) => (p.id === pairId ? { ...p, [side]: { x, y } } : p))
    );
  };

  const handleSelect = (pairId: string, side: Side) => {
    setSelection({ pairId, side });
  };

  const deleteSelected = useCallback(() => {
    if (!selection) return;
    setPairs((prev) =>
      prev
        .map((p) =>
          p.id === selection.pairId ? { ...p, [selection.side]: undefined } : p
        )
        .filter((p) => p.historic || p.modern)
    );
    setSelection(null);
  }, [selection]);

  const resetPoints = () => {
    setPairs([]);
    setSelection(null);
    setResult(null);
    setCrop(null);
    setError(null);
  };

  const autoCrop = () => {
    if (result) setCrop(result.coverage);
  };

  const switchMethod = (m: AlignMethod) => {
    setMethod(m);
    setResult(null);
    setCrop(null);
    setSelection(null);
    setError(null);
  };

  // Manual-mode controls, all acting about the historic frame centre.
  const rotationDeg = transform ? (transform.rotation * 180) / Math.PI : 0;
  const normRotationDeg = ((rotationDeg + 180) % 360 + 360) % 360 - 180;
  const setRotationDeg = (deg: number) => {
    if (!historic || !transform) return;
    setTransform(
      setRotationAboutCentre(
        transform,
        (deg * Math.PI) / 180,
        historic.width,
        historic.height
      )
    );
  };
  const zoomManual = (factor: number) => {
    if (!historic || !transform) return;
    setTransform(zoomAboutCentre(transform, factor, historic.width, historic.height));
  };
  const fitManual = () => {
    if (historic && modern) {
      setTransform(
        fitTransform(historic.width, historic.height, modern.width, modern.height)
      );
      setCrop(null);
    }
  };

  // From the live-camera "ghost overlay" mode: hand the captured frame to the
  // aligner as the modern image. (Saving to Photos is offered in the camera
  // review screen, not forced here.)
  const handleCapture = async (file: File) => {
    try {
      const img = await loadImageFile(file);
      setModern(img);
      setResult(null);
      setCrop(null);
      setTransform(null);
      setError(null);
      setView("align");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.key === "Delete" || e.key === "Backspace") && selection) {
        const target = e.target as HTMLElement;
        if (target.tagName === "INPUT" || target.tagName === "TEXTAREA") return;
        e.preventDefault();
        deleteSelected();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selection, deleteSelected]);

  const onExportImages = async () => {
    if (!result) return;
    setBusy(true);
    try {
      await exportImages(result, crop);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const onExportJSON = () => {
    if (!historic || !modern) return;
    const json = buildAlignmentJSON(
      historic,
      modern,
      pairs,
      result,
      crop,
      new Date().toISOString()
    );
    exportAlignmentJSON(json);
  };

  const outputSize = crop
    ? `${Math.round(crop.width)}×${Math.round(crop.height)}`
    : result
    ? `${result.frameWidth}×${result.frameHeight}`
    : "—";

  return (
    <div className="app">
      <header className="app-header">
        <div className="brand">
          <h1>Rephoto</h1>
          <p>A photo aligner — line up then and now for before/after sliders</p>
        </div>
        <div className="view-tabs">
          <button
            className={`chip ${view === "align" ? "active" : ""}`}
            onClick={() => setView("align")}
          >
            Align photos
          </button>
          <button
            className={`chip ${view === "camera" ? "active" : ""}`}
            onClick={() => setView("camera")}
          >
            Camera overlay
          </button>
        </div>
        {!cvReady && <div className="cv-loading">Loading OpenCV…</div>}
      </header>

      {view === "camera" ? (
        <CameraOverlay
          historic={historic}
          onFile={handleFile}
          onCapture={handleCapture}
          onExit={() => setView("align")}
        />
      ) : (
        <>
      <div className="toolbar">
        <label className="btn file-btn">
          Upload historic
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile("historic", f);
              e.currentTarget.value = "";
            }}
          />
        </label>
        <label className="btn file-btn">
          Upload modern
          <input
            type="file"
            accept="image/*"
            hidden
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile("modern", f);
              e.currentTarget.value = "";
            }}
          />
        </label>

        <div className="sep" />

        <div className="method-switch" role="group" aria-label="Alignment method">
          <button
            className={`chip ${method === "manual" ? "active" : ""}`}
            onClick={() => switchMethod("manual")}
          >
            Line up
          </button>
          <button
            className={`chip ${method === "points" ? "active" : ""}`}
            onClick={() => switchMethod("points")}
          >
            Points (advanced)
          </button>
        </div>

        {method === "points" && (
          <>
            <div className="sep" />
            <button
              className={`btn ${addMode ? "active" : ""}`}
              onClick={() => setAddMode((v) => !v)}
            >
              {addMode ? "Add point mode: ON" : "Add point mode: OFF"}
            </button>
            <button
              className="btn"
              onClick={deleteSelected}
              disabled={!selection}
            >
              Delete selected point
            </button>
            <div className="sep" />
            <label className="warp-select">
              Warp:
              <select
                value={warpType}
                onChange={(e) => setWarpType(e.target.value as WarpType)}
              >
                <option value="homography">Homography (4+ pts)</option>
                <option value="tps">Thin plate spline (3+ pts)</option>
              </select>
            </label>
            {warpType === "tps" && (
              <label
                className="stiffness"
                title="Low = hit every point exactly (can bow flat walls). High = stiffer, straighter warp."
              >
                Stiffness
                <input
                  type="range"
                  min={0}
                  max={1}
                  step={0.01}
                  value={smoothing}
                  onChange={(e) => setSmoothing(Number(e.target.value))}
                />
              </label>
            )}
            <button className="btn primary" onClick={doAlign} disabled={!canAlign}>
              Align
            </button>
          </>
        )}
      </div>

      {method === "manual" ? (
        <>
          <p className="hint-line">
            Drag the faint photo to move it; <strong>pinch</strong> (or scroll)
            to zoom and rotate, until it sits over the one beneath. It can only
            slide, turn and scale — it will never bend the picture.
          </p>

          {historic && modern ? (
            <>
              <div className="manual-controls">
                <label className="range">
                  Ghost
                  <input
                    type="range"
                    min={0.1}
                    max={1}
                    step={0.01}
                    value={manualOpacity}
                    onChange={(e) => setManualOpacity(Number(e.target.value))}
                  />
                </label>
                <label className="range">
                  Rotate
                  <input
                    type="range"
                    min={-180}
                    max={180}
                    step={0.5}
                    value={Math.round(normRotationDeg)}
                    onChange={(e) => setRotationDeg(Number(e.target.value))}
                    disabled={!transform}
                  />
                </label>
                <button
                  className="btn"
                  onClick={() => zoomManual(1 / 1.1)}
                  disabled={!transform}
                  aria-label="Zoom out"
                >
                  – Zoom
                </button>
                <button
                  className="btn"
                  onClick={() => zoomManual(1.1)}
                  disabled={!transform}
                  aria-label="Zoom in"
                >
                  Zoom +
                </button>
                <button className="btn" onClick={fitManual}>
                  Fit
                </button>
              </div>
              {transform && (
                <ManualAlign
                  historic={historic}
                  modern={modern}
                  transform={transform}
                  opacity={manualOpacity}
                  onChange={setTransform}
                />
              )}
            </>
          ) : (
            <div className="preview-empty">
              Upload a <strong>historic</strong> and a <strong>modern</strong>{" "}
              photo to line them up — or capture one in Camera overlay.
            </div>
          )}
        </>
      ) : (
        <>
          <p className="hint-line">
            Tap the same feature on both photos to add a numbered pair.{" "}
            <strong>Pinch to zoom</strong> for precise placement, drag a point to
            move it, or tap a point then “Delete selected point”.
          </p>
          <main className="editors">
            <ImagePanel
              title="Historic"
              side="historic"
              image={historic}
              pairs={pairs}
              selection={selection}
              showPoints={showPoints}
              addMode={addMode}
              onPlace={handlePlace}
              onSelect={handleSelect}
              onMove={handleMove}
              onFile={handleFile}
            />
            <ImagePanel
              title="Modern"
              side="modern"
              image={modern}
              pairs={pairs}
              selection={selection}
              showPoints={showPoints}
              addMode={addMode}
              onPlace={handlePlace}
              onSelect={handleSelect}
              onMove={handleMove}
              onFile={handleFile}
            />
          </main>
        </>
      )}

      <div className="status-bar">
        {method === "points" && (
          <span>
            Matched pairs: <strong>{readyCount}</strong>
            {readyCount < need && historic && modern && (
              <em>
                {" "}
                (need {need} for {warpType})
              </em>
            )}
          </span>
        )}
        {method === "points" && result && (
          <span>
            Alignment error: <strong>{result.rmsError.toFixed(2)} px</strong>
          </span>
        )}
        <span>
          Output size: <strong>{outputSize}</strong>
          {crop ? " (cropped)" : ""}
        </span>
        {error && <span className="err">⚠ {error}</span>}
      </div>

      <section className="preview-section">
        <div className="preview-intro">
          <strong>Aligned preview.</strong> This overlays your two aligned photos
          so you can check the match. <em>Slider</em> wipes between then and now;{" "}
          <em>opacity</em> fades between them; <em>blink</em> flips back and forth
          (great for spotting anything that still jumps).
        </div>
        <div className="preview-controls">
          <div className="mode-group">
            {(["slider", "opacity", "blink"] as PreviewMode[]).map((m) => (
              <button
                key={m}
                className={`chip ${mode === m ? "active" : ""}`}
                onClick={() => setMode(m)}
              >
                {m}
              </button>
            ))}
          </div>

          {mode === "opacity" && (
            <label className="range">
              Opacity
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
              />
            </label>
          )}
          {mode === "slider" && (
            <label className="range">
              Before / After
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={sliderPos}
                onChange={(e) => setSliderPos(Number(e.target.value))}
              />
            </label>
          )}
          {mode === "blink" && (
            <label className="range">
              Blink speed
              <input
                type="range"
                min={120}
                max={1500}
                step={20}
                value={blinkSpeed}
                onChange={(e) => setBlinkSpeed(Number(e.target.value))}
              />
            </label>
          )}

          {method === "points" && (
            <label className="toggle">
              <input
                type="checkbox"
                checked={showPoints}
                onChange={(e) => setShowPoints(e.target.checked)}
              />
              Show control points
            </label>
          )}
        </div>

        <PreviewPanel
          result={result}
          crop={crop}
          mode={mode}
          opacity={opacity}
          sliderPos={sliderPos}
          blinkSpeed={blinkSpeed}
          showPoints={showPoints && method === "points"}
          pairs={pairs}
          onSliderChange={setSliderPos}
        />

        {method === "points" && (
          <PointsList
            pairs={pairs}
            selection={selection}
            onSelect={setSelection}
            onDelete={(pairId, side) => {
              setPairs((prev) =>
                prev
                  .map((p) =>
                    p.id === pairId ? { ...p, [side]: undefined } : p
                  )
                  .filter((p) => p.historic || p.modern)
              );
              setSelection(null);
            }}
          />
        )}
      </section>

      <div className="finish-bar">
        <button className="btn" onClick={autoCrop} disabled={!result}>
          Auto crop overlap
        </button>
        <button
          className="btn primary"
          onClick={onExportImages}
          disabled={!result || busy}
        >
          Export images
        </button>
        <button
          className="btn"
          onClick={onExportJSON}
          disabled={!historic || !modern}
          title="A small data file recording this alignment — for reproducing or editing it later. Most people won't need it."
        >
          Export alignment JSON
        </button>
        {method === "manual" ? (
          <button className="btn danger" onClick={fitManual} disabled={!transform}>
            Reset position
          </button>
        ) : (
          <button
            className="btn danger"
            onClick={resetPoints}
            disabled={!pairs.length}
          >
            Clear all points
          </button>
        )}
      </div>

      <footer className="app-footer">
        {method === "manual" ? (
          <>
            Line-up tips: get the two photos to roughly the same size first (
            <strong>Fit</strong>, then zoom), then nudge and rotate until a
            straight edge — a roofline or kerb — sits on top of itself. Use{" "}
            <strong>blink</strong> in the preview to spot anything still drifting.
          </>
        ) : (
          <>
            Point tips: turn on <strong>Add point mode</strong>, then click the
            same feature (a window corner, roofline, kerb edge) on the historic
            image and again on the modern image to make a numbered pair. Turn Add
            mode off to drag points. Spread 6–10 points across the whole frame for
            the steadiest alignment.
          </>
        )}
        <span className="app-meta">
          <span>Rephoto v{__APP_VERSION__}</span>
          <a
            href="https://github.com/JHarbourne/rephoto/issues/new"
            target="_blank"
            rel="noopener"
          >
            Suggest an improvement
          </a>
        </span>
      </footer>
        </>
      )}
    </div>
  );
}

function PointsList({
  pairs,
  selection,
  onSelect,
  onDelete,
}: {
  pairs: Pair[];
  selection: Selection | null;
  onSelect: (s: Selection) => void;
  onDelete: (pairId: string, side: Side) => void;
}) {
  if (!pairs.length)
    return <div className="points-list empty">No control points yet.</div>;
  return (
    <div className="points-list">
      <table>
        <thead>
          <tr>
            <th>#</th>
            <th>Historic</th>
            <th>Modern</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {pairs.map((p, i) => {
            const fmt = (side: Side) => {
              const pt = p[side];
              if (!pt) return <span className="missing">—</span>;
              const sel =
                selection?.pairId === p.id && selection?.side === side;
              return (
                <button
                  className={`coord ${sel ? "sel" : ""}`}
                  onClick={() => onSelect({ pairId: p.id, side })}
                >
                  {Math.round(pt.x)}, {Math.round(pt.y)}
                </button>
              );
            };
            return (
              <tr
                key={p.id}
                className={p.historic && p.modern ? "" : "incomplete"}
              >
                <td>{i + 1}</td>
                <td>{fmt("historic")}</td>
                <td>{fmt("modern")}</td>
                <td>
                  {(["historic", "modern"] as Side[])
                    .filter((s) => p[s])
                    .map((s) => (
                      <button
                        key={s}
                        className="mini"
                        title={`Delete ${s} point`}
                        onClick={() => onDelete(p.id, s)}
                      >
                        ✕{s[0]}
                      </button>
                    ))}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
