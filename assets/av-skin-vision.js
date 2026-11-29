/**
 * Auroveil skin analysis, in-browser image observations.
 *
 * Loaded on demand after the visitor chooses a camera or upload scan. All
 * processing happens on this device: frames are drawn to an off-screen canvas,
 * summarized into a few relative measurements and then discarded.
 *
 * The measurements describe the photo, not the person. They are relative to the
 * same face (no skin tone, age, gender or identity inference) and are used with
 * very low weight in the skin type estimate.
 */

const MAX_ANALYSIS_WIDTH = 640;

export const ISSUE_MESSAGES = {
  no_face: 'We could not find a face. Face the camera in an evenly lit spot and try again.',
  multiple_faces: 'More than one face was found. Please make sure only you are in the frame.',
  too_small: 'Your face looks too small in the frame. Move closer to the camera.',
  not_frontal: 'Please face the camera straight on, without turning your head.',
  tilted: 'Please keep your head level.',
  too_dark: 'The photo is too dark. Face a window or turn on a light.',
  too_bright: 'The photo is too bright. Move away from strong light.',
  blurry: 'The photo looks blurry. Hold still and make sure the camera is focused.',
};

/**
 * Loads MediaPipe Face Landmarker. Fails with an Error when the CDN files
 * cannot be fetched so the caller can fall back to the questionnaire.
 */
export async function loadLandmarker({ bundleUrl, wasmUrl, modelUrl, mode }) {
  const { FaceLandmarker, FilesetResolver } = await import(/* @vite-ignore */ bundleUrl);
  const fileset = await FilesetResolver.forVisionTasks(wasmUrl);
  const options = (delegate) => ({
    baseOptions: { modelAssetPath: modelUrl, delegate },
    runningMode: mode === 'video' ? 'VIDEO' : 'IMAGE',
    numFaces: 2,
  });
  try {
    return await FaceLandmarker.createFromOptions(fileset, options('GPU'));
  } catch (error) {
    return FaceLandmarker.createFromOptions(fileset, options('CPU'));
  }
}

/** Geometry-only checks used for live guidance while the camera is on. */
export function assessGeometry(result) {
  const faces = result?.faceLandmarks || [];
  if (faces.length === 0) return ['no_face'];
  if (faces.length > 1) return ['multiple_faces'];

  const lm = faces[0];
  const issues = [];
  const faceWidth = Math.abs(lm[454].x - lm[234].x);
  if (faceWidth < 0.28) issues.push('too_small');

  const yaw = Math.abs(lm[4].x - (lm[234].x + lm[454].x) / 2) / Math.max(faceWidth, 0.001);
  if (yaw > 0.12) issues.push('not_frontal');

  const roll = Math.abs((Math.atan2(lm[263].y - lm[33].y, lm[263].x - lm[33].x) * 180) / Math.PI);
  if (roll > 15) issues.push('tilted');
  return issues;
}

/** Draws the current video frame (or an image) to a down-scaled canvas. */
export function toAnalysisCanvas(source, sourceWidth, sourceHeight) {
  const scale = Math.min(1, MAX_ANALYSIS_WIDTH / sourceWidth);
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(sourceWidth * scale);
  canvas.height = Math.round(sourceHeight * scale);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(source, 0, 0, canvas.width, canvas.height);
  return canvas;
}

export function discardCanvas(canvas) {
  if (!canvas) return;
  const context = canvas.getContext('2d');
  context?.clearRect(0, 0, canvas.width, canvas.height);
  canvas.width = 0;
  canvas.height = 0;
}

function luminance(data, index) {
  return 0.299 * data[index] + 0.587 * data[index + 1] + 0.114 * data[index + 2];
}

function clampRect(rect, width, height) {
  const x0 = Math.max(0, Math.floor(rect.x0));
  const y0 = Math.max(0, Math.floor(rect.y0));
  const x1 = Math.min(width - 1, Math.ceil(rect.x1));
  const y1 = Math.min(height - 1, Math.ceil(rect.y1));
  return x1 - x0 > 4 && y1 - y0 > 4 ? { x0, y0, x1, y1 } : null;
}

function regionStats(image, rect, referenceLuma) {
  const { data, width } = image;
  let count = 0;
  let lumaSum = 0;
  let shine = 0;
  let gradient = 0;
  let red = 0;
  let total = 0;

  for (let y = rect.y0; y < rect.y1; y += 1) {
    for (let x = rect.x0; x < rect.x1; x += 1) {
      const index = (y * width + x) * 4;
      const luma = luminance(data, index);
      const max = Math.max(data[index], data[index + 1], data[index + 2]);
      const min = Math.min(data[index], data[index + 1], data[index + 2]);
      lumaSum += luma;
      count += 1;
      if (luma > 150 && luma > referenceLuma * 1.28 && (max - min) / Math.max(max, 1) < 0.4) shine += 1;
      gradient += Math.abs(luma - luminance(data, index + 4)) + Math.abs(luma - luminance(data, index + width * 4));
      red += data[index];
      total += data[index] + data[index + 1] + data[index + 2];
    }
  }

  const meanLuma = lumaSum / count;
  return {
    meanLuma,
    shine: shine / count,
    texture: gradient / count / Math.max(meanLuma, 1),
    chroma: red / Math.max(total, 1),
  };
}

function laplacianVariance(image, rect) {
  const { data, width } = image;
  let sum = 0;
  let sumSquares = 0;
  let count = 0;
  for (let y = rect.y0 + 1; y < rect.y1 - 1; y += 2) {
    for (let x = rect.x0 + 1; x < rect.x1 - 1; x += 2) {
      const index = (y * width + x) * 4;
      const value =
        4 * luminance(data, index) -
        luminance(data, index - 4) -
        luminance(data, index + 4) -
        luminance(data, index - width * 4) -
        luminance(data, index + width * 4);
      sum += value;
      sumSquares += value * value;
      count += 1;
    }
  }
  const mean = sum / count;
  return sumSquares / count - mean * mean;
}

/**
 * Splits a region into small blocks and measures how uneven it is: spread of
 * brightness, share of clearly darker blocks and share of redder blocks.
 */
function blockProfile(image, rect, size = 6) {
  const { data, width } = image;
  const lumas = [];
  const reds = [];
  for (let y = rect.y0; y + size <= rect.y1; y += size) {
    for (let x = rect.x0; x + size <= rect.x1; x += size) {
      let luma = 0;
      let red = 0;
      let total = 0;
      for (let dy = 0; dy < size; dy += 1) {
        for (let dx = 0; dx < size; dx += 1) {
          const index = ((y + dy) * width + x + dx) * 4;
          luma += luminance(data, index);
          red += data[index];
          total += data[index] + data[index + 1] + data[index + 2];
        }
      }
      lumas.push(luma / (size * size));
      reds.push(red / Math.max(total, 1));
    }
  }
  if (lumas.length < 6) return null;
  const meanLuma = average(lumas);
  const meanRed = average(reds);
  const spread = Math.sqrt(average(lumas.map((value) => (value - meanLuma) ** 2)));
  return {
    unevenness: spread / Math.max(meanLuma, 1),
    darkShare: lumas.filter((value) => value < meanLuma * 0.82).length / lumas.length,
    redShare: reds.filter((value) => value > meanRed + 0.025).length / reds.length,
  };
}

function average(values) {
  return values.reduce((total, value) => total + value, 0) / values.length;
}

function band(value, low, high, labels) {
  if (value < low) return labels[0];
  if (value < high) return labels[1];
  return labels[2];
}

/**
 * Checks photo quality and summarizes a few relative observations.
 * Returns { issues, usable, ...observations }.
 */
export function analyzeCanvas(canvas, landmarkerResult) {
  const issues = assessGeometry(landmarkerResult);
  if (issues.includes('no_face') || issues.includes('multiple_faces')) return { issues, usable: false };

  const lm = landmarkerResult.faceLandmarks[0];
  const { width, height } = canvas;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  const image = context.getImageData(0, 0, width, height);

  const faceW = Math.abs(lm[454].x - lm[234].x) * width;
  const faceH = Math.abs(lm[152].y - lm[10].y) * height;
  const faceRect = clampRect(
    { x0: lm[234].x * width, y0: lm[10].y * height, x1: lm[454].x * width, y1: lm[152].y * height },
    width,
    height
  );
  if (!faceRect) return { issues: [...issues, 'too_small'], usable: false };

  const face = regionStats(image, faceRect, 0);
  if (face.meanLuma < 60) issues.push('too_dark');
  if (face.meanLuma > 215) issues.push('too_bright');
  if (laplacianVariance(image, faceRect) < 25) issues.push('blurry');
  if (issues.length > 0) return { issues, usable: false };

  const box = (cx, cy, halfW, halfH) =>
    clampRect({ x0: cx - halfW, y0: cy - halfH, x1: cx + halfW, y1: cy + halfH }, width, height);

  const regions = {
    forehead: box(
      ((lm[107].x + lm[336].x) / 2) * width,
      (lm[10].y * height + Math.min(lm[107].y, lm[336].y) * height) / 2,
      0.18 * faceW,
      Math.max((Math.min(lm[107].y, lm[336].y) * height - lm[10].y * height) / 2 - 0.02 * faceH, 4)
    ),
    nose: box(lm[4].x * width, ((lm[168].y + lm[4].y) / 2) * height, 0.06 * faceW, ((lm[4].y - lm[168].y) / 2) * height),
    leftCheek: box(lm[50].x * width, lm[50].y * height, 0.09 * faceW, 0.07 * faceH),
    rightCheek: box(lm[280].x * width, lm[280].y * height, 0.09 * faceW, 0.07 * faceH),
  };

  const stats = Object.fromEntries(
    Object.entries(regions)
      .filter(([, rect]) => rect)
      .map(([name, rect]) => [name, regionStats(image, rect, face.meanLuma)])
  );
  const tZone = [stats.forehead, stats.nose].filter(Boolean);
  const cheeks = [stats.leftCheek, stats.rightCheek].filter(Boolean);
  if (tZone.length === 0 || cheeks.length === 0) return { issues: ['not_frontal'], usable: false };

  const redShift = average(cheeks.map((item) => item.chroma)) - face.chroma;

  const profiles = [regions.leftCheek, regions.rightCheek, regions.forehead]
    .filter(Boolean)
    .map((rect) => blockProfile(image, rect))
    .filter(Boolean);

  const observations = {
    issues: [],
    usable: true,
    tZoneShine: band(average(tZone.map((item) => item.shine)), 0.02, 0.08, ['lower', 'typical', 'higher']),
    cheekShine: band(average(cheeks.map((item) => item.shine)), 0.02, 0.08, ['lower', 'typical', 'higher']),
    texture: band(average(cheeks.map((item) => item.texture)), 0.035, 0.07, ['smoother', 'typical', 'rougher']),
    redness: redShift > 0.015 ? 'higher' : 'typical',
    unevenness: profiles.length ? average(profiles.map((item) => item.unevenness)) : 0,
    darkShare: profiles.length ? average(profiles.map((item) => item.darkShare)) : 0,
    redShare: profiles.length ? average(profiles.map((item) => item.redShare)) : 0,
  };
  observations.concerns = detectConcerns(observations);
  return observations;
}

/** Maps observations to concern ids used by the recommendation engine. */
function detectConcerns(observations) {
  const found = [];
  if (observations.redShare > 0.1) found.push('acne');
  if (observations.redness === 'higher') found.push('redness');
  if (observations.darkShare > 0.12) found.push('dark_spots');
  if (observations.unevenness > 0.1) found.push('uneven_tone');
  if (observations.tZoneShine === 'higher' || observations.cheekShine === 'higher') found.push('oiliness');
  if (observations.cheekShine === 'lower' && observations.texture === 'rougher') found.push('dryness');
  if (observations.texture === 'rougher') found.push('pores');
  return found.slice(0, 4);
}

/**
 * Combines several frames into one result: bands use the most common value
 * and a concern is kept when it showed up in at least half of the frames.
 */
export function mergeObservations(list) {
  if (!list.length) return null;
  const common = (key) => {
    const counts = {};
    list.forEach((item) => (counts[item[key]] = (counts[item[key]] || 0) + 1));
    return Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  };
  const counts = {};
  list.forEach((item) => item.concerns.forEach((id) => (counts[id] = (counts[id] || 0) + 1)));
  const concerns = Object.entries(counts)
    .filter(([, count]) => count >= list.length / 2)
    .sort((a, b) => b[1] - a[1])
    .map(([id]) => id)
    .slice(0, 4);
  return {
    issues: [],
    usable: true,
    tZoneShine: common('tZoneShine'),
    cheekShine: common('cheekShine'),
    texture: common('texture'),
    redness: common('redness'),
    unevenness: average(list.map((item) => item.unevenness)),
    darkShare: average(list.map((item) => item.darkShare)),
    redShare: average(list.map((item) => item.redShare)),
    concerns,
  };
}

const CONCERN_NAMES = {
  acne: 'possible breakouts',
  redness: 'redness',
  dark_spots: 'darker spots or marks',
  uneven_tone: 'uneven tone',
  oiliness: 'excess shine',
  dryness: 'dry, rough areas',
  pores: 'visible texture or pores',
};

/** Human readable lines for the report. */
export function describeObservations(observations) {
  if (!observations || !observations.usable) return [];
  const shine = {
    lower: 'little visible shine',
    typical: 'a typical amount of shine',
    higher: 'noticeable shine',
  };
  const lines = [
    `Forehead and nose: ${shine[observations.tZoneShine]}.`,
    `Cheeks: ${shine[observations.cheekShine]}.`,
    `Surface texture on the cheeks: ${observations.texture}.`,
    observations.redness === 'higher'
      ? 'Cheeks looked slightly redder than the rest of the face.'
      : 'No unusual redness stood out.',
  ];
  if (observations.concerns?.length) {
    lines.push('Visible signs the scan picked up: ' + observations.concerns.map((id) => CONCERN_NAMES[id]).join(', ') + '.');
  }
  return lines;
}
