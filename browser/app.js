import { formatBytes, sha256Hex } from "./core.js";
import {
  DEFAULT_NATIVE_PREPROCESS,
  DEFAULT_V2_PREPROCESS,
  prepareNativeImage,
  prepareV2Image,
} from "./native-preprocess.js";
import { createNativeClient } from "./native-client.js";
import { checkVisualFormulaText } from "./visual-policy.js";

const MAX_FILE_BYTES = 20 * 1_000_000;
const ASSET_REVISION = "typlens-v2-pro-p2";
const MODEL_DIRECTORY = "model";
const SUPPORTED_IMAGE_TYPES = new Set([
  "image/png",
  "image/jpeg",
  "image/webp",
]);

const elements = {
  modelVariant: document.querySelector("#model-variant"),
  normalizeMargins: document.querySelector("#normalize-margins"),
  modelPrecision: document.querySelector("#model-precision"),
  executionDetail: document.querySelector("#execution-detail"),
  chooseImage: document.querySelector("#choose-image"),
  clearImage: document.querySelector("#clear-image"),
  copyOutput: document.querySelector("#copy-output"),
  confidence: document.querySelector("#confidence"),
  decodeDetail: document.querySelector("#decode-detail"),
  decodeProgress: document.querySelector("#decode-progress"),
  decodeTitle: document.querySelector("#decode-title"),
  decoderTime: document.querySelector("#decoder-time"),
  dropEmpty: document.querySelector("#drop-empty"),
  dropZone: document.querySelector("#drop-zone"),
  encoderTime: document.querySelector("#encoder-time"),
  fileInput: document.querySelector("#file-input"),
  imageFacts: document.querySelector("#image-facts"),
  imageFileMeta: document.querySelector("#image-file-meta"),
  imagePreview: document.querySelector("#image-preview"),
  inputDimensions: document.querySelector("#input-dimensions"),
  inputStatus: document.querySelector("#input-status"),
  loaderProgress: document.querySelector("#loader-progress"),
  modelChip: document.querySelector("#model-chip"),
  modelChipLabel: document.querySelector("#model-chip-label"),
  modelLoadDetail: document.querySelector("#model-load-detail"),
  modelLoader: document.querySelector("#model-loader"),
  modelLoadTitle: document.querySelector("#model-load-title"),
  modelSize: document.querySelector("#model-size"),
  outputEmpty: document.querySelector("#output-empty"),
  outputNote: document.querySelector("#output-note"),
  outputResult: document.querySelector("#output-result"),
  parameterCount: document.querySelector("#parameter-count"),
  polarityState: document.querySelector("#polarity-state"),
  provisionalBanner: document.querySelector("#provisional-banner"),
  qualityMetricDetail: document.querySelector("#quality-metric-detail"),
  qualityMetricLabel: document.querySelector("#quality-metric-label"),
  processedBlock: document.querySelector("#processed-block"),
  processedCanvas: document.querySelector("#processed-canvas"),
  referenceCheck: document.querySelector("#reference-check"),
  referenceMessage: document.querySelector("#reference-message"),
  retryModel: document.querySelector("#retry-model"),
  releaseIdentity: document.querySelector("#release-identity"),
  runButton: document.querySelector("#run-model"),
  runButtonLabel: document.querySelector("#run-button-label"),
  sourceDimensions: document.querySelector("#source-dimensions"),
  sourceImage: document.querySelector("#source-image"),
  testAccuracy: document.querySelector("#test-accuracy"),
  toast: document.querySelector("#toast"),
  tokenCount: document.querySelector("#token-count"),
  totalTime: document.querySelector("#total-time"),
  typstOutput: document.querySelector("#typst-output"),
  useExample: document.querySelector("#use-example"),
};

const outputEmptyTitle = elements.outputEmpty.querySelector("strong");
const outputEmptyDetail = elements.outputEmpty.querySelector("p");
const outputNoteDetail = elements.outputNote.querySelector("p");

const state = {
  imageVersion: 0,
  exampleCursor: 0,
  userSelectedVariant: false,
  client: null,
  loadingModel: false,
  model: null,
  modelError: null,
  modelPromise: null,
  lastError: null,
  lastOutcome: null,
  preparingImage: false,
  prepared: null,
  source: null,
  previewUrl: null,
  reference: null,
  running: false,
  toastTimer: null,
};

function assetUrl(relativePath) {
  const url = new URL(relativePath, globalThis.location.href);
  if (!relativePath.endsWith("/")) {
    url.searchParams.set("release", ASSET_REVISION);
  }
  return url.href;
}

function formatDuration(milliseconds) {
  if (milliseconds < 1000) {
    return `${milliseconds.toFixed(milliseconds < 100 ? 1 : 0)} ms`;
  }
  return `${(milliseconds / 1000).toFixed(2)} s`;
}

function compactMillions(value) {
  return `${(value / 1_000_000).toFixed(1)}M`;
}

function formatProvider(provider, threads) {
  if (!provider || provider === "wasm") {
    return `WASM · ${threads} ${threads === 1 ? "thread" : "threads"}`;
  }
  if (provider === "webgpu") return "WebGPU";
  return `${provider.toUpperCase()} · ${threads}T`;
}

function showToast(message, tone = "success") {
  window.clearTimeout(state.toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("is-error", tone === "error");
  elements.toast.classList.add("is-visible");
  state.toastTimer = window.setTimeout(() => {
    elements.toast.classList.remove("is-visible");
  }, 3200);
}

function setModelLoad({ title, detail, progress, status = "loading" }) {
  elements.modelLoadTitle.textContent = title;
  elements.modelLoadDetail.textContent = detail;
  elements.loaderProgress.style.width = `${Math.max(0, Math.min(progress, 100))}%`;
  elements.modelLoader.classList.toggle("is-ready", status === "ready");
  elements.modelLoader.classList.toggle("is-error", status === "error");
}

function setModelChip(status, label) {
  elements.modelChip.classList.toggle("is-loading", status === "loading");
  elements.modelChip.classList.toggle("is-ready", status === "ready");
  elements.modelChip.classList.toggle("is-error", status === "error");
  elements.modelChipLabel.textContent = label;
}

function resetMetrics() {
  elements.totalTime.textContent = "—";
  elements.encoderTime.textContent = "—";
  elements.decoderTime.textContent = "—";
  elements.tokenCount.textContent = "—";
  elements.confidence.textContent = "—";
}

function resetOutput() {
  state.lastError = null;
  state.lastOutcome = null;
  elements.outputEmpty.classList.remove("is-hidden");
  elements.outputResult.classList.add("is-hidden");
  elements.outputNote.classList.remove("is-rejected", "is-accepted");
  elements.decodeProgress.classList.add("is-hidden");
  elements.referenceCheck.classList.add("is-hidden", "is-mismatch");
  elements.typstOutput.value = "";
  elements.copyOutput.disabled = true;
  outputEmptyTitle.textContent = "Your Typst code will appear here";
  outputEmptyDetail.textContent =
    "Add a printed formula screenshot, then select Recognize formula.";
  outputNoteDetail.innerHTML =
    'Review the formula before placing it between <code>$</code> delimiters in Typst.';
  resetMetrics();
}

function setOutputError(error) {
  elements.outputResult.classList.add("is-hidden");
  elements.outputEmpty.classList.remove("is-hidden");
  outputEmptyTitle.textContent = "Inference stopped";
  outputEmptyDetail.textContent =
    error instanceof Error ? error.message : String(error);
}

function updateRunAvailability() {
  const ready =
    Boolean(state.model) &&
    Boolean(state.prepared) &&
    !state.preparingImage &&
    !state.running;
  elements.runButton.disabled = !ready;
  elements.chooseImage.disabled = state.running;
  elements.useExample.disabled = state.running;
  elements.clearImage.disabled = state.running;
  elements.fileInput.disabled = state.running;
  elements.modelVariant.disabled = state.running || state.loadingModel || state.preparingImage;
  elements.normalizeMargins.disabled = state.running || state.preparingImage;
  elements.runButton.classList.toggle("is-running", state.running);

  if (state.running) {
    elements.runButtonLabel.textContent = "Decoding…";
  } else if (state.preparingImage) {
    elements.runButtonLabel.textContent = "Preparing image…";
  } else if (state.modelError) {
    elements.runButtonLabel.textContent = "Model unavailable";
  } else if (!state.model) {
    elements.runButtonLabel.textContent = "Preparing model…";
  } else if (!state.prepared) {
    elements.runButtonLabel.textContent = "Add formula image";
  } else {
    elements.runButtonLabel.textContent = "Recognize formula";
  }
}

function validateImageBlob(blob) {
  if (!blob || blob.size === 0) {
    throw new Error("The selected image is empty.");
  }
  if (blob.size > MAX_FILE_BYTES) {
    throw new Error("Choose an image smaller than 20 MB.");
  }
  if (blob.type && !SUPPORTED_IMAGE_TYPES.has(blob.type)) {
    throw new Error("Use a PNG, JPEG, or WebP image.");
  }
}

async function preprocessImage(blob) {
  const isV2 = state.model?.deployment?.schema_version === "v2-gray-naflex-browser-v1";
  const bytes = await blob.arrayBuffer();
  const mimeType = blob.type || "image/png";

  if (isV2) {
    const pCfg = state.model.deployment.preprocessing ?? {};
    const options = {
      ...DEFAULT_V2_PREPROCESS,
      mode: elements.normalizeMargins.checked ? "crop" : "legacy",
      marginRatio: pCfg.margin_ratio ?? DEFAULT_V2_PREPROCESS.marginRatio,
      maxPatches: pCfg.max_patches ?? DEFAULT_V2_PREPROCESS.maxPatches,
      patchSize: pCfg.patch_size ?? DEFAULT_V2_PREPROCESS.patchSize,
      minHeight: pCfg.min_height ?? DEFAULT_V2_PREPROCESS.minHeight,
      maxGridDim: pCfg.max_grid_dim ?? DEFAULT_V2_PREPROCESS.maxGridDim,
    };
    const prepared = await prepareV2Image(bytes, mimeType, options);
    const previewCanvas = document.createElement("canvas");
    previewCanvas.width = prepared.canvasWidth;
    previewCanvas.height = prepared.canvasHeight;
    const context = previewCanvas.getContext("2d");
    const image = context.createImageData(prepared.canvasWidth, prepared.canvasHeight);
    for (let i = 0; i < prepared.canvasU8.length; i += 1) {
      const v = prepared.canvasU8[i];
      image.data[4 * i] = v;
      image.data[4 * i + 1] = v;
      image.data[4 * i + 2] = v;
      image.data[4 * i + 3] = 255;
    }
    context.putImageData(image, 0, 0);
    return {
      isV2: true,
      patches: prepared.patches,
      gridH: prepared.gridH,
      gridW: prepared.gridW,
      numPatches: prepared.numPatches,
      tensorSha256: await sha256Hex(prepared.patches.buffer),
      preprocessingMilliseconds: prepared.milliseconds,
      preprocessing: prepared.preprocessing,
      originalWidth: prepared.width,
      originalHeight: prepared.height,
      height: prepared.canvasHeight,
      bucket: prepared.canvasWidth,
      pixelWidth: prepared.canvasWidth,
      previewCanvas,
    };
  }

  const options = elements.normalizeMargins.checked ? DEFAULT_NATIVE_PREPROCESS : { mode: "legacy" };
  const prepared = await prepareNativeImage(bytes, mimeType, options);
  const previewCanvas = document.createElement("canvas");
  previewCanvas.width = 384;
  previewCanvas.height = 384;
  const context = previewCanvas.getContext("2d");
  const image = context.createImageData(384, 384);
  for (let i = 0; i < 384 * 384; i += 1) {
    for (let c = 0; c < 3; c += 1) {
      image.data[4 * i + c] = Math.round((prepared.pixels[(prepared.channels === 1 ? 0 : c) * 384 * 384 + i] + 1) * 127.5);
    }
    image.data[4 * i + 3] = 255;
  }
  context.putImageData(image, 0, 0);
  return {
    isV2: false,
    tensorData: prepared.pixels,
    tensorSha256: await sha256Hex(prepared.pixels.buffer),
    preprocessingMilliseconds: prepared.milliseconds,
    preprocessing: prepared.preprocessing,
    originalWidth: prepared.width,
    originalHeight: prepared.height,
    height: 384,
    bucket: 384,
    pixelWidth: 384,
    previewCanvas,
  };
}

function renderProcessedImage(prepared) {
  elements.processedCanvas.width = prepared.bucket;
  elements.processedCanvas.height = prepared.height;
  const context = elements.processedCanvas.getContext("2d", {
    alpha: false,
    colorSpace: "srgb",
  });
  context.drawImage(prepared.previewCanvas, 0, 0);
}

async function setImage(blob, { name, reference = null } = {}) {
  validateImageBlob(blob);
  const version = state.imageVersion + 1;
  state.imageVersion = version;
  state.source = { blob, name, reference };
  state.preparingImage = true;
  state.prepared = null;
  state.reference = null;
  resetOutput();
  elements.inputStatus.textContent = "Reading and preprocessing the image…";
  updateRunAvailability();

  const nextPreviewUrl = URL.createObjectURL(blob);
  try {
    if (!state.model) await state.modelPromise;
    if (version !== state.imageVersion) {
      URL.revokeObjectURL(nextPreviewUrl);
      return false;
    }
    if (!state.model) throw new Error("Model unavailable. Retry loading, then add the image again.");
    const prepared = await preprocessImage(blob);
    if (version !== state.imageVersion) {
      URL.revokeObjectURL(nextPreviewUrl);
      return false;
    }

    if (state.previewUrl) {
      URL.revokeObjectURL(state.previewUrl);
    }
    state.previewUrl = nextPreviewUrl;
    state.prepared = prepared;
    state.reference = reference;
    state.preparingImage = false;

    elements.sourceImage.src = nextPreviewUrl;
    elements.sourceImage.alt = `Selected formula image: ${name ?? "pasted image"}`;
    elements.dropEmpty.classList.add("is-hidden");
    elements.imagePreview.classList.remove("is-hidden");
    elements.imageFacts.classList.remove("is-hidden");
    elements.processedBlock.classList.remove("is-hidden");
    elements.clearImage.classList.remove("is-hidden");
    elements.sourceDimensions.textContent =
      `${prepared.originalWidth} × ${prepared.originalHeight}`;
    elements.inputDimensions.textContent = prepared.isV2
      ? `${prepared.bucket} × ${prepared.height} · ${prepared.numPatches}p (${prepared.gridH}×${prepared.gridW})`
      : "384 × 384 · grayscale";
    elements.inputDimensions.title = prepared.preprocessing.mode === "crop"
      ? "Aspect-preserving formula content with normalized margins."
      : "Original image crop, preserving existing margins.";
    elements.polarityState.textContent = prepared.preprocessing.inverted ? "inverted" : "as provided";
    elements.polarityState.title = prepared.preprocessing.inverted
      ? "Converted to grayscale and inverted to a light background."
      : "Converted to grayscale; light background preserved.";
    elements.imageFileMeta.textContent =
      `${name ?? "pasted-image.png"} · ${formatBytes(blob.size)}`;
    renderProcessedImage(prepared);

    elements.inputStatus.textContent = state.model
      ? "Image and model are ready. Run recognition."
      : "Image ready. Waiting for the local model to finish loading.";
    return true;
  } catch (error) {
    URL.revokeObjectURL(nextPreviewUrl);
    if (version === state.imageVersion) {
      state.preparingImage = false;
      state.prepared = null;
      elements.inputStatus.textContent =
        error instanceof Error ? error.message : String(error);
      showToast(elements.inputStatus.textContent, "error");
    }
    return false;
  } finally {
    updateRunAvailability();
  }
}

function clearImage() {
  state.imageVersion += 1;
  state.preparingImage = false;
  state.prepared = null;
  state.source = null;
  state.reference = null;
  if (state.previewUrl) {
    URL.revokeObjectURL(state.previewUrl);
    state.previewUrl = null;
  }
  elements.sourceImage.removeAttribute("src");
  elements.fileInput.value = "";
  elements.dropEmpty.classList.remove("is-hidden");
  elements.imagePreview.classList.add("is-hidden");
  elements.imageFacts.classList.add("is-hidden");
  elements.processedBlock.classList.add("is-hidden");
  elements.clearImage.classList.add("is-hidden");
  elements.inputStatus.textContent = state.model
    ? "Add a single or multi-line formula image."
    : "Add an image while the local model loads.";
  resetOutput();
  updateRunAvailability();
}

async function detectWebGPUAdapter() {
  try {
    if (typeof navigator === "undefined" || !navigator.gpu) return false;
    const adapter = await navigator.gpu.requestAdapter();
    return Boolean(adapter);
  } catch {
    return false;
  }
}

async function hasLocalVariant(variantKey) {
  try {
    const resp = await fetch(assetUrl(`${MODEL_DIRECTORY}/${variantKey}/encoder.onnx`), {
      method: "HEAD",
      cache: "no-store",
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function loadModel() {
  state.client?.close();
  state.client = null;
  state.model = null;
  state.modelError = null;
  state.loadingModel = true;
  resetOutput();
  elements.retryModel.classList.add("is-hidden");
  setModelChip("loading", "Loading TypLens V2-Pro");
  setModelLoad({ title: "Loading TypLens V2-Pro…", detail: "Preparing local recognition.", progress: 2 });
  updateRunAvailability();
  const client = createNativeClient();
  state.client = client;
  try {
    const response = await fetch(assetUrl(`${MODEL_DIRECTORY}/deployment.json`), { cache: "no-store" });
    if (!response.ok) throw new Error("Model files are missing. Run npm run setup, then reload this page.");
    const deployment = await response.json();
    const modelName = deployment.model_name || "TypLens V2-Pro";
    const variantKeys = Object.keys(deployment.variants);

    // Hide optional variants (such as Full FP32) when their ONNX files are not installed locally.
    const availableVariants = new Set();
    await Promise.all(variantKeys.map(async (key) => {
      const version = deployment.variants[key];
      if (!version.optional || await hasLocalVariant(key)) {
        availableVariants.add(key);
      }
    }));

    let currentVariant;
    if (state.userSelectedVariant && availableVariants.has(elements.modelVariant.value)) {
      currentVariant = elements.modelVariant.value;
    } else if (deployment.schema_version === "v2-gray-naflex-browser-v1") {
      // Automatically pick Compact INT4 (84.9 MB, closer to FP32) when WebGPU is available,
      // and Balanced INT8 (fast multi-threaded WASM) otherwise.
      const hasWebGPU = await detectWebGPUAdapter();
      currentVariant = (hasWebGPU && availableVariants.has("int4"))
        ? "int4"
        : (availableVariants.has("q8") ? "q8" : (deployment.default_variant || variantKeys[0]));
    } else {
      currentVariant = availableVariants.has(elements.modelVariant.value)
        ? elements.modelVariant.value
        : (deployment.default_variant || variantKeys[0]);
    }
    elements.modelVariant.value = currentVariant;

    for (const option of elements.modelVariant.options) {
      const version = deployment.variants[option.value];
      if (!version || !availableVariants.has(option.value)) {
        option.hidden = true;
        option.disabled = true;
        continue;
      }
      option.hidden = false;
      option.disabled = false;
      const runtimeHint = version.prefer_webgpu ? "WebGPU / WASM" : "WASM";
      option.textContent = `${modelName.replace(/^TypLens\s+/, "")} · ${version.label} (${runtimeHint}) · ${formatBytes(version.bytes)}`;
    }

    const selected = deployment.variants[currentVariant];
    const initialization = await client.request("initialize", {
      manifest: deployment,
      variant: currentVariant,
      baseUrl: assetUrl(`${MODEL_DIRECTORY}/`),
      runtimeUrl: assetUrl("ort/"),
    }, (progress) => {
      if (progress.phase === "download") {
        setModelLoad({
          title: `Loading ${modelName}…`,
          detail: `${formatBytes(progress.received)} / ${formatBytes(progress.total)}`,
          progress: 5 + (80 * progress.received) / Math.max(1, progress.total),
        });
      } else {
        setModelLoad({
          title: "Preparing recognition…",
          detail: "Compiling ONNX sessions inside your browser worker.",
          progress: 90,
        });
      }
    });

    state.model = { deployment, variant: currentVariant, ...initialization };
    elements.parameterCount.textContent = compactMillions(deployment.parameters);
    elements.modelSize.textContent = formatBytes(selected.bytes);
    elements.modelPrecision.textContent = selected.label;

    if (deployment.evaluation?.mean_cdm_f1) {
      elements.qualityMetricLabel.textContent = "CDM F1";
      elements.testAccuracy.textContent = `${(deployment.evaluation.mean_cdm_f1 * 100).toFixed(1)}%`;
      elements.qualityMetricDetail.textContent = `${(deployment.evaluation.compile_rate * 100).toFixed(1)}% compile (${deployment.evaluation.samples} test)`;
    } else {
      elements.qualityMetricLabel.textContent = "Input";
      elements.testAccuracy.textContent = "NaFlex Gray";
      elements.qualityMetricDetail.textContent = "Aspect-preserving patches";
    }

    const backendLabel = formatProvider(initialization.provider, initialization.threads);
    elements.provisionalBanner.hidden = false;
    elements.releaseIdentity.textContent =
      `${modelName} preserves formula aspect ratios with 1-channel NaFlex patches and runs locally (${backendLabel}).` +
      (currentVariant === "int4"
        ? " Compact INT4 minimizes memory footprint for WebGPU / fast local loading."
        : currentVariant === "q8"
          ? " Balanced INT8 delivers fast multi-threaded WASM accuracy (~99.3% Typst compile)."
          : " Full FP32 preserves unquantized weights.");
    elements.executionDetail.textContent = backendLabel;
    setModelChip("ready", `Ready · ${selected.label} (${initialization.provider === "webgpu" ? "WebGPU" : "WASM"})`);
    setModelLoad({
      title: `${modelName} is ready`,
      detail: `${selected.label} · ${formatBytes(selected.bytes)} · ${backendLabel} · images stay in your browser`,
      progress: 100,
      status: "ready",
    });
    elements.inputStatus.textContent = state.prepared
      ? "Image and model are ready. Run recognition."
      : "Model ready. Add a printed formula screenshot.";

    // If an image was already loaded before switching variants/schemas, refresh its preprocessing cleanly.
    if (state.source && !state.preparingImage) {
      const { blob, name, reference } = state.source;
      setImage(blob, { name, reference });
    }
  } catch (error) {
    client.close();
    state.modelError = error;
    const message = error instanceof Error ? error.message : String(error);
    setModelChip("error", "Load failed");
    setModelLoad({ title: "Model could not be loaded", detail: message, progress: 100, status: "error" });
    elements.retryModel.classList.remove("is-hidden");
    elements.inputStatus.textContent = "Check the local server and retry loading the model.";
    showToast(message, "error");
    throw error;
  } finally {
    state.loadingModel = false;
    updateRunAvailability();
  }
}

async function runRecognition() {
  if (!state.model || !state.prepared || state.running || state.preparingImage) return;
  state.running = true;
  resetOutput();
  elements.outputEmpty.classList.add("is-hidden");
  elements.decodeProgress.classList.remove("is-hidden");
  elements.decodeTitle.textContent = "Reading formula…";
  elements.decodeDetail.textContent = state.prepared.isV2
    ? `Encoding ${state.prepared.numPatches} NaFlex patches locally`
    : "Recognizing the image locally";
  elements.inputStatus.textContent = "Recognition is running in your browser.";
  updateRunAvailability();
  try {
    let result;
    if (state.prepared.isV2) {
      const patches = state.prepared.patches.slice();
      result = await state.client.request(
        "recognize",
        { patches, gridH: state.prepared.gridH, gridW: state.prepared.gridW },
        ({ tokenCount }) => {
          elements.decodeTitle.textContent = "Writing Typst…";
          elements.decodeDetail.textContent = `Generated ${tokenCount} tokens`;
        },
        [patches.buffer],
      );
    } else {
      const pixels = state.prepared.tensorData.slice();
      result = await state.client.request(
        "recognize",
        { pixels },
        ({ tokenCount }) => {
          elements.decodeTitle.textContent = "Writing Typst…";
          elements.decodeDetail.textContent = `Generated ${tokenCount} tokens`;
        },
        [pixels.buffer],
      );
    }

    const outputText = result.decoded_text ?? result.typst ?? "";
    const hasOutput = Boolean(outputText.trim());
    const policy = hasOutput ? checkVisualFormulaText(outputText) : { accepted: false, reason: result.error };
    const accepted = !result.error && policy.accepted;
    state.lastOutcome = {
      accepted,
      text: outputText,
      eosReached: result.natural_eos,
      repaired: Boolean(result.repaired),
      repairs: result.repairs ?? [],
      provider: result.provider ?? state.model.provider,
      tokenIds: result.token_ids_with_bos,
      tokenCount: result.token_ids_with_bos.length - 1,
      outputPolicyAccepted: policy.accepted,
      outputPolicyReason: policy.reason,
      variant: state.model.variant,
      tensorSha256: state.prepared.tensorSha256,
      error: result.error,
      inferenceMilliseconds: result.inferenceMilliseconds,
      encoderMilliseconds: result.encoderMilliseconds,
      decoderMilliseconds: result.decoderMilliseconds,
    };

    elements.totalTime.textContent = formatDuration(result.inferenceMilliseconds);
    elements.encoderTime.textContent = formatDuration(result.encoderMilliseconds);
    elements.decoderTime.textContent = formatDuration(result.decoderMilliseconds);
    elements.tokenCount.textContent = String(result.token_ids_with_bos.length - 1 - Number(result.natural_eos));
    elements.confidence.textContent = result.natural_eos ? "Complete" : "Incomplete";
    elements.confidence.title = "Generation status does not establish mathematical correctness.";
    elements.outputNote.classList.toggle("is-rejected", !accepted);
    elements.outputNote.classList.toggle("is-accepted", accepted);

    if (!hasOutput) {
      const reason = `No readable output was generated. (${result.error || policy.reason})`;
      state.lastError = reason;
      setOutputError(new Error(reason));
      outputNoteDetail.textContent = reason;
      elements.inputStatus.textContent = reason;
      showToast("No output was generated.", "error");
      return;
    }

    elements.outputEmpty.classList.add("is-hidden");
    elements.outputResult.classList.remove("is-hidden");
    elements.typstOutput.value = outputText;
    elements.copyOutput.disabled = false;

    if (state.reference?.expected_typst) {
      elements.referenceCheck.classList.remove("is-hidden", "is-mismatch");
      elements.referenceMessage.textContent = "Example reference: " + state.reference.expected_typst;
    }

    if (!accepted) {
      const reason = result.error === "generation-incomplete"
        ? "Generation stopped early. Partial output is shown; you can edit or copy it."
        : `Formula checks flagged (${result.error || policy.reason}). Raw output is shown; review it before use.`;
      state.lastError = reason;
      outputNoteDetail.textContent = reason;
      elements.inputStatus.textContent = reason;
      showToast("Output shown with warnings.", "error");
      return;
    }

    const repairSuffix = result.repaired
      ? ` Auto-fixed Typst syntax (${result.repairs.join(", ")}).`
      : "";
    outputNoteDetail.innerHTML =
      `Review the formula, then use it between <code>$</code> delimiters in Typst.${repairSuffix}`;
    elements.inputStatus.textContent =
      `Finished in ${formatDuration(result.inferenceMilliseconds)}. You can edit or copy the Typst formula.`;
    showToast("Typst formula ready.");
  } catch (error) {
    state.lastError = error instanceof Error ? error.message : String(error);
    setOutputError(error);
    elements.inputStatus.textContent = "Recognition failed. You can try again or reload the model.";
    showToast(state.lastError, "error");
  } finally {
    elements.decodeProgress.classList.add("is-hidden");
    state.running = false;
    updateRunAvailability();
  }
}

async function copyOutput() {
  const text = elements.typstOutput.value;
  if (!text) return;
  let copied = false;
  try {
    if (!navigator.clipboard?.writeText) {
      throw new Error("Clipboard API unavailable.");
    }
    await navigator.clipboard.writeText(text);
    copied = true;
  } catch {
    elements.typstOutput.select();
    copied = document.execCommand("copy");
    elements.typstOutput.setSelectionRange(0, 0);
  }
  if (!copied) {
    showToast("Clipboard access was blocked. Select the Typst text manually.", "error");
    return;
  }
  elements.copyOutput.textContent = "Copied";
  showToast("Typst copied to the clipboard.");
  window.setTimeout(() => {
    elements.copyOutput.textContent = "Copy";
  }, 1400);
}

async function loadExample() {
  elements.useExample.disabled = true;
  try {
    let example;
    let baseMetaUrl;
    // Try V2 multi-example catalog first (cycles through Multi-line ELBO -> Piecewise cases -> Simple),
    // falling back cleanly to V1.1 example.json.
    const multiUrl = assetUrl("example/examples.json");
    const multiResp = await fetch(multiUrl, { cache: "no-store" });
    if (multiResp.ok) {
      const catalog = await multiResp.json();
      const list = Array.isArray(catalog.examples) && catalog.examples.length > 0 ? catalog.examples : null;
      if (list) {
        // Order: showcase rich multi-line / cases examples first, then simple x + y.
        const ordered = [...list].reverse();
        example = ordered[state.exampleCursor % ordered.length];
        state.exampleCursor += 1;
        baseMetaUrl = multiUrl;
      }
    }
    if (!example) {
      const metadataUrl = assetUrl("example/example.json");
      const response = await fetch(metadataUrl, { cache: "no-store" });
      if (!response.ok) throw new Error("The included example metadata could not be loaded.");
      example = await response.json();
      baseMetaUrl = metadataUrl;
    }

    const imageResponse = await fetch(new URL(example.image_url, baseMetaUrl), { cache: "no-store" });
    if (!imageResponse.ok) throw new Error("The included example image could not be loaded.");
    const blob = await imageResponse.blob();
    const filename = example.id ? `example-${example.id}.png` : "project-example.png";
    const file = new File([blob], filename, { type: blob.type || "image/png" });
    const loaded = await setImage(file, { name: file.name, reference: example });
    if (loaded) {
      showToast(`Loaded example: ${example.label || "project-owned example"}.`);
    }
  } catch (error) {
    showToast(error instanceof Error ? error.message : String(error), "error");
  } finally {
    elements.useExample.disabled = state.running;
  }
}

function openFilePicker() {
  if (!state.running) {
    elements.fileInput.click();
  }
}

elements.chooseImage.addEventListener("click", openFilePicker);
elements.dropZone.addEventListener("click", openFilePicker);
elements.dropZone.addEventListener("keydown", (event) => {
  if (event.key === "Enter" || event.key === " ") {
    event.preventDefault();
    openFilePicker();
  }
});
elements.fileInput.addEventListener("change", () => {
  const [file] = elements.fileInput.files;
  if (file) {
    setImage(file, { name: file.name });
  }
  elements.fileInput.value = "";
});

for (const eventName of ["dragenter", "dragover"]) {
  elements.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    if (!state.running) {
      elements.dropZone.classList.add("is-dragging");
      event.dataTransfer.dropEffect = "copy";
    }
  });
}
for (const eventName of ["dragleave", "drop"]) {
  elements.dropZone.addEventListener(eventName, (event) => {
    event.preventDefault();
    elements.dropZone.classList.remove("is-dragging");
  });
}
elements.dropZone.addEventListener("drop", (event) => {
  if (state.running) return;
  const file = [...event.dataTransfer.files].find((item) => item.type.startsWith("image/"));
  if (file) {
    setImage(file, { name: file.name });
  } else {
    showToast("Drop a PNG, JPEG, or WebP formula image.", "error");
  }
});
window.addEventListener("dragover", (event) => {
  if ([...event.dataTransfer.types].includes("Files")) event.preventDefault();
});
window.addEventListener("drop", (event) => {
  if (!elements.dropZone.contains(event.target) && [...event.dataTransfer.types].includes("Files")) {
    event.preventDefault();
  }
});
window.addEventListener("paste", (event) => {
  if (state.running) return;
  const item = [...event.clipboardData.items].find(
    (candidate) => candidate.kind === "file" && candidate.type.startsWith("image/"),
  );
  const file = item?.getAsFile();
  if (file) {
    event.preventDefault();
    setImage(file, { name: "pasted-formula.png" });
  }
});

elements.clearImage.addEventListener("click", clearImage);
elements.normalizeMargins.addEventListener("change", () => {
  if (state.running || !state.source) return;
  const { blob, name, reference } = state.source;
  setImage(blob, { name, reference });
});
elements.useExample.addEventListener("click", loadExample);
elements.runButton.addEventListener("click", runRecognition);
elements.copyOutput.addEventListener("click", copyOutput);
elements.modelVariant.addEventListener("change", () => {
  state.userSelectedVariant = true;
  state.modelPromise = loadModel().catch(() => null);
});
elements.retryModel.addEventListener("click", () => {
  state.modelPromise = loadModel().catch(() => null);
});

resetOutput();
updateRunAvailability();
if (new URLSearchParams(globalThis.location.search).get("validation") === "1") {
  globalThis.__formulaAppValidation = {
    snapshot() {
      return {
        inputStatus: elements.inputStatus.textContent,
        lastError: state.lastError,
        lastOutcome: state.lastOutcome,
        modelError:
          state.modelError instanceof Error
            ? state.modelError.message
            : state.modelError
              ? String(state.modelError)
              : null,
        modelReady: Boolean(state.model),
        modelVariant: state.model?.variant,
        schemaVersion: state.model?.deployment?.schema_version,
        provider: state.model?.provider,
        modelSourceSha256: state.model?.deployment?.source_model_sha256,
        modelStep: state.model?.deployment?.checkpoint_step,
        inputChannels: state.model?.deployment?.input?.channels,
        threads: state.model?.threads,
        prepared: Boolean(state.prepared),
        preparingImage: state.preparingImage,
        preprocessing: state.prepared?.preprocessing ?? null,
        tensorSha256: state.prepared?.tensorSha256 ?? null,
        running: state.running,
      };
    },
  };
}
state.modelPromise = loadModel().catch(() => null);
