import { createNativeRecognizer, createV2Recognizer } from "./native-inference.js";

let model;
let schemaVersion = null;

const sha256 = async (bytes) => Array.from(
  new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
  (value) => value.toString(16).padStart(2, "0"),
).join("");

async function verifiedAsset(baseUrl, path, record, progress) {
  const response = await fetch(new URL(path, baseUrl));
  if (!response.ok) throw new Error(`Could not load ${path} (${response.status}).`);
  const reader = response.body.getReader();
  const chunks = [];
  let received = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    received += value.length;
    progress(received);
  }
  const bytes = new Uint8Array(received);
  let offset = 0;
  for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.length; }
  if (bytes.length !== record.bytes || await sha256(bytes) !== record.sha256) {
    throw new Error(`The local ${path} file does not match the selected model.`);
  }
  return bytes;
}

async function hasUsableWebGPU() {
  try {
    if (typeof navigator === "undefined" || !navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

self.onmessage = async ({ data }) => {
  const { id, action } = data;
  try {
    if (action === "initialize") {
      const started = performance.now();
      const { manifest, variant, baseUrl, runtimeUrl } = data;
      const isV2 = manifest.schema_version === "v2-gray-naflex-browser-v1";
      const isV1 = manifest.schema_version === "native-gray-browser-v1";
      if (!isV2 && !isV1) {
        throw new Error("Unsupported native Typst model schema version.");
      }
      if (!manifest.variants || !manifest.variants[variant]) {
        throw new Error(`Unsupported model variant: ${variant}`);
      }
      const selected = manifest.variants[variant];
      const posRecord = isV2 ? manifest.encoder_pos_grid : null;
      const total = selected.bytes + manifest.token_bytes.bytes + (posRecord ? posRecord.bytes : 0);
      let completed = 0;
      const download = async (path, record) => {
        const bytes = await verifiedAsset(baseUrl, path, record, (received) => {
          self.postMessage({ id, progress: { phase: "download", received: completed + received, total } });
        });
        completed += bytes.length;
        return bytes;
      };

      const pieces = JSON.parse(new TextDecoder().decode(
        await download("token-bytes.json", manifest.token_bytes),
      ));
      const posBytes = posRecord ? await download("encoder_pos_grid.f32", posRecord) : null;
      const encoderBytes = await download(`${variant}/encoder.onnx`, selected.files["encoder.onnx"]);
      const decoderBytes = await download(`${variant}/decoder.onnx`, selected.files["decoder.onnx"]);

      self.postMessage({ id, progress: { phase: "initialize" } });
      const ort = await import(/* @vite-ignore */ new URL("ort.webgpu.min.mjs", runtimeUrl).href);
      const threads = self.crossOriginIsolated ? Math.min(4, navigator.hardwareConcurrency || 1) : 1;
      ort.env.wasm.wasmPaths = runtimeUrl;
      ort.env.wasm.numThreads = threads;

      if (isV2) {
        const posFloat32 = new Float32Array(posBytes.buffer, posBytes.byteOffset, posBytes.byteLength / 4);
        const webgpuOk = await hasUsableWebGPU();
        const preferWebGPU = Boolean(selected.prefer_webgpu) && webgpuOk;
        const preferredProviders = preferWebGPU ? ["webgpu", "wasm"] : ["wasm"];
        model = await createV2Recognizer(
          ort,
          encoderBytes,
          decoderBytes,
          posFloat32,
          pieces,
          manifest.architecture,
          { preferredProviders },
        );
        schemaVersion = manifest.schema_version;
      } else {
        if (manifest.input?.channels !== 1 || manifest.vocabulary_size !== 1199) {
          throw new Error("Unsupported V1.1 Typst model configuration.");
        }
        model = await createNativeRecognizer(ort, encoderBytes, decoderBytes, pieces, { channels: manifest.input.channels });
        schemaVersion = manifest.schema_version;
      }

      self.postMessage({
        id,
        result: {
          threads,
          provider: model.provider || "wasm",
          schemaVersion,
          initializationMilliseconds: performance.now() - started,
        },
      });
    } else if (action === "recognize") {
      if (!model) throw new Error("The model is not ready yet.");
      const onProgress = (tokenCount) => {
        self.postMessage({ id, progress: { phase: "decoder", tokenCount } });
      };
      const result = schemaVersion === "v2-gray-naflex-browser-v1"
        ? await model.recognize({ patches: data.patches, gridH: data.gridH, gridW: data.gridW }, onProgress)
        : await model.recognize(data.pixels, onProgress);
      self.postMessage({ id, result });
    } else {
      throw new Error("Unknown recognition action.");
    }
  } catch (error) {
    self.postMessage({ id, error: error instanceof Error ? error.message : String(error) });
  }
};
