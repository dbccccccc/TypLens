import { resizeBicubic } from "./preprocess.js";

export const NATIVE_PREPROCESS_VERSION = "native-content-box-gray-v2";
export const DEFAULT_NATIVE_PREPROCESS = Object.freeze({ mode: "crop", marginRatio: 0.02, grayscale: true });

export const V2_PREPROCESS_VERSION = "v2-gray-naflex-1024";
export const DEFAULT_V2_PREPROCESS = Object.freeze({
  mode: "crop",
  marginRatio: 0.02,
  maxPatches: 1024,
  patchSize: 16,
  minHeight: 48,
  maxGridDim: 128,
  normalizePolarity: true,
});

const composite = (rgba, offset, channel) => {
  const alpha = rgba[offset + 3];
  return Math.floor((rgba[offset + channel] * alpha + 255 * (255 - alpha) + 127) / 255);
};

function luminance(rgba, offset) {
  return Math.floor((77 * composite(rgba, offset, 0) + 150 * composite(rgba, offset, 1) +
    29 * composite(rgba, offset, 2) + 128) / 256);
}

// Use the mask only to locate ink. Never binarize or remove small components
// from the pixels sent to the recognizer: dots, accents and primes are content.
export function nativeContentBox(rgba, width, height, { normalizePolarity = true } = {}) {
  const histogram = new Uint32Array(256);
  let edgeCount = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      if (x === 0 || y === 0 || x === width - 1 || y === height - 1) {
        histogram[luminance(rgba, 4 * (y * width + x))] += 1;
        edgeCount += 1;
      }
    }
  }
  let background = 255;
  let cumulative = 0;
  for (let value = 0; value < 256; value += 1) {
    cumulative += histogram[value];
    if (cumulative >= Math.ceil(edgeCount / 2)) { background = value; break; }
  }
  const inverted = normalizePolarity && background < 128;
  if (inverted) background = 255 - background;
  let left = width, top = height, right = -1, bottom = -1, inkPixels = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const gray = luminance(rgba, 4 * (y * width + x));
      if ((inverted ? 255 - gray : gray) <= background - 12) {
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
        inkPixels += 1;
      }
    }
  }
  return { bounds: inkPixels ? { left, top, right, bottom } : null, background, inverted, inkPixels };
}

/**
 * Aspect-preserving NaFlex patch grid planner matching Python `choose_naflex_grid`.
 * Returns `{ gridH, gridW, resizedH, resizedW }`.
 */
export function chooseNaflexGrid(
  width,
  height,
  { maxPatches = 1024, patchSize = 16, minHeight = 48, maxGridDim = 128 } = {},
) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new Error(`Invalid content size: ${width}x${height}`);
  }
  let desiredScale = 1.0;
  if (height < minHeight) {
    desiredScale = Math.min(3.0, minHeight / height);
  }
  const targetW = Math.max(1, Math.floor(width * desiredScale + 0.5));
  const targetH = Math.max(1, Math.floor(height * desiredScale + 0.5));
  const natGw = Math.ceil(targetW / patchSize);
  const natGh = Math.ceil(targetH / patchSize);
  if (natGh <= maxGridDim && natGw <= maxGridDim && natGh * natGw <= maxPatches) {
    return { gridH: natGh, gridW: natGw, resizedH: targetH, resizedW: targetW };
  }

  let best = null;
  const maxGh = Math.min(maxGridDim, maxPatches);
  for (let gh = 1; gh <= maxGh; gh += 1) {
    const gw = Math.min(maxGridDim, Math.floor(maxPatches / gh));
    if (gw < 1) continue;
    const ch = gh * patchSize;
    const cw = gw * patchSize;
    const scale = Math.min(cw / width, ch / height);
    const rw = Math.min(cw, Math.max(1, Math.floor(width * scale + 0.5)));
    const rh = Math.min(ch, Math.max(1, Math.floor(height * scale + 0.5)));
    const usedGh = Math.ceil(rh / patchSize);
    const usedGw = Math.ceil(rw / patchSize);
    const usedPatches = usedGh * usedGw;
    const aspectErr = Math.abs((usedGh / usedGw) - (height / width));
    if (
      !best ||
      scale > best.scale ||
      (scale === best.scale && usedPatches < best.usedPatches) ||
      (scale === best.scale && usedPatches === best.usedPatches && aspectErr < best.aspectErr)
    ) {
      best = { scale, usedPatches, aspectErr, gridH: usedGh, gridW: usedGw, resizedH: rh, resizedW: rw };
    }
  }
  return { gridH: best.gridH, gridW: best.gridW, resizedH: best.resizedH, resizedW: best.resizedW };
}

export function patchifyGray(canvasF32, canvasWidth, canvasHeight, patchSize = 16) {
  if (canvasHeight % patchSize !== 0 || canvasWidth % patchSize !== 0) {
    throw new Error(`Canvas ${canvasHeight}x${canvasWidth} is not divisible by patchSize=${patchSize}`);
  }
  const gh = canvasHeight / patchSize;
  const gw = canvasWidth / patchSize;
  const patchArea = patchSize * patchSize;
  const patches = new Float32Array(gh * gw * patchArea);
  let dst = 0;
  for (let py = 0; py < gh; py += 1) {
    const yBase = py * patchSize;
    for (let px = 0; px < gw; px += 1) {
      const xBase = px * patchSize;
      for (let dy = 0; dy < patchSize; dy += 1) {
        const rowOff = (yBase + dy) * canvasWidth + xBase;
        for (let dx = 0; dx < patchSize; dx += 1) {
          patches[dst++] = canvasF32[rowOff + dx];
        }
      }
    }
  }
  return patches;
}

/**
 * Deterministic `v2-gray-naflex-1024` preprocessing matching Python `typlens_v2.preprocess.prepare_image`.
 */
export function preprocessV2Rgba(rgba, width, height, options = DEFAULT_V2_PREPROCESS) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > 50_000_000 || rgba.length !== 4 * width * height) {
    throw new Error("Invalid formula image dimensions.");
  }
  const {
    mode = DEFAULT_V2_PREPROCESS.mode,
    marginRatio = DEFAULT_V2_PREPROCESS.marginRatio,
    maxPatches = DEFAULT_V2_PREPROCESS.maxPatches,
    patchSize = DEFAULT_V2_PREPROCESS.patchSize,
    minHeight = DEFAULT_V2_PREPROCESS.minHeight,
    maxGridDim = DEFAULT_V2_PREPROCESS.maxGridDim,
    normalizePolarity = DEFAULT_V2_PREPROCESS.normalizePolarity,
  } = options;
  if (!["legacy", "crop"].includes(mode) || !Number.isFinite(marginRatio) || marginRatio < 0 || marginRatio > 0.5) {
    throw new Error("Invalid formula preprocessing settings.");
  }

  const content = nativeContentBox(rgba, width, height, { normalizePolarity });
  const bounds = mode === "crop" ? content.bounds : null;
  const margin = bounds ? Math.max(1, Math.floor((bounds.bottom - bounds.top + 1) * marginRatio + 0.5)) : 0;
  const left = bounds ? bounds.left - margin : 0;
  const top = bounds ? bounds.top - margin : 0;
  const sourceWidth = bounds ? bounds.right - bounds.left + 1 + 2 * margin : width;
  const sourceHeight = bounds ? bounds.bottom - bounds.top + 1 + 2 * margin : height;
  if (sourceWidth * sourceHeight > 50_000_000) {
    throw new Error("Normalized formula image is too large. Choose a smaller formula image.");
  }

  const source = new Uint8Array(sourceWidth * sourceHeight);
  source.fill(content.background);
  for (let y = 0; y < sourceHeight; y += 1) {
    const originalY = top + y;
    if (originalY < 0 || originalY >= height) continue;
    for (let x = 0; x < sourceWidth; x += 1) {
      const originalX = left + x;
      if (originalX < 0 || originalX >= width) continue;
      const gray = luminance(rgba, 4 * (originalY * width + originalX));
      source[y * sourceWidth + x] = content.inverted ? 255 - gray : gray;
    }
  }

  const { gridH, gridW, resizedH, resizedW } = chooseNaflexGrid(sourceWidth, sourceHeight, {
    maxPatches,
    patchSize,
    minHeight,
    maxGridDim,
  });
  const canvasHeight = gridH * patchSize;
  const canvasWidth = gridW * patchSize;
  const resized = (resizedW !== sourceWidth || resizedH !== sourceHeight)
    ? resizeBicubic(source, sourceWidth, sourceHeight, resizedW, resizedH)
    : source;

  const canvasU8 = new Uint8Array(canvasWidth * canvasHeight);
  canvasU8.fill(content.background);
  const y0 = Math.floor((canvasHeight - resizedH) / 2);
  const x0 = Math.floor((canvasWidth - resizedW) / 2);
  for (let y = 0; y < resizedH; y += 1) {
    canvasU8.set(
      resized.subarray(y * resizedW, (y + 1) * resizedW),
      (y0 + y) * canvasWidth + x0,
    );
  }

  const canvasF32 = new Float32Array(canvasU8.length);
  for (let i = 0; i < canvasU8.length; i += 1) {
    canvasF32[i] = (Math.fround(canvasU8[i] / 255) - 0.5) / 0.5;
  }
  const patches = patchifyGray(canvasF32, canvasWidth, canvasHeight, patchSize);
  const numPatches = gridH * gridW;

  return {
    patches,
    canvasU8,
    width,
    height,
    channels: 1,
    gridH,
    gridW,
    numPatches,
    canvasWidth,
    canvasHeight,
    preprocessing: {
      version: V2_PREPROCESS_VERSION,
      mode,
      marginRatio,
      margin,
      grayscale: true,
      channels: 1,
      bounds: bounds ?? null,
      background: content.background,
      inverted: content.inverted,
      sourceWidth,
      sourceHeight,
      resizedWidth: resizedW,
      resizedHeight: resizedH,
      canvasWidth,
      canvasHeight,
      gridH,
      gridW,
      numPatches,
      patchSize,
      scale: Math.min(resizedW / sourceWidth, resizedH / sourceHeight),
    },
  };
}

export function preprocessNativeRgba(rgba, width, height, options = DEFAULT_NATIVE_PREPROCESS) {
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1 ||
      width * height > 50_000_000 || rgba.length !== 4 * width * height) {
    throw new Error("Invalid formula image dimensions.");
  }
  const { mode = DEFAULT_NATIVE_PREPROCESS.mode, marginRatio = DEFAULT_NATIVE_PREPROCESS.marginRatio,
    grayscale = DEFAULT_NATIVE_PREPROCESS.grayscale } = options;
  if (!["legacy", "crop"].includes(mode) || !Number.isFinite(marginRatio) || marginRatio < 0 || marginRatio > 0.5) {
    throw new Error("Invalid formula preprocessing settings.");
  }
  if (typeof grayscale !== "boolean") throw new Error("Invalid formula grayscale setting.");
  const content = mode === "crop" ? nativeContentBox(rgba, width, height, options) : null;
  const bounds = content?.bounds;
  // Rebuild margins even when the original crop touches the ink. One pixel
  // minimum retains the faint antialias fringe just outside the detection mask.
  const margin = bounds ? Math.max(1, Math.round((bounds.bottom - bounds.top + 1) * marginRatio)) : 0;
  const left = bounds ? bounds.left - margin : 0;
  const top = bounds ? bounds.top - margin : 0;
  const sourceWidth = bounds ? bounds.right - bounds.left + 1 + 2 * margin : width;
  const sourceHeight = bounds ? bounds.bottom - bounds.top + 1 + 2 * margin : height;
  if (sourceWidth * sourceHeight > 50_000_000) {
    throw new Error("Normalized formula image is too large. Choose a smaller formula image.");
  }
  const channels = grayscale ? 1 : 3;
  const pixels = new Float32Array(channels * 384 * 384);
  for (let channel = 0; channel < (grayscale ? 1 : 3); channel += 1) {
    const source = new Uint8Array(sourceWidth * sourceHeight);
    source.fill(content?.background ?? 255);
    for (let y = 0; y < sourceHeight; y += 1) {
      const originalY = top + y;
      if (originalY < 0 || originalY >= height) continue;
      for (let x = 0; x < sourceWidth; x += 1) {
        const originalX = left + x;
        if (originalX < 0 || originalX >= width) continue;
        const offset = 4 * (originalY * width + originalX);
        const value = grayscale ? luminance(rgba, offset) : composite(rgba, offset, channel);
        source[y * sourceWidth + x] = content?.inverted ? 255 - value : value;
      }
    }
    const resized = resizeBicubic(source, sourceWidth, sourceHeight, 384, 384);
    for (let i = 0; i < resized.length; i += 1) {
      // HF rescales to float32 before subtracting the float32 mean.
      pixels[channel * 384 * 384 + i] = (Math.fround(resized[i] / 255) - 0.5) / 0.5;
    }
  }
  return { pixels, width, height, channels, preprocessing: { version: NATIVE_PREPROCESS_VERSION, mode,
    marginRatio, margin, grayscale, channels, bounds: bounds ?? null, inverted: content?.inverted ?? false,
    sourceWidth, sourceHeight } };
}

async function decodeImageToRgba(bytes, mimeType = "image/png") {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mimeType }), {
    colorSpaceConversion: "none",
    premultiplyAlpha: "none",
  });
  const { width, height } = bitmap;
  if (width < 1 || height < 1 || width * height > 50_000_000) {
    bitmap.close();
    throw new Error("Choose a formula image smaller than 50 megapixels.");
  }
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  bitmap.close();
  const rgba = context.getImageData(0, 0, width, height).data;
  return { rgba, width, height };
}

export async function prepareNativeImage(bytes, mimeType = "image/png", options = DEFAULT_NATIVE_PREPROCESS) {
  const started = performance.now();
  const { rgba, width, height } = await decodeImageToRgba(bytes, mimeType);
  return { ...preprocessNativeRgba(rgba, width, height, options), milliseconds: performance.now() - started };
}

export async function prepareV2Image(bytes, mimeType = "image/png", options = DEFAULT_V2_PREPROCESS) {
  const started = performance.now();
  const { rgba, width, height } = await decodeImageToRgba(bytes, mimeType);
  return { ...preprocessV2Rgba(rgba, width, height, options), milliseconds: performance.now() - started };
}
