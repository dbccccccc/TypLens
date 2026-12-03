import { decodeNativeMfrTokens } from "./native-text.js";
import { repairTypstFormula } from "./formula-syntax.js";

function dispose(tensor) {
  tensor?.dispose?.();
}

export function nativeEncoderInput(pixels, channels) {
  if (!(pixels instanceof Float32Array) || ![1, 3].includes(channels)) {
    throw new Error("Invalid formula input tensor.");
  }
  const size = 384 * 384;
  if (pixels.length === channels * size) return pixels;
  // Compatibility with the previously published RGB graphs only. Newly trained
  // grayscale encoders consume the original one-channel buffer without copying.
  if (channels === 3 && pixels.length === size) {
    const expanded = new Float32Array(3 * size);
    for (let c = 0; c < 3; c += 1) expanded.set(pixels, c * size);
    return expanded;
  }
  throw new Error("Formula image channels do not match the model.");
}

/**
 * Antialiased bilinear 1D weight table matching PyTorch `F.interpolate(..., mode="bilinear", align_corners=False, antialias=True)`.
 */
function buildAntialiasedBilinearTable(srcSize, dstSize) {
  const scale = srcSize / dstSize;
  const support = scale >= 1.0 ? scale : 1.0;
  const invScale = 1.0 / support;
  const rows = new Array(dstSize);
  for (let i = 0; i < dstSize; i += 1) {
    const center = scale * (i + 0.5);
    const xmin = Math.max(0, Math.floor(center - support + 0.5));
    const xmax = Math.min(srcSize, Math.floor(center + support + 0.5));
    const count = Math.max(1, xmax - xmin);
    const weights = new Float32Array(count);
    let total = 0;
    for (let k = 0; k < count; k += 1) {
      const idx = Math.min(srcSize - 1, xmin + k);
      const dist = Math.abs((idx + 0.5 - center) * invScale);
      const w = dist < 1.0 ? 1.0 - dist : 0.0;
      weights[k] = w;
      total += w;
    }
    if (total > 0) {
      const inv = 1.0 / total;
      for (let k = 0; k < count; k += 1) weights[k] *= inv;
    } else {
      weights[0] = 1.0;
    }
    rows[i] = { start: xmin, weights };
  }
  return rows;
}

/**
 * Exact 2D antialiased bilinear position embedding interpolation matching SigLIP 2 NaFlex.
 * @param {Float32Array} basePos Flat [posGrid * posGrid * encDim] float32 base grid
 * @param {number} posGrid Base spatial side length (16)
 * @param {number} encDim Encoder hidden size (768)
 * @param {number} gh Target patch grid height
 * @param {number} gw Target patch grid width
 * @returns {Float32Array} Flat [gh * gw * encDim] float32 interpolated embeddings
 */
export function interpolatePosGrid(basePos, posGrid, encDim, gh, gw) {
  if (!(basePos instanceof Float32Array) || basePos.length !== posGrid * posGrid * encDim) {
    throw new Error("Invalid base position embedding grid.");
  }
  if (gh === posGrid && gw === posGrid) {
    return basePos.slice();
  }
  const xTable = buildAntialiasedBilinearTable(posGrid, gw);
  const yTable = buildAntialiasedBilinearTable(posGrid, gh);

  // Pass 1: horizontal resize [posGrid, posGrid, encDim] -> [posGrid, gw, encDim]
  const horiz = new Float32Array(posGrid * gw * encDim);
  for (let sy = 0; sy < posGrid; sy += 1) {
    const srcRowBase = sy * posGrid * encDim;
    const dstRowBase = sy * gw * encDim;
    for (let dx = 0; dx < gw; dx += 1) {
      const { start, weights } = xTable[dx];
      const dstOff = dstRowBase + dx * encDim;
      for (let k = 0; k < weights.length; k += 1) {
        const w = weights[k];
        if (w === 0) continue;
        const srcOff = srcRowBase + (start + k) * encDim;
        for (let d = 0; d < encDim; d += 1) {
          horiz[dstOff + d] += basePos[srcOff + d] * w;
        }
      }
    }
  }

  // Pass 2: vertical resize [posGrid, gw, encDim] -> [gh, gw, encDim]
  const out = new Float32Array(gh * gw * encDim);
  const rowStride = gw * encDim;
  for (let dy = 0; dy < gh; dy += 1) {
    const { start, weights } = yTable[dy];
    const dstRow = dy * rowStride;
    for (let k = 0; k < weights.length; k += 1) {
      const w = weights[k];
      if (w === 0) continue;
      const srcRow = (start + k) * rowStride;
      for (let j = 0; j < rowStride; j += 1) {
        out[dstRow + j] += horiz[srcRow + j] * w;
      }
    }
  }
  return out;
}

async function createSessionWithFallback(ort, bytes, preferredProviders) {
  let lastError = null;
  for (const ep of preferredProviders) {
    try {
      const session = await ort.InferenceSession.create(bytes, { executionProviders: [ep] });
      return { session, provider: ep };
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError || new Error("Could not initialize ONNX Runtime execution provider.");
}

/**
 * Create a TypLens V2-Pro 2-graph KV-cache recognizer (NaFlex 1-ch encoder + RoPE/GQA decoder).
 * Supports WebGPU with automatic fallback to WASM.
 */
export async function createV2Recognizer(
  ort,
  encoderBytes,
  decoderBytes,
  posGridFloat32,
  pieces,
  config = {},
  { preferredProviders = ["wasm"] } = {},
) {
  const started = performance.now();
  const vocabSize = config.vocab_size ?? 4096;
  const encoderPosGrid = config.encoder_pos_grid ?? 16;
  const encoderHiddenSize = config.encoder_hidden_size ?? 768;
  const decoderLayers = config.decoder_layers ?? 8;
  const decoderKvHeads = config.decoder_kv_heads ?? 4;
  const decoderHiddenSize = config.decoder_hidden_size ?? 512;
  const decoderHeads = config.decoder_heads ?? 8;
  const headDim = decoderHiddenSize / decoderHeads;
  const bosId = config.bos_token_id ?? 1;
  const eosId = config.eos_token_id ?? 2;
  const patchArea = (config.patch_size ?? 16) ** 2;
  const maxOutputTokens = Math.min(config.max_output_tokens ?? 1024, (config.max_position_embeddings ?? 2048) - 1);

  if (pieces.length !== vocabSize) {
    throw new Error(`Model vocabulary mismatch (expected ${vocabSize}, got ${pieces.length}).`);
  }
  if (!(posGridFloat32 instanceof Float32Array) || posGridFloat32.length !== encoderPosGrid * encoderPosGrid * encoderHiddenSize) {
    throw new Error("Base position embedding grid size mismatch.");
  }

  let encProvider = "wasm";
  let encoder;
  let decoder;
  const encRes = await createSessionWithFallback(ort, encoderBytes, preferredProviders);
  encoder = encRes.session;
  encProvider = encRes.provider;
  try {
    // Keep decoder on the same provider when available, falling back to wasm if needed.
    const decProviders = encProvider === "webgpu" ? ["webgpu", "wasm"] : ["wasm"];
    const decRes = await createSessionWithFallback(ort, decoderBytes, decProviders);
    decoder = decRes.session;
    encProvider = decRes.provider === encProvider ? encProvider : `${encProvider}+${decRes.provider}`;
  } catch (error) {
    await encoder.release();
    throw error;
  }

  return {
    provider: encProvider,
    initializationMilliseconds: performance.now() - started,
    async release() {
      await encoder.release();
      await decoder.release();
    },
    async recognize({ patches, gridH, gridW }, progress = () => {}) {
      const numPatches = gridH * gridW;
      if (!(patches instanceof Float32Array) || patches.length !== numPatches * patchArea) {
        throw new Error("Invalid V2 NaFlex patch tensor.");
      }
      const before = performance.now();
      const posEmb = interpolatePosGrid(posGridFloat32, encoderPosGrid, encoderHiddenSize, gridH, gridW);
      const pixelTensor = new ort.Tensor("float32", patches, [1, numPatches, patchArea]);
      const posTensor = new ort.Tensor("float32", posEmb, [1, numPatches, encoderHiddenSize]);
      let encoded, keys, values;
      const ids = [bosId];
      let encoderMilliseconds = 0;
      try {
        const encoderStart = performance.now();
        encoded = await encoder.run({ pixel_values: pixelTensor, pos_embeddings: posTensor });
        encoderMilliseconds = performance.now() - encoderStart;

        keys = new ort.Tensor("float32", new Float32Array(0), [decoderLayers, 1, decoderKvHeads, 0, headDim]);
        values = new ort.Tensor("float32", new Float32Array(0), [decoderLayers, 1, decoderKvHeads, 0, headDim]);

        const decoderStart = performance.now();
        for (let step = 0; step < maxOutputTokens; step += 1) {
          const token = new ort.Tensor("int64", BigInt64Array.from([BigInt(ids.at(-1))]), [1, 1]);
          const posId = new ort.Tensor("int64", BigInt64Array.from([BigInt(step)]), [1, 1]);
          let output;
          try {
            output = await decoder.run({
              token_ids: token,
              position_ids: posId,
              self_keys: keys,
              self_values: values,
              cross_keys: encoded.cross_keys,
              cross_values: encoded.cross_values,
            });
          } finally {
            dispose(token);
            dispose(posId);
          }
          dispose(keys);
          dispose(values);
          keys = output.self_keys_out;
          values = output.self_values_out;

          let top = 0;
          try {
            const logits = output.logits.data;
            if (logits.length !== vocabSize) throw new Error("Model vocabulary mismatch");
            for (let i = 0; i < logits.length; i += 1) {
              if (!Number.isFinite(logits[i])) throw new Error("Nonfinite model output");
              if (logits[i] > logits[top]) top = i;
            }
          } finally {
            dispose(output.logits);
          }

          ids.push(top);
          if (top === eosId) break;
          if (step % 16 === 0) progress(ids.length - 1);
        }

        const decoded = decodeNativeMfrTokens(ids, pieces);
        let repaired = false;
        let repairs = [];
        let finalDecodedText = decoded.decoded_text;
        let finalTypst = decoded.typst;
        if (typeof finalDecodedText === "string" && finalDecodedText.trim()) {
          const fix = repairTypstFormula(finalDecodedText);
          if (fix.repaired) {
            repaired = true;
            repairs = fix.repairs;
            finalDecodedText = fix.text;
            if (finalTypst !== null) finalTypst = fix.text;
          }
        }

        return {
          ...decoded,
          decoded_text: finalDecodedText,
          typst: finalTypst,
          repaired,
          repairs,
          token_ids_with_bos: ids,
          provider: encProvider,
          encoderMilliseconds,
          decoderMilliseconds: performance.now() - decoderStart,
          inferenceMilliseconds: performance.now() - before,
          cacheBytes: (decoderLayers * decoderKvHeads * headDim * 2 * (numPatches + ids.length - 1)) * 4,
        };
      } finally {
        dispose(pixelTensor);
        dispose(posTensor);
        dispose(keys);
        dispose(values);
        if (encoded) {
          dispose(encoded.cross_keys);
          dispose(encoded.cross_values);
        }
      }
    },
  };
}

export async function createNativeRecognizer(ort, encoderBytes, decoderBytes, pieces, { channels = 3 } = {}) {
  const started = performance.now();
  if (pieces.length !== 1199) throw new Error("Model vocabulary mismatch");
  const encoder = await ort.InferenceSession.create(encoderBytes, { executionProviders: ["wasm"] });
  let decoder;
  try { decoder = await ort.InferenceSession.create(decoderBytes, { executionProviders: ["wasm"] }); }
  catch (error) { await encoder.release(); throw error; }
  return {
    provider: "wasm",
    initializationMilliseconds: performance.now() - started,
    async release() { await encoder.release(); await decoder.release(); },
    async recognize(pixels, progress = () => {}) {
      const input = nativeEncoderInput(pixels, channels);
      const before = performance.now();
      const image = new ort.Tensor("float32", input, [1, channels, 384, 384]);
      let encoded, keys, values;
      const ids = [1];
      let encoderMilliseconds;
      try {
        const encoderStart = performance.now();
        encoded = await encoder.run({ pixel_values: image });
        encoderMilliseconds = performance.now() - encoderStart;
        keys = new ort.Tensor("float32", new Float32Array(0), [6, 1, 8, 0, 32]);
        values = new ort.Tensor("float32", new Float32Array(0), [6, 1, 8, 0, 32]);
        const decoderStart = performance.now();
        for (let step = 0; step < 1023; step += 1) {
          const token = new ort.Tensor("int64", BigInt64Array.from([BigInt(ids.at(-1))]), [1, 1]);
          let output;
          try {
            output = await decoder.run({ token_ids: token, self_keys: keys, self_values: values,
              cross_keys: encoded.cross_keys, cross_values: encoded.cross_values });
          } finally {
            dispose(token);
          }
          dispose(keys); dispose(values);
          keys = output.self_keys_out; values = output.self_values_out;
          const logits = output.logits.data;
          let top = 0;
          try {
            if (logits.length !== 1199 || pieces.length !== 1199) throw new Error("Model vocabulary mismatch");
            for (let i = 0; i < logits.length; i += 1) {
              if (!Number.isFinite(logits[i])) throw new Error("Nonfinite model output");
              if (logits[i] > logits[top]) top = i;
            }
          } finally { dispose(output.logits); }
          ids.push(top);
          if (top === 2) break;
          if (step % 20 === 0) progress(ids.length - 1);
        }
        return { ...decodeNativeMfrTokens(ids, pieces), token_ids_with_bos: ids,
          provider: "wasm",
          encoderMilliseconds, decoderMilliseconds: performance.now() - decoderStart,
          inferenceMilliseconds: performance.now() - before,
          cacheBytes: (6 * 8 * 32 * 2 * (578 + ids.length - 1)) * 4 };
      } finally {
        dispose(image); dispose(keys); dispose(values);
        if (encoded) { dispose(encoded.cross_keys); dispose(encoded.cross_values); }
      }
    },
  };
}
