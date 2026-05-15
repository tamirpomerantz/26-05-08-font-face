/**
 * סקיצה המשתמשת ב-ml5.js FaceMesh כדי לעוות אותיות על מבנה הפנים בזמן אמת.
 * האות נבחרת באופן אקראי וממופה לנקודות העיגון של רשת הפנים (Face Mesh),
 * כך שהיא מתעוותת ומתאימה את עצמה לקימורי הפנים (אף, עיניים, לחיים וכו').
 */

let faceMesh;
let video;
let myFont;
let letters = ['A', 'B', 'C', 'D', 'E', 'Z', 'X', 'M', 'W'];
let selectedLetter;
const videoW = 640;
const videoH = 480;
const previewW = 260;
let morphFactor = 0.65; // ערך דינמי בפועל (0-1)
let faces = [];
let letterPoints = [];
let pointsMapping = []; // מערך המקשר בין נקודות האות לאינדקסים ברשת הפנים
let contourRanges = [];
let uvCoords = [];
let cameraErrorMessage = "";
let statusMessage = "Initializing camera...";
let isDetectionStarted = false;
let prevAnchor = null;
let letterLayer;
const minMorph = 0.45;
const maxMorph = 0.97;
const noiseSpatialScale = 0.35;
let letterBlurPx = 6;
let letterContrastPct = 170;
let blurSliderEl = null;
let contrastSliderEl = null;
let blurValueEl = null;
let contrastValueEl = null;
let letterLevelsThreshold = 0.5;
const blurMin = 0;
const blurMax = 12;
const levelsMin = 100;
const levelsMax = 300;

let isPaused = false;
let pausedSnapshot = null;
let pendingPause = false;
let playBtnEl = null;
let pauseBtnEl = null;

function updateTransportButtons() {
  if (playBtnEl) playBtnEl.disabled = !isPaused;
  if (pauseBtnEl) pauseBtnEl.disabled = isPaused;
}

function buildLetterData(letter) {
  selectedLetter = letter;
  pointsMapping = [];
  contourRanges = [];

  const fontSize = 400;
  letterPoints = myFont.textToPoints(selectedLetter, 0, 0, fontSize, {
    sampleFactor: 0.2 // כמות נקודות ליצירת האות
  });

  // זיהוי קונטורים נפרדים באות כדי למנוע "קפיצות" בין חורים/חלקים
  // (למשל B עם שתי לולאות פנימיות)
  if (letterPoints.length > 0) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (let p of letterPoints) {
      if (p.x < minX) minX = p.x;
      if (p.x > maxX) maxX = p.x;
      if (p.y < minY) minY = p.y;
      if (p.y > maxY) maxY = p.y;
    }
    const glyphDiag = dist(minX, minY, maxX, maxY);
    const jumpThreshold = max(18, glyphDiag * 0.06);

    let startIdx = 0;
    for (let i = 1; i < letterPoints.length; i++) {
      const a = letterPoints[i - 1];
      const b = letterPoints[i];
      const stepDist = dist(a.x, a.y, b.x, b.y);
      if (stepDist > jumpThreshold) {
        contourRanges.push({ start: startIdx, end: i - 1 });
        startIdx = i;
      }
    }
    contourRanges.push({ start: startIdx, end: letterPoints.length - 1 });
  }

  // חישוב גבולות האות לצורך נרמול (Normalizing)
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  for (let p of letterPoints) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  // שמירת נקודות מנורמלות (0 עד 1)
  for (let p of letterPoints) {
    p.nx = map(p.x, minX, maxX, 0, 1);
    p.ny = map(p.y, minY, maxY, 0, 1);
    // מרכז התחלתי למסך
    p.origX = map(p.nx, 0, 1, width * 0.25, width * 0.75);
    p.origY = map(p.ny, 0, 1, height * 0.25, height * 0.75);
  }

  // יצירת מיפוי: לכל נקודה באות, נמצא את הנקודה הכי קרובה ברשת הפנים לפי קואורדינטות UV
  for (let p of letterPoints) {
    let closestIndex = 0;
    let minDist = Infinity;
    for (let i = 0; i < uvCoords.length; i++) {
      let d = dist(p.nx, p.ny, uvCoords[i][0], uvCoords[i][1]);
      if (d < minDist) {
        minDist = d;
        closestIndex = i;
      }
    }
    pointsMapping.push(closestIndex);
  }
}

function preload() {
  // טעינת מודל FaceMesh
  faceMesh = ml5.faceMesh({ maxFaces: 1, flipped: true });
  // טעינת הגופן
  myFont = loadFont('aaa.ttf');
}

function setup() {
  createCanvas(videoW + previewW, videoH);
  letterLayer = createGraphics(videoW, videoH);
  blurSliderEl = document.getElementById("blurSlider");
  contrastSliderEl = document.getElementById("contrastSlider");
  blurValueEl = document.getElementById("blurValue");
  contrastValueEl = document.getElementById("contrastValue");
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
  updateTransportButtons();

  if (blurSliderEl) {
    blurSliderEl.value = String(letterBlurPx);
    blurSliderEl.addEventListener("input", () => {
      letterBlurPx = parseFloat(blurSliderEl.value);
      if (blurValueEl) blurValueEl.textContent = letterBlurPx.toFixed(1);
    });
  }
  if (contrastSliderEl) {
    contrastSliderEl.value = String(letterContrastPct);
    contrastSliderEl.addEventListener("input", () => {
      letterContrastPct = parseInt(contrastSliderEl.value, 10);
      letterLevelsThreshold = map(letterContrastPct, levelsMin, levelsMax, 0.72, 0.28, true);
      if (contrastValueEl) contrastValueEl.textContent = String(letterContrastPct);
    });
  }
  if (blurValueEl) blurValueEl.textContent = letterBlurPx.toFixed(1);
  if (contrastValueEl) contrastValueEl.textContent = String(letterContrastPct);
  letterLevelsThreshold = map(letterContrastPct, levelsMin, levelsMax, 0.72, 0.28, true);

  // הגדרת המצלמה (עם בדיקה מוקדמת לזמינות getUserMedia)
  const mediaDevicesAvailable =
    typeof navigator !== "undefined" &&
    navigator.mediaDevices &&
    typeof navigator.mediaDevices.getUserMedia === "function";

  if (mediaDevicesAvailable) {
    video = createCapture(VIDEO, { flipped: true });
    video.size(videoW, videoH);
    video.hide();

    // מתחילים זיהוי רק אחרי שהוידאו באמת מוכן
    const startDetection = () => {
      if (!isDetectionStarted) {
        isDetectionStarted = true;
        statusMessage = "Looking for a face...";
        faceMesh.detectStart(video.elt, gotFaces);
      }
    };

    video.elt.setAttribute("playsinline", "");
    video.elt.onloadeddata = startDetection;
    video.elt.oncanplay = startDetection;
  } else {
    cameraErrorMessage = "Camera API is unavailable. Open via localhost or HTTPS and allow camera permissions.";
  }

  // קבלת קואורדינטות ה-UV של רשת הפנים (מיפוי סטנדרטי של פנים ליריעה דו-ממדית)
  uvCoords = faceMesh.getUVCoords();
  buildLetterData(random(letters));

}

function gotFaces(results) {
  if (Array.isArray(results)) {
    faces = results;
  } else if (results) {
    faces = [results];
  } else {
    faces = [];
  }

  if (faces.length > 0) {
    statusMessage = "Face detected.";
  } else if (!cameraErrorMessage) {
    statusMessage = "Looking for a face...";
  }
}

function getFacePoints(face) {
  if (!face) return [];
  if (Array.isArray(face.keypoints)) return face.keypoints;
  if (Array.isArray(face.landmarks)) {
    return face.landmarks.map((p) => ({ x: p[0], y: p[1], z: p[2] || 0 }));
  }
  if (Array.isArray(face.scaledMesh)) {
    return face.scaledMesh.map((p) => ({ x: p[0], y: p[1], z: p[2] || 0 }));
  }
  return [];
}

function getPoint(facePoints, idx) {
  if (idx < 0 || idx >= facePoints.length) return null;
  return facePoints[idx];
}

function getFaceBounds(facePoints) {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;

  for (const p of facePoints) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }

  const faceW = max(1, maxX - minX);
  const faceH = max(1, maxY - minY);
  const padX = faceW * 0.18;
  const padY = faceH * 0.22;

  return {
    minX: minX - padX,
    maxX: maxX + padX,
    minY: minY - padY,
    maxY: maxY + padY,
    width: faceW + padX * 2,
    height: faceH + padY * 2
  };
}

function updatePostFxFromFace(facePoints, faceBounds) {
  const leftEye = getPoint(facePoints, 33);
  const rightEye = getPoint(facePoints, 263);
  if (!leftEye || !rightEye) return;

  const eyeDistance = dist(leftEye.x, leftEye.y, rightEye.x, rightEye.y);
  const faceHeight = faceBounds.height;

  // נרמול יחסית לגודל הפריים
  const eyeNorm = constrain(eyeDistance / videoW, 0.05, 0.45);
  const heightNorm = constrain(faceHeight / videoH, 0.25, 1.25);

  // קרבה לפנים: מרחק עיניים וגובה פנים גבוהים -> המשתמש קרוב יותר למצלמה
  const proximity = constrain(
    map(eyeNorm, 0.08, 0.34, 0, 1, true) * 0.6 +
      map(heightNorm, 0.35, 1.05, 0, 1, true) * 0.4,
    0,
    1
  );

  // כשקרוב: פחות blur, יותר levels (סף אגרסיבי יותר)
  const targetBlur = lerp(7.5, 1.2, proximity);
  const targetLevels = lerp(130, 285, proximity);
  letterBlurPx = constrain(lerp(letterBlurPx, targetBlur, 0.12), blurMin, blurMax);
  letterContrastPct = constrain(lerp(letterContrastPct, targetLevels, 0.12), levelsMin, levelsMax);
  letterLevelsThreshold = map(letterContrastPct, levelsMin, levelsMax, 0.72, 0.28, true);

  // שיקוף הערכים בסליידרים (כדי לראות שינוי חי)
  if (blurSliderEl) blurSliderEl.value = letterBlurPx.toFixed(2);
  if (contrastSliderEl) contrastSliderEl.value = String(round(letterContrastPct));
  if (blurValueEl) blurValueEl.textContent = letterBlurPx.toFixed(1);
  if (contrastValueEl) contrastValueEl.textContent = String(round(letterContrastPct));
}

function updateMorphFromFace(facePoints) {
  // מדד פתיחת פה (מרחק בין השפה העליונה והתחתונה)
  const upperLip = getPoint(facePoints, 13);
  const lowerLip = getPoint(facePoints, 14);
  const leftEye = getPoint(facePoints, 33);
  const rightEye = getPoint(facePoints, 263);
  const nose = getPoint(facePoints, 1);

  if (!upperLip || !lowerLip || !leftEye || !rightEye || !nose) return;

  const mouthOpenDist = dist(upperLip.x, upperLip.y, lowerLip.x, lowerLip.y);
  const faceWidth = max(1, dist(leftEye.x, leftEye.y, rightEye.x, rightEye.y));
  const mouthOpenRatio = constrain(mouthOpenDist / faceWidth, 0, 0.6);

  // מדד תנועה: כמה האף זז בין פריימים
  let movementRatio = 0;
  if (prevAnchor) {
    const movementPx = dist(nose.x, nose.y, prevAnchor.x, prevAnchor.y);
    movementRatio = constrain(movementPx / faceWidth, 0, 0.35);
  }
  prevAnchor = { x: nose.x, y: nose.y };

  // שילוב: פתיחת פה משפיעה חזק, תזוזת ראש מוסיפה עוד מתיחה
  const mouthInfluence = map(mouthOpenRatio, 0.02, 0.28, 0, 1, true);
  const movementInfluence = map(movementRatio, 0.005, 0.08, 0, 1, true);
  const combined = constrain(0.7 * mouthInfluence + 0.3 * movementInfluence, 0, 1);

  const targetMorph = lerp(minMorph, maxMorph, combined);
  morphFactor = lerp(morphFactor, targetMorph, 0.2); // החלקה למניעת קפיצות
}

function draw() {
  if (isPaused && pausedSnapshot) {
    background(12);
    image(pausedSnapshot, 0, 0);
    return;
  }

  background(12);

  // ציור הוידאו כרקע
  if (video && video.loadedmetadata) {
    image(video, 0, 0);
  }

  if (faces.length > 0) {
    let face = faces[0];
    let facePoints = getFacePoints(face);

    if (facePoints.length === 0) {
      statusMessage = "Face data format not recognized.";
    }

    updateMorphFromFace(facePoints);
    const faceBounds = getFaceBounds(facePoints);
    updatePostFxFromFace(facePoints, faceBounds);

    // ציור שכבת אות על רקע לבן כדי ש-contrast יעבוד, ואז קומפוזיט MULTIPLY על הוידאו
    letterLayer.background(255);
    const ctx = letterLayer.drawingContext;
    const warpedContours = [];
    ctx.save();
    ctx.beginPath();

    for (let contour of contourRanges) {
      let contourStarted = false;
      const warpedContour = [];
      for (let i = contour.start; i <= contour.end; i++) {
        const p = letterPoints[i];
        const faceIdx = pointsMapping[i];
        const targetPoint = facePoints[faceIdx];
        if (!targetPoint) continue;

        // בסיס האות נמתח לגבולות הפנים בכל פריים כדי שתמיד תכסה את הפנים
        const baseX = map(p.nx, 0, 1, faceBounds.minX, faceBounds.maxX);
        const baseY = map(p.ny, 0, 1, faceBounds.minY, faceBounds.maxY);
        let finalX = lerp(baseX, targetPoint.x, morphFactor);
        let finalY = lerp(baseY, targetPoint.y, morphFactor);

        // רעש עדין לתנועה אורגנית קלה
        finalX += noise(finalX*0.1)*50 - 25;
        finalY += noise(finalY*0.1)*50- 25;
        warpedContour.push({ x: finalX, y: finalY });

        if (!contourStarted) {
          ctx.moveTo(finalX, finalY);
          contourStarted = true;
        } else {
          ctx.lineTo(finalX, finalY);
        }
      }
      if (contourStarted) {
        ctx.closePath();
      }
      if (warpedContour.length > 2) {
        warpedContours.push(warpedContour);
      }
    }

    // שכבת מסכה שחורה/לבנה בסיסית
    ctx.fillStyle = "#000";
    ctx.fill("evenodd");
    ctx.restore();

    // Post effect בסגנון Levels: blur ואז threshold
    if (letterBlurPx > 0.01) {
      letterLayer.filter(BLUR, letterBlurPx);
    }
    letterLayer.filter(THRESHOLD, letterLevelsThreshold);
    blendMode(MULTIPLY);
    image(letterLayer, 0, 0);
    blendMode(BLEND);

    // קונטור כפול: שחור חיצוני + לבן פנימי
    noFill();
    strokeJoin(ROUND);
    strokeCap(ROUND);

    stroke(0);
    strokeWeight(10);
    for (const contour of warpedContours) {
      beginShape();
      for (const pt of contour) {
        vertex(pt.x, pt.y);
      }
      endShape(CLOSE);
    }

    stroke(255);
    strokeWeight(4);
    for (const contour of warpedContours) {
      beginShape();
      for (const pt of contour) {
        vertex(pt.x, pt.y);
      }
      endShape(CLOSE);
    }

    // תצוגת שכבת האות בצד (debug preview)
    image(letterLayer, videoW, 0, previewW, videoH);
    noFill();
    stroke(255, 80);
    rect(videoW + 0.5, 0.5, previewW - 1, videoH - 1);
    noStroke();
    fill(255);
    textSize(12);
    textAlign(LEFT, TOP);
    text("Letter layer preview", videoW + 10, 10);

    // ציור קווי מתאר של הפנים בצורה עדינה להמחשה
    stroke(255, 50);
    strokeWeight(1);
    for (let i = 0; i < facePoints.length; i += 10) {
      let kp = facePoints[i];
      point(kp.x, kp.y);
    }

    fill(255);
    noStroke();
    textSize(14);
    textAlign(LEFT, TOP);
    text(`stretch: ${nf(morphFactor * 100, 2, 0)}%`, 12, 12);

  } else if (cameraErrorMessage) {
    fill(255, 120, 120);
    noStroke();
    textSize(18);
    textAlign(CENTER, CENTER);
    text(cameraErrorMessage, videoW / 2, videoH / 2);
  } else {
    // הודעה בזמן חיפוש פנים
    fill(255);
    noStroke();
    textSize(24);
    textAlign(CENTER, CENTER);
    text(statusMessage || "ממפה אות למבנה פנים...", videoW / 2, videoH / 2);

    image(letterLayer, videoW, 0, previewW, videoH);
    noFill();
    stroke(255, 80);
    rect(videoW + 0.5, 0.5, previewW - 1, videoH - 1);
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

  let nextLetter = random(letters);
  if (letters.length > 1) {
    while (nextLetter === selectedLetter) {
      nextLetter = random(letters);
    }
  }

  buildLetterData(nextLetter);
}