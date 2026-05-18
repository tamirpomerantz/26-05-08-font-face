/**
 * Face feature scaling: each organ stays a rectangle, scaled around its center.
 * Detection via ml5 FaceMesh only (face parts + mesh indices).
 */

const W = 640;
const H = 480;
const DEFAULT_PADDING = 0.12;
const SMOOTH_POS = 0.2;
const SMOOTH_SIZE = 0.14;
const SCALE_MIN = 0.5;
const SCALE_MAX = 4;

let faceMesh;
let video;
let faces = [];
let isDetectionStarted = false;
let cameraErrorMessage = "";
let isPaused = false;
let pausedSnapshot = null;
let pendingPause = false;
let playBtnEl = null;
let stopBtnEl = null;
let videoFrame = null;
const smoothedRects = {};

function updateTransportButtons() {
  if (playBtnEl) playBtnEl.disabled = !isPaused;
  if (stopBtnEl) stopBtnEl.disabled = isPaused;
}

/**
 * FaceMesh face parts (face.leftEye, etc.) or dense mesh index lists.
 * @see https://docs.ml5js.org/#/reference/facemesh
 */
const FEATURES = [
  { id: "leftEye", source: "part", part: "leftEye", scale: 1.28, padding: 0.14 },
  { id: "rightEye", source: "part", part: "rightEye", scale: 1.18, padding: 0.14 },
  { id: "nose", source: "part", part: "nose", scale: 1.12, padding: 0.18 },
  { id: "leftEar", source: "part", part: "leftEar", scale: 1.15, padding: 0.22 },
  { id: "rightEar", source: "part", part: "rightEar", scale: 1.12, padding: 0.22 },
  { id: "lips", source: "part", part: "lips", scale: 1.05, padding: 0.12 },
  { id: "chin", source: "part", part: "chin", scale: 1.08, padding: 0.16 },
];

function preload() {
  faceMesh = ml5.faceMesh({ maxFaces: 1, refineLandmarks: false, flipped: true });
}

function setup() {
  createCanvas(W, H);

  playBtnEl = document.getElementById("playBtn");
  stopBtnEl = document.getElementById("stopBtn");

  if (playBtnEl) {
    playBtnEl.addEventListener("click", () => {
      if (!isPaused) return;
      isPaused = false;
      pausedSnapshot = null;
      if (video && video.elt) video.elt.play();
      updateTransportButtons();
    });
  }
  if (stopBtnEl) {
    stopBtnEl.addEventListener("click", () => {
      if (isPaused) return;
      pendingPause = true;
    });
  }
  updateTransportButtons();

  const mediaDevicesAvailable =
    typeof navigator !== "undefined" &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function";

  if (mediaDevicesAvailable) {
    video = createCapture(VIDEO, { flipped: true });
    video.size(W, H);
    video.hide();

    const startDetection = () => {
      if (!isDetectionStarted) {
        isDetectionStarted = true;
        faceMesh.detectStart(video, gotFaces);
      }
    };

    video.elt.setAttribute("playsinline", "");
    video.elt.onloadeddata = startDetection;
    video.elt.oncanplay = startDetection;
  } else {
    cameraErrorMessage =
      "Camera API is unavailable. Open via localhost or HTTPS and allow camera permissions.";
  }
}

function gotFaces(results) {
  faces = results || [];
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

function rectFromBounds(minX, minY, maxX, maxY) {
  const w = max(1, maxX - minX);
  const h = max(1, maxY - minY);
  return {
    x: minX,
    y: minY,
    w,
    h,
    cx: minX + w / 2,
    cy: minY + h / 2,
  };
}

function bboxIsNormalized(x, y, w, h) {
  return x <= 1 && y <= 1 && w <= 1 && h <= 1;
}

function partToPixels(part) {
  let x = part.x;
  let y = part.y;
  let w = part.width;
  let h = part.height;

  if (part.centerX != null && part.centerY != null) {
    x = part.centerX - w / 2;
    y = part.centerY - h / 2;
  }

  if (bboxIsNormalized(x, y, w, h)) {
    x *= W;
    y *= H;
    w *= W;
    h *= H;
  }

  return { x, y, w, h };
}

function pointsToPixels(points) {
  let maxX = 0;
  let maxY = 0;
  for (const p of points) {
    if (p && p.x != null) maxX = max(maxX, p.x);
    if (p && p.y != null) maxY = max(maxY, p.y);
  }
  const normalized = maxX <= 1 && maxY <= 1;
  if (!normalized) return points;
  return points.map((p) => ({
    x: p.x * W,
    y: p.y * H,
  }));
}

function getPartFeatureRect(face, partName, paddingRatio) {
  const part = face[partName];
  if (!part) return null;

  const pad = paddingRatio ?? DEFAULT_PADDING;

  if (part.keypoints && part.keypoints.length > 0) {
    return getPointsFeatureRect(pointsToPixels(part.keypoints), pad);
  }

  if (part.width == null || part.height == null) return null;

  const { x, y, w, h } = partToPixels(part);
  const padX = w * pad;
  const padY = h * pad;

  return rectFromBounds(
    constrain(x - padX, 0, W),
    constrain(y - padY, 0, H),
    constrain(x + w + padX, 0, W),
    constrain(y + h + padY, 0, H)
  );
}

function getPointsFeatureRect(points, paddingRatio) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let count = 0;

  for (const p of points) {
    if (!p || p.x == null || p.y == null) continue;
    minX = min(minX, p.x);
    maxX = max(maxX, p.x);
    minY = min(minY, p.y);
    maxY = max(maxY, p.y);
    count++;
  }

  if (count === 0) return null;

  const pad = paddingRatio ?? DEFAULT_PADDING;
  const fw = maxX - minX;
  const fh = maxY - minY;
  const padX = fw * pad;
  const padY = fh * pad;

  return rectFromBounds(
    constrain(minX - padX, 0, W),
    constrain(minY - padY, 0, H),
    constrain(maxX + padX, 0, W),
    constrain(maxY + padY, 0, H)
  );
}

function getMeshFeatureRect(points, indices, paddingRatio) {
  const subset = [];
  for (const idx of indices) {
    const p = points[idx];
    if (p) subset.push(p);
  }
  return getPointsFeatureRect(subset, paddingRatio);
}

function getFeatureRect(feature, face, meshPoints) {
  const pad = feature.padding ?? DEFAULT_PADDING;
  if (feature.source === "part") {
    return getPartFeatureRect(face, feature.part, pad);
  }
  return getMeshFeatureRect(meshPoints, feature.indices, pad);
}

function randomizeFeatureScales() {
  for (const feature of FEATURES) {
    feature.scale = random(SCALE_MIN, SCALE_MAX);
  }
}

function syncRectEdges(rect) {
  rect.x = rect.cx - rect.w / 2;
  rect.y = rect.cy - rect.h / 2;
}

function smoothRect(id, target) {
  if (!target) return null;

  let s = smoothedRects[id];
  if (!s) {
    s = { cx: target.cx, cy: target.cy, w: target.w, h: target.h };
    smoothedRects[id] = s;
  } else {
    s.cx = lerp(s.cx, target.cx, SMOOTH_POS);
    s.cy = lerp(s.cy, target.cy, SMOOTH_POS);
    s.w = lerp(s.w, target.w, SMOOTH_SIZE);
    s.h = lerp(s.h, target.h, SMOOTH_SIZE);
  }

  syncRectEdges(s);
  return s;
}

function clearSmoothedRects() {
  for (const key of Object.keys(smoothedRects)) delete smoothedRects[key];
}

function ensureVideoFrame() {
  if (!videoFrame) {
    videoFrame = createGraphics(W, H);
    videoFrame.pixelDensity(1);
  }
  return videoFrame;
}

/** Scale patch inside original rect; center of organ stays fixed. */
function drawScaledFeature(source, rect, scale) {
  const { x, y, w, h, cx, cy } = rect;
  const sw = w * scale;
  const sh = h * scale;
  const dx = cx - sw / 2;
  const dy = cy - sh / 2;

  const ix = constrain(floor(x), 0, W - 1);
  const iy = constrain(floor(y), 0, H - 1);
  const iw = max(1, min(W - ix, ceil(w)));
  const ih = max(1, min(H - iy, ceil(h)));

  const patch = source.get(ix, iy, iw, ih);
  image(patch, dx, dy, sw, sh);
}

function draw() {
  if (isPaused && pausedSnapshot) {
    background(0);
    image(pausedSnapshot, 0, 0);
    return;
  }

  background(0);

  if (cameraErrorMessage) {
    fill(255, 90, 90);
    noStroke();
    textAlign(CENTER, CENTER);
    textSize(14);
    text(cameraErrorMessage, W / 2, H / 2, W - 48);
    return;
  }

  if (!video || !video.loadedmetadata) return;

  image(video, 0, 0, W, H);

  const frame = ensureVideoFrame();
  frame.image(video, 0, 0, W, H);

  const face = faces.length > 0 ? faces[0] : null;
  if (!face) {
    clearSmoothedRects();
    return;
  }

  const meshPoints = getFacePoints(face);

  const drawOrder = [
    "forehead",
    "leftEar",
    "rightEar",
    "chin",
    "nose",
    // "lips",
    // "leftEye",
    // "rightEye",
  ];

  for (const id of drawOrder) {
    const feature = FEATURES.find((f) => f.id === id);
    if (!feature) continue;

    const target = getFeatureRect(feature, face, meshPoints);
    if (!target) continue;

    const rect = smoothRect(id, target);
    const drawScale = constrain(feature.scale, SCALE_MIN, SCALE_MAX);
    drawScaledFeature(frame, rect, drawScale);
  }

  if (pendingPause) {
    pausedSnapshot = get(0, 0, width, height);
    isPaused = true;
    pendingPause = false;
    if (video && video.elt) video.elt.pause();
    updateTransportButtons();
  }
}

function keyPressed() {
  if (key !== " ") return;
  randomizeFeatureScales();
  return false;
}
