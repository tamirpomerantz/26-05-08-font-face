/**
 * Face wrap: horizontal bands per letter → straightened, centered on black.
 */

const W = 640;
const H = 480;
const FACE_WARP_HEIGHT_RATIO = 1.5;
const OUTPUT_PADDING = 0.88;
const FEATHER_BLUR_PX = 2;
const CROP_PAD_PX = 10;
const PIXEL_BLOCK = 10;

// MediaPipe face oval (for soft crop mask)
const FACE_OVAL = [
  10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378,
  400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21,
  54, 103, 67, 109,
];

let faceMesh;
let video;
let faces = [];
let isDetectionStarted = false;
let cameraErrorMessage = "";
let faceWarpBuffer = null;
let faceMaskBuffer = null;
let faceSoftBuffer = null;
let lastWarpParams = null;
let pixelDownBuffer = null;

let wrapText = "FACE";
let letterValues = [];
let wrapTextEditorEl = null;
const MAX_WRAP_CHARS = 24;

const LETTER_STRETCH = {
  A: 1.5, B: 1.4, C: 1.0, D: 1.6, E: 1.0, F: 1.0, G: 1.7, H: 2.0,
  I: 0.2, J: 0.7, K: 1.1, L: 0.95, M: 4.0, N: 2.3, O: 1.8, P: 1.2,
  Q: 1.7, R: 1.4, S: 1.0, T: 1.2, U: 2.3, V: 2.5, W: 4.0, X: 1.4,
  Y: 1.3, Z: 1.0,
};

function getLetterStretch(char) {
  const key = char.toUpperCase();
  if (LETTER_STRETCH[key] !== undefined) return LETTER_STRETCH[key];
  if (key >= "0" && key <= "9") {
    return map(parseInt(key, 10), 0, 9, 0.7, 1.3);
  }
  return 1.0;
}

function applyTextFromInput() {
  if (!wrapTextEditorEl) return;

  let raw = wrapTextEditorEl.textContent.replace(/\n/g, "");
  if (raw.length > MAX_WRAP_CHARS) {
    raw = raw.slice(0, MAX_WRAP_CHARS);
    wrapTextEditorEl.textContent = raw;
    placeCaretAtEnd(wrapTextEditorEl);
  }

  wrapText = raw.length > 0 ? raw : " ";
  letterValues = [];
  for (let i = 0; i < wrapText.length; i++) {
    letterValues.push(getLetterStretch(wrapText[i]));
  }
}

function placeCaretAtEnd(el) {
  const range = document.createRange();
  range.selectNodeContents(el);
  range.collapse(false);
  const sel = window.getSelection();
  if (!sel) return;
  sel.removeAllRanges();
  sel.addRange(range);
}

function preload() {
  faceMesh = ml5.faceMesh({ maxFaces: 1, flipped: false });
}

function setup() {
  const canvas = createCanvas(W, H);
  const host = document.getElementById("canvasHost");
  if (host) canvas.parent(host);

  wrapTextEditorEl = document.getElementById("wrapTextEditor");
  applyTextFromInput();

  if (wrapTextEditorEl) {
    wrapTextEditorEl.addEventListener("input", applyTextFromInput);
    wrapTextEditorEl.addEventListener("paste", () => {
      setTimeout(applyTextFromInput, 0);
    });
    wrapTextEditorEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter") e.preventDefault();
    });
  }

  const mediaOk =
    typeof navigator !== "undefined" &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function";

  if (mediaOk) {
    video = createCapture(VIDEO);
    video.size(W, H);
    video.hide();

    const startDetection = () => {
      if (!isDetectionStarted) {
        isDetectionStarted = true;
        faceMesh.detectStart(video.elt, gotFaces);
      }
    };
    video.elt.setAttribute("playsinline", "");
    video.elt.onloadeddata = startDetection;
    video.elt.oncanplay = startDetection;
  } else {
    cameraErrorMessage =
      "Camera unavailable. Open via http://localhost (not file://) and allow camera access.";
  }
}

function gotFaces(results) {
  if (Array.isArray(results)) faces = results;
  else if (results) faces = [results];
  else faces = [];
}

function getFacePoints(face) {
  if (!face) return [];
  if (Array.isArray(face.keypoints)) return face.keypoints;
  if (Array.isArray(face.landmarks)) {
    return face.landmarks.map((p) => ({ x: p[0], y: p[1] }));
  }
  if (Array.isArray(face.scaledMesh)) {
    return face.scaledMesh.map((p) => ({ x: p[0], y: p[1] }));
  }
  return [];
}

function getPoint(facePoints, idx) {
  if (idx < 0 || idx >= facePoints.length) return null;
  return facePoints[idx];
}

function getFaceRect(facePoints) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of facePoints) {
    minX = min(minX, p.x);
    maxX = max(maxX, p.x);
    minY = min(minY, p.y);
    maxY = max(maxY, p.y);
  }
  const fw = maxX - minX;
  const fh = maxY - minY;
  const padX = fw * 0.12;
  const padY = fh * 0.15;
  return {
    x: minX - padX,
    y: minY - padY,
    w: fw + padX * 2,
    h: fh + padY * 2,
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
  };
}

/** Map video Y → buffer Y using the same band stack as the warp. */
function videoYToBufferY(py, params) {
  const { faceRect, targetTotalH, heightScale } = params;
  const { y, h } = faceRect;
  const n = letterValues.length;
  const sliceH = h / n;

  if (py <= y) return 0;
  if (py >= y + h) return targetTotalH;

  let destBottom = targetTotalH;
  for (let i = n - 1; i >= 0; i--) {
    const bandTop = y + i * sliceH;
    const bandBottom = y + (i + 1) * sliceH;
    const destH = sliceH * letterValues[i] * heightScale;
    const destTop = destBottom - destH;
    if (py >= bandTop && py <= bandBottom) {
      return map(py, bandTop, bandBottom, destTop, destBottom);
    }
    destBottom = destTop;
  }
  return 0;
}

function landmarkToBuffer(p, faceRect, bufW, params) {
  return {
    x: bufW - (p.x - faceRect.x),
    y: videoYToBufferY(p.y, params),
  };
}

/** Face outline points in warped buffer space (for mask + tight crop). */
function getFaceContourInBuffer(facePoints, faceRect, bufW, params) {
  const pts = [];
  for (const idx of FACE_OVAL) {
    const p = getPoint(facePoints, idx);
    if (!p) continue;
    pts.push(landmarkToBuffer(p, faceRect, bufW, params));
  }
  return pts;
}

function boundsFromPoints(pts, pad) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    minX = min(minX, p.x);
    maxX = max(maxX, p.x);
    minY = min(minY, p.y);
    maxY = max(maxY, p.y);
  }
  if (!isFinite(minX)) return null;
  return {
    x: minX - pad,
    y: minY - pad,
    w: maxX - minX + pad * 2,
    h: maxY - minY + pad * 2,
  };
}

function cropGraphics(g, bounds) {
  const x = max(0, floor(bounds.x));
  const y = max(0, floor(bounds.y));
  const w = max(1, min(g.width - x, ceil(bounds.w)));
  const h = max(1, min(g.height - y, ceil(bounds.h)));
  const out = createGraphics(w, h);
  out.clear();
  out.image(g, -x, -y);
  return out;
}

function toGrayscale(g) {
  g.filter(GRAY);
  return g;
}

/** Downscale + upscale (no smoothing) over the full canvas. */
function applyPixelation() {
  const sw = max(1, floor(W / PIXEL_BLOCK));
  const sh = max(1, floor(H / PIXEL_BLOCK));
  if (!pixelDownBuffer || pixelDownBuffer.width !== sw || pixelDownBuffer.height !== sh) {
    pixelDownBuffer = createGraphics(sw, sh);
  }

  const snap = get(0, 0, W, H);
  const pctx = pixelDownBuffer.drawingContext;
  pctx.imageSmoothingEnabled = false;
  pixelDownBuffer.image(snap, 0, 0, sw, sh);

  const ctx = drawingContext;
  ctx.imageSmoothingEnabled = false;
  image(pixelDownBuffer, 0, 0, W, H);
  ctx.imageSmoothingEnabled = true;
}

function ensureBuffer(ref, w, h) {
  const bw = max(1, ceil(w));
  const bh = max(1, ceil(h));
  if (!ref || ref.width !== bw || ref.height !== bh) {
    return createGraphics(bw, bh);
  }
  return ref;
}

/** White face mesh silhouette + blur (crop-only; warp unchanged). */
function buildFeatherMask(contourPts, bufW, bufH) {
  faceMaskBuffer = ensureBuffer(faceMaskBuffer, bufW, bufH);
  const m = faceMaskBuffer;
  m.clear();
  const ctx = m.drawingContext;

  ctx.fillStyle = "#fff";
  ctx.beginPath();
  if (contourPts.length < 3) {
    ctx.ellipse(bufW / 2, bufH / 2, bufW * 0.38, bufH * 0.48, 0, 0, TWO_PI);
  } else {
    ctx.moveTo(contourPts[0].x, contourPts[0].y);
    for (let i = 1; i < contourPts.length; i++) {
      ctx.lineTo(contourPts[i].x, contourPts[i].y);
    }
    ctx.closePath();
  }

  ctx.filter = `blur(${FEATHER_BLUR_PX}px)`;
  ctx.fill();
  ctx.filter = "none";

  return m;
}

/** Apply feather mask so only the face remains (transparent outside). */
function applyFeatherMask(sourceBuf, maskBuf) {
  const bw = sourceBuf.width;
  const bh = sourceBuf.height;
  faceSoftBuffer = ensureBuffer(faceSoftBuffer, bw, bh);
  const out = faceSoftBuffer;
  out.clear();
  out.image(sourceBuf, 0, 0);

  const ctx = out.drawingContext;
  ctx.globalCompositeOperation = "destination-in";
  ctx.drawImage(maskBuf.elt, 0, 0, bw, bh);
  ctx.globalCompositeOperation = "source-over";
  return out;
}

/** Roll angle from eye line (radians). */
function getFaceRoll(facePoints) {
  const leftEye = getPoint(facePoints, 33);
  const rightEye = getPoint(facePoints, 263);
  if (!leftEye || !rightEye) return 0;
  return atan2(rightEye.y - leftEye.y, rightEye.x - leftEye.x);
}

function ensureWarpBuffer(w, h) {
  const bw = max(1, ceil(w));
  const bh = max(1, ceil(h));
  if (!faceWarpBuffer || faceWarpBuffer.width !== bw || faceWarpBuffer.height !== bh) {
    faceWarpBuffer = createGraphics(bw, bh);
  }
  return faceWarpBuffer;
}

/** Renders warped face into offscreen buffer (mirrored for selfie). Returns buffer or null. */
function renderWarpToBuffer(faceRect) {
  const n = letterValues.length;
  if (n === 0 || !video || !video.elt) return null;

  const { x, y, w, h } = faceRect;
  const sliceH = h / n;
  const rawSum = letterValues.reduce((sum, v) => sum + v, 0);
  const targetTotalH = h * FACE_WARP_HEIGHT_RATIO;
  const heightScale = rawSum > 0 ? targetTotalH / (sliceH * rawSum) : 1;

  const buf = ensureWarpBuffer(w, targetTotalH);
  const ctx = buf.drawingContext;
  const vid = video.elt;

  buf.clear();
  ctx.save();
  ctx.imageSmoothingEnabled = true;
  ctx.translate(buf.width, 0);
  ctx.scale(-1, 1);

  let destY = targetTotalH;
  for (let i = n - 1; i >= 0; i--) {
    const stretch = letterValues[i];
    const srcY = y + i * sliceH;
    const destH = sliceH * stretch * heightScale;
    destY -= destH;

    ctx.drawImage(vid, x, srcY, w, sliceH, 0, destY, w, destH);

    const labelPad = 3;
    ctx.save();
    ctx.translate(labelPad, destY + labelPad);
    ctx.scale(-1, 1);
    ctx.fillStyle = "rgba(255, 255, 255, 0.9)";
    ctx.font = "7px Arial, sans-serif";
    ctx.textAlign = "left";
    ctx.textBaseline = "top";
    ctx.fillText(wrapText[i], 0, 0);
    ctx.restore();
  }

  ctx.restore();

  lastWarpParams = {
    faceRect: { x, y, w, h },
    targetTotalH,
    heightScale,
  };
  return buf;
}

/** Center straightened, feather-cropped warp on black canvas. */
function drawCenteredWarp(buf, roll) {
  const bw = buf.width;
  const bh = buf.height;
  const fitScale = min((W * OUTPUT_PADDING) / bw, (H * OUTPUT_PADDING) / bh);
  const dw = bw * fitScale;
  const dh = bh * fitScale;

  const ctx = drawingContext;
  ctx.save();
  ctx.translate(W / 2, H / 2);
  ctx.rotate(roll);
  ctx.drawImage(buf.elt, -dw * 0.5, -dh * 0.5, dw, dh);
  ctx.restore();
}

function draw() {
  background(0);

  if (
    !cameraErrorMessage &&
    video &&
    video.loadedmetadata &&
    faces.length > 0 &&
    letterValues.length > 0
  ) {
    const facePoints = getFacePoints(faces[0]);
    if (facePoints.length > 0) {
      const rect = getFaceRect(facePoints);
      const roll = getFaceRoll(facePoints);
      const warpBuf = renderWarpToBuffer(rect);
      if (warpBuf && lastWarpParams) {
        const contour = getFaceContourInBuffer(
          facePoints,
          rect,
          warpBuf.width,
          lastWarpParams
        );
        const mask = buildFeatherMask(
          contour,
          warpBuf.width,
          warpBuf.height
        );
        const masked = applyFeatherMask(warpBuf, mask);
        const cropPad = CROP_PAD_PX + FEATHER_BLUR_PX * 0.5;
        const cropBounds = boundsFromPoints(contour, cropPad);
        const tight =
          cropBounds != null ? cropGraphics(masked, cropBounds) : masked;
        drawCenteredWarp(toGrayscale(tight), roll);
      }
    }
  }

  applyPixelation();
}

