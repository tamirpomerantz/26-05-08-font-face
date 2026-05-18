/**
 * Face Goo playback: applies a fixed warp JSON to the live webcam (view only).
 */

const W = 640;
const H = 480;
const GRID_COLS = 36;
const GRID_ROWS = 27;

/** Pin landmarks (fixed). Strength / radii are randomized on load and with spacebar. */
const WARP_PIN_TEMPLATE = [
  { keyIndex: 159, name: "rightEye" },
  { keyIndex: 386, name: "leftEye" },
  { keyIndex: 316 },
  { keyIndex: 10, name: "faceOval" },
  { keyIndex: 152, name: "faceOval" },
  { keyIndex: 66, name: "rightEyebrow" },
  { keyIndex: 282, name: "leftEyebrow" },
  { keyIndex: 234, name: "faceOval" },
  { keyIndex: 323, name: "faceOval" },
];

const RANDOM_STRENGTH = [10, 55];
const RANDOM_RADIUS_X = [50, 160];
const RANDOM_RADIUS_Y = [35, 160];
const BROW_RADIUS_X = [70, 120];
const BROW_RADIUS_Y = [28, 52];

let faceMesh;
let video;
let faces = [];
let baseVerts = [];
let warpPins = [];

let playBtnEl;
let pauseBtnEl;
let isPaused = false;
let pausedSnapshot = null;
let pendingPause = false;

function preload() {
  faceMesh = ml5.faceMesh({
    maxFaces: 1,
    refineLandmarks: false,
    flipped: false,
  });
}

function setup() {
  createCanvas(W, H, WEBGL);
  noStroke();

  randomizeWarpPins();

  video = createCapture(VIDEO, { flipped: true });
  video.size(W, H);
  video.hide();

  faceMesh.detectStart(video.elt, gotFaces);
  initMesh();
  bindTransport();
  updateTransportButtons();
}

function randomizeWarpPins() {
  warpPins = WARP_PIN_TEMPLATE.map((entry) => {
    const isBrow = entry.name && entry.name.includes("Eyebrow");
    return {
      keyIndex: entry.keyIndex,
      name: entry.name || null,
      strength: floor(random(RANDOM_STRENGTH[0], RANDOM_STRENGTH[1] + 1)),
      radiusX: floor(
        random(
          isBrow ? BROW_RADIUS_X[0] : RANDOM_RADIUS_X[0],
          (isBrow ? BROW_RADIUS_X[1] : RANDOM_RADIUS_X[1]) + 1
        )
      ),
      radiusY: floor(
        random(
          isBrow ? BROW_RADIUS_Y[0] : RANDOM_RADIUS_Y[0],
          (isBrow ? BROW_RADIUS_Y[1] : RANDOM_RADIUS_Y[1]) + 1
        )
      ),
    };
  });
}

function bindTransport() {
  playBtnEl = document.getElementById("playBtn");
  pauseBtnEl = document.getElementById("pauseBtn");

  if (playBtnEl) {
    playBtnEl.addEventListener("click", () => {
      if (!isPaused) return;
      isPaused = false;
      pausedSnapshot = null;
      if (video && video.elt) video.elt.play();
      updateTransportButtons();
    });
  }

  if (pauseBtnEl) {
    pauseBtnEl.addEventListener("click", () => {
      if (isPaused) return;
      pendingPause = true;
    });
  }
}

function updateTransportButtons() {
  if (playBtnEl) playBtnEl.disabled = !isPaused;
  if (pauseBtnEl) pauseBtnEl.disabled = isPaused;
}

function displayX(x) {
  return W - x;
}

function displayKeypoint(kp) {
  return { x: displayX(kp.x), y: kp.y };
}

function gotFaces(results) {
  faces = results || [];
}

function initMesh() {
  baseVerts = [];
  for (let row = 0; row <= GRID_ROWS; row++) {
    for (let col = 0; col <= GRID_COLS; col++) {
      const u = col / GRID_COLS;
      const v = row / GRID_ROWS;
      baseVerts.push({ x: u * W, y: v * H, u, v });
    }
  }
}

function bulgeFromPin(pin, face) {
  const raw = face.keypoints[pin.keyIndex];
  if (!raw) return null;
  const p = displayKeypoint(raw);
  return {
    x: p.x,
    y: p.y,
    radiusX: pin.radiusX,
    radiusY: pin.radiusY,
    amount: pin.strength,
  };
}

function getWarpBulges() {
  if (!faces.length) return [];
  const face = faces[0];
  if (!face.keypoints) return [];
  return warpPins.map((pin) => bulgeFromPin(pin, face)).filter(Boolean);
}

function warpVertex(base, bulges) {
  let x = base.x;
  let y = base.y;

  if (!bulges || bulges.length === 0) {
    return { x, y, u: base.u, v: base.v };
  }

  for (const bulge of bulges) {
    const dx = base.x - bulge.x;
    const dy = base.y - bulge.y;
    const rx = max(1, bulge.radiusX);
    const ry = max(1, bulge.radiusY);
    const ellipseDist = Math.hypot(dx / rx, dy / ry);
    if (ellipseDist > 0.001 && ellipseDist < 1) {
      const t = 1 - ellipseDist;
      const push = bulge.amount * t * t;
      const len = Math.hypot(dx, dy);
      if (len > 0.001) {
        x += (dx / len) * push;
        y += (dy / len) * push;
      }
    }
  }

  return { x, y, u: base.u, v: base.v };
}

function drawWarpedVideo(bulges) {
  if (!video || !video.loadedmetadata) return;

  texture(video);
  textureMode(NORMAL);

  beginShape(TRIANGLES);
  for (let row = 0; row < GRID_ROWS; row++) {
    for (let col = 0; col < GRID_COLS; col++) {
      const i = row * (GRID_COLS + 1) + col;
      const a = warpVertex(baseVerts[i], bulges);
      const b = warpVertex(baseVerts[i + 1], bulges);
      const c = warpVertex(baseVerts[i + GRID_COLS + 1], bulges);
      const d = warpVertex(baseVerts[i + GRID_COLS + 2], bulges);

      addTriangle(a, b, c);
      addTriangle(b, d, c);
    }
  }
  endShape();
}

function addTriangle(a, b, c) {
  vertex(a.x - W / 2, a.y - H / 2, 0, 1 - a.u, a.v);
  vertex(b.x - W / 2, b.y - H / 2, 0, 1 - b.u, b.v);
  vertex(c.x - W / 2, c.y - H / 2, 0, 1 - c.u, c.v);
}

function draw() {
  if (isPaused && pausedSnapshot) {
    background(0);
    image(pausedSnapshot, 0, 0);
    return;
  }

  background(0);
  if (!video || !video.loadedmetadata) return;

  drawWarpedVideo(getWarpBulges());

  if (pendingPause) {
    pausedSnapshot = get(0, 0, width, height);
    isPaused = true;
    pendingPause = false;
    if (video && video.elt) video.elt.pause();
    updateTransportButtons();
  }
}

function keyPressed() {
  if (key === " ") {
    randomizeWarpPins();
    return false;
  }
}