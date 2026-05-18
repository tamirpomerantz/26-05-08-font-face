/**
 * Face mesh liquify: per-point strength / radius, selection UI, JSON export.
 */

const W = 640;
const H = 480;
const GRID_COLS = 36;
const GRID_ROWS = 27;
const HOVER_RADIUS = 40;
const RADIUS_MIN = 30;
const RADIUS_MAX = 400;
const RADIUS_STEP = 15;
const DEFAULT_STRENGTH = 72;
const DEFAULT_RADIUS_X = 160;
const DEFAULT_RADIUS_Y = 160;

let faceMesh;
let video;
let faces = [];
let baseVerts = [];
let warpPins = [];
let selectedKeyIndex = null;

let showFaceGrid = true;
let showPoints = true;
let meshConnections = [];

let pointEditorEl;
let pointTitleEl;
let strengthSliderEl;
let strengthValEl;
let radiusXSliderEl;
let radiusYSliderEl;
let radiusXValEl;
let radiusYValEl;
let jsonExportEl;
let clearPinsBtnEl;
let deletePinBtnEl;
let copyJsonBtnEl;
let importJsonBtnEl;
let showGridToggleEl;
let showPointsToggleEl;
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
  const canvas = createCanvas(W, H, WEBGL);
  canvas.parent("canvasHost");
  noStroke();

  video = createCapture(VIDEO, { flipped: true });
  video.size(W, H);
  video.hide();

  faceMesh.detectStart(video.elt, gotFaces);
  if (typeof faceMesh.getConnections === "function") {
    meshConnections = faceMesh.getConnections();
  }
  initMesh();
  bindControls();
  updateTransportButtons();
  updateJsonExport();
}

function updateTransportButtons() {
  if (playBtnEl) playBtnEl.disabled = !isPaused;
  if (pauseBtnEl) pauseBtnEl.disabled = isPaused;
}

function bindControls() {
  pointEditorEl = document.getElementById("pointEditor");
  pointTitleEl = document.getElementById("pointTitle");
  strengthSliderEl = document.getElementById("strengthSlider");
  strengthValEl = document.getElementById("strengthVal");
  radiusXSliderEl = document.getElementById("radiusXSlider");
  radiusYSliderEl = document.getElementById("radiusYSlider");
  radiusXValEl = document.getElementById("radiusXVal");
  radiusYValEl = document.getElementById("radiusYVal");
  jsonExportEl = document.getElementById("jsonExport");
  clearPinsBtnEl = document.getElementById("clearPinsBtn");
  deletePinBtnEl = document.getElementById("deletePinBtn");
  copyJsonBtnEl = document.getElementById("copyJsonBtn");
  importJsonBtnEl = document.getElementById("importJsonBtn");
  showGridToggleEl = document.getElementById("showGridToggle");
  showPointsToggleEl = document.getElementById("showPointsToggle");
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

  const onEditorInput = () => {
    applyEditorToSelectedPin();
    updateJsonExport();
  };

  if (strengthSliderEl) strengthSliderEl.addEventListener("input", onEditorInput);
  if (radiusXSliderEl) radiusXSliderEl.addEventListener("input", onEditorInput);
  if (radiusYSliderEl) radiusYSliderEl.addEventListener("input", onEditorInput);

  if (deletePinBtnEl) {
    deletePinBtnEl.addEventListener("click", () => {
      if (selectedKeyIndex == null) return;
      removePin(selectedKeyIndex);
      deselectPin();
      updateJsonExport();
    });
  }

  if (clearPinsBtnEl) {
    clearPinsBtnEl.addEventListener("click", () => {
      warpPins = [];
      deselectPin();
      updateJsonExport();
    });
  }

  if (copyJsonBtnEl) {
    copyJsonBtnEl.addEventListener("click", async () => {
      const text = getWarpConfigJSON();
      try {
        await navigator.clipboard.writeText(text);
        copyJsonBtnEl.textContent = "Copied!";
        setTimeout(() => {
          copyJsonBtnEl.textContent = "Copy JSON";
        }, 1200);
      } catch {
        if (jsonExportEl) {
          jsonExportEl.select();
          document.execCommand("copy");
        }
      }
    });
  }

  if (importJsonBtnEl) {
    importJsonBtnEl.addEventListener("click", () => {
      const raw = window.prompt("Paste warp config JSON:");
      if (raw) loadWarpConfig(raw);
    });
  }

  if (showGridToggleEl) {
    showFaceGrid = showGridToggleEl.checked;
    showGridToggleEl.addEventListener("change", () => {
      showFaceGrid = showGridToggleEl.checked;
    });
  }

  if (showPointsToggleEl) {
    showPoints = showPointsToggleEl.checked;
    showPointsToggleEl.addEventListener("change", () => {
      showPoints = showPointsToggleEl.checked;
    });
  }

  const panel = document.querySelector(".panel");
  if (panel) {
    panel.addEventListener("mousedown", (e) => e.stopPropagation());
  }
}

function displayX(x) {
  return W - x;
}

function displayKeypoint(kp) {
  return { x: displayX(kp.x), y: kp.y, name: kp.name || null };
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

function getPin(keyIndex) {
  return warpPins.find((p) => p.keyIndex === keyIndex) || null;
}

function defaultPin(keyIndex, name) {
  return {
    keyIndex,
    name: name || null,
    strength: DEFAULT_STRENGTH,
    radiusX: DEFAULT_RADIUS_X,
    radiusY: DEFAULT_RADIUS_Y,
  };
}

function getHoverTarget() {
  if (!faces.length) return null;
  const face = faces[0];
  if (!face.keypoints || face.keypoints.length === 0) return null;

  let nearestIndex = -1;
  let nearestDist = HOVER_RADIUS;

  for (let i = 0; i < face.keypoints.length; i++) {
    const kp = displayKeypoint(face.keypoints[i]);
    const d = dist(mouseX, mouseY, kp.x, kp.y);
    if (d < nearestDist) {
      nearestDist = d;
      nearestIndex = i;
    }
  }

  if (nearestIndex < 0) return null;

  const raw = face.keypoints[nearestIndex];
  return {
    keyIndex: nearestIndex,
    keypoint: displayKeypoint(raw),
    name: raw.name || null,
  };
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
    keyIndex: pin.keyIndex,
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

function drawFaceMeshGrid(face) {
  if (!showFaceGrid || !face.keypoints || meshConnections.length === 0) return;

  push();
  translate(-W / 2, -H / 2);
  stroke(0, 220, 120, 70);
  strokeWeight(1);
  noFill();

  beginShape(LINES);
  for (const edge of meshConnections) {
    const a = displayKeypoint(face.keypoints[edge[0]]);
    const b = displayKeypoint(face.keypoints[edge[1]]);
    if (!a || !b) continue;
    vertex(a.x, a.y, 0);
    vertex(b.x, b.y, 0);
  }
  endShape();
  pop();
}

function drawBulgeEllipse(bulge, strokeColor, alpha) {
  noFill();
  stroke(strokeColor[0], strokeColor[1], strokeColor[2], alpha);
  strokeWeight(1.5);
  ellipse(bulge.x, bulge.y, bulge.radiusX * 2, bulge.radiusY * 2);
}

function drawKeypoints(face, hover) {
  if (!showPoints) return;

  push();
  translate(-W / 2, -H / 2);

  const pinned = new Set(warpPins.map((p) => p.keyIndex));

  for (const pin of warpPins) {
    const b = bulgeFromPin(pin, face);
    if (!b) continue;
    const isSelected = selectedKeyIndex === pin.keyIndex;
    drawBulgeEllipse(b, isSelected ? [120, 200, 255] : [255, 160, 80], isSelected ? 200 : 120);
  }

  for (let i = 0; i < face.keypoints.length; i++) {
    const kp = displayKeypoint(face.keypoints[i]);
    const isPinned = pinned.has(i);
    const isSelected = selectedKeyIndex === i;
    const isHover = hover && hover.keyIndex === i;

    if (isSelected) {
      fill(120, 200, 255, 240);
      circle(kp.x, kp.y, 14);
    } else if (isPinned) {
      fill(255, 120, 60, 230);
      circle(kp.x, kp.y, 10);
    } else if (isHover) {
      fill(255, 90, 90, 200);
      circle(kp.x, kp.y, 8);
    } else {
      const d = dist(mouseX, mouseY, kp.x, kp.y);
      const near = d < HOVER_RADIUS;
      fill(near ? 120 : 0, near ? 255 : 200, near ? 120 : 0, near ? 160 : 90);
      circle(kp.x, kp.y, near ? 6 : 3);
    }
  }

  pop();
}

function showPointEditor(show) {
  if (!pointEditorEl) return;
  pointEditorEl.classList.toggle("visible", show);
}

function syncEditorFromPin(pin) {
  if (!pin) return;
  if (strengthSliderEl) strengthSliderEl.value = String(pin.strength);
  if (radiusXSliderEl) radiusXSliderEl.value = String(pin.radiusX);
  if (radiusYSliderEl) radiusYSliderEl.value = String(pin.radiusY);
  if (strengthValEl) strengthValEl.textContent = String(round(pin.strength));
  if (radiusXValEl) radiusXValEl.textContent = String(round(pin.radiusX));
  if (radiusYValEl) radiusYValEl.textContent = String(round(pin.radiusY));
  if (pointTitleEl) {
    const label = pin.name ? `${pin.name}` : "landmark";
    pointTitleEl.textContent = `Point ${pin.keyIndex} (${label})`;
  }
}

function applyEditorToSelectedPin() {
  const pin = getPin(selectedKeyIndex);
  if (!pin) return;
  if (strengthSliderEl) pin.strength = Number(strengthSliderEl.value);
  if (radiusXSliderEl) pin.radiusX = Number(radiusXSliderEl.value);
  if (radiusYSliderEl) pin.radiusY = Number(radiusYSliderEl.value);
  if (strengthValEl) strengthValEl.textContent = String(round(pin.strength));
  if (radiusXValEl) radiusXValEl.textContent = String(round(pin.radiusX));
  if (radiusYValEl) radiusYValEl.textContent = String(round(pin.radiusY));
}

function selectPin(keyIndex) {
  selectedKeyIndex = keyIndex;
  const pin = getPin(keyIndex);
  if (!pin) return;
  showPointEditor(true);
  syncEditorFromPin(pin);
}

function deselectPin() {
  selectedKeyIndex = null;
  showPointEditor(false);
}

function removePin(keyIndex) {
  warpPins = warpPins.filter((p) => p.keyIndex !== keyIndex);
}

function ensurePin(target) {
  let pin = getPin(target.keyIndex);
  if (!pin) {
    pin = defaultPin(target.keyIndex, target.name);
    warpPins.push(pin);
  }
  return pin;
}

function getWarpConfigJSON() {
  const payload = {
    version: 1,
    pins: warpPins.map((p) => ({
      keyIndex: p.keyIndex,
      ...(p.name ? { name: p.name } : {}),
      strength: p.strength,
      radiusX: p.radiusX,
      radiusY: p.radiusY,
    })),
  };
  return JSON.stringify(payload, null, 2);
}

function updateJsonExport() {
  if (jsonExportEl) jsonExportEl.value = getWarpConfigJSON();
}

function loadWarpConfig(raw) {
  try {
    const data = JSON.parse(raw);
    const list = Array.isArray(data) ? data : data.pins;
    if (!Array.isArray(list)) throw new Error("Expected pins array");

    warpPins = list.map((entry) => ({
      keyIndex: entry.keyIndex,
      name: entry.name || null,
      strength: Number(entry.strength ?? DEFAULT_STRENGTH),
      radiusX: Number(entry.radiusX ?? DEFAULT_RADIUS_X),
      radiusY: Number(entry.radiusY ?? DEFAULT_RADIUS_Y),
    }));

    deselectPin();
    updateJsonExport();
  } catch (err) {
    window.alert(`Invalid JSON: ${err.message}`);
  }
}

function draw() {
  if (isPaused && pausedSnapshot) {
    background(10);
    image(pausedSnapshot, 0, 0);
    return;
  }

  background(10);
  if (!video || !video.loadedmetadata) return;

  const bulges = getWarpBulges();
  const hover = getHoverTarget();

  drawWarpedVideo(bulges);

  if (faces.length > 0) {
    const face = faces[0];
    drawFaceMeshGrid(face);
    drawKeypoints(face, hover);
  }

  if (pendingPause) {
    pausedSnapshot = get(0, 0, width, height);
    isPaused = true;
    pendingPause = false;
    if (video && video.elt) video.elt.pause();
    updateTransportButtons();
  }
}

function clickIsOnCanvas(event) {
  const canvas = document.querySelector("#canvasHost canvas");
  if (!canvas) return true;
  if (!event || !event.target) {
    return mouseX >= 0 && mouseX <= width && mouseY >= 0 && mouseY <= height;
  }
  return event.target === canvas || canvas.contains(event.target);
}

function mousePressed(event) {
  if (!clickIsOnCanvas(event)) return;
  if (isPaused) return;

  const target = getHoverTarget();
  if (!target) {
    deselectPin();
    return;
  }

  ensurePin(target);
  selectPin(target.keyIndex);
  updateJsonExport();
}

function adjustSelectedRadii(delta) {
  const pin = getPin(selectedKeyIndex);
  if (!pin) return;
  pin.radiusX = constrain(pin.radiusX + delta, RADIUS_MIN, RADIUS_MAX);
  pin.radiusY = constrain(pin.radiusY + delta, RADIUS_MIN, RADIUS_MAX);
  syncEditorFromPin(pin);
  updateJsonExport();
}

function keyPressed() {
  if (key === "[") {
    adjustSelectedRadii(-RADIUS_STEP);
    return false;
  }
  if (key === "]") {
    adjustSelectedRadii(RADIUS_STEP);
    return false;
  }
}
