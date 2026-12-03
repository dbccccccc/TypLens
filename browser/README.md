# TypLens V2-Pro browser inference example

Recognize printed single-line and multi-line formula images and edit or copy
their native Typst math source. TypLens V2-Pro runs entirely inside a browser
worker using **NaFlex aspect-preserving grayscale preprocessing** and 2-graph
KV-cached ONNX inference. Image decoding, preprocessing, vision encoding, and
autoregressive decoding stay on your device — no API key, account, upload, or
server-side inference is needed.

## Run from source

With **Node.js 22.13 or newer** installed:

```sh
cd browser
npm ci
npm start
```

Open **http://127.0.0.1:4173/**. Do not open `index.html` by double-clicking it:
workers and model loading require an HTTP server. If port 4173 is busy, run:

```sh
node serve.mjs --port 4174
```

`npm run setup` copies the pinned `onnxruntime-web` **1.22.0** runtime files
into `public/ort/` and verifies (or copies/downloads) the V2-Pro model assets
against their SHA-256 digests in `model-source.json`. Use `npm run setup -- --all`
to include the optional Full FP32 reference graph.

## Model variants

| Variant | Size | Runtime | Recommended use |
| --- | ---: | --- | --- |
| **Compact INT4 (`int4`)** *(auto-default with WebGPU)* | ~84.9 MB | WebGPU (auto-fallback to WASM) | Lightest download, GPU-accelerated encoding, closest to FP32 on hard long formulas |
| **Balanced INT8 (`q8`)** *(auto-default without WebGPU)* | ~130.7 MB | WASM (4 threads) | Fastest pure-CPU browser inference (~940 ms on typical formulas) |
| **Full FP32 (`fp32`)** *(optional)* | ~486.8 MB | WASM | Unquantized reference weights |

All variants share the same **121.5M-parameter** V2-Pro checkpoint
(SigLIP 2 NaFlex 1-channel grayscale vision encoder + 8-layer RoPE/GQA/SwiGLU
decoder, 4,096 math-aware byte-level BPE vocabulary; **99.33%** Typst compile
rate and **96.99%** mean visual CDM F1 on the 450-formula zero-leakage test
suite).

## Use the page

1. Wait for the model to load, then choose, drop, or paste (`Ctrl+V`) a PNG,
   JPEG, or WebP formula screenshot — or click **Use example** to cycle through
   the included project-authored examples (multi-line ELBO derivation, piecewise
   `cases(...)`, and simple `x + y`).
2. Click **Recognize formula**. Switch between **Balanced INT8**, **Compact
   INT4**, and **Full FP32** at any time; your selected image is preserved.
3. Edit or copy the generated Typst math expression and place it inside `$ ... $`
   delimiters in Typst.

Preprocessing follows the exact `v2-gray-naflex-1024` contract: white alpha
composition, single-channel integer luminance, perimeter-median polarity
normalization (dark-mode inversion), ink bounding-box crop with 2% margin,
aspect-preserving NaFlex patch grid planning (`patch_size=16`, up to 1,024
patches), Pillow-compatible bicubic resizing, and float32 normalization.

## Files for application integration

| File | Purpose |
| --- | --- |
| `native-preprocess.js`, `preprocess.js` | `v2-gray-naflex-1024` aspect-preserving grayscale patchification & Pillow-compatible bicubic resize |
| `native-inference.js` | 2D antialiased bilinear position interpolation, 2-graph KV-cache encoder/decoder, WebGPU + WASM fallback |
| `native-text.js` | Byte-level Typst token decoding without LaTeX conversion |
| `formula-syntax.js`, `visual-policy.js` | Lexical protection, conservative Typst syntax repair, and non-executable safety checks |
| `native-worker.js`, `native-client.js` | SHA-256 verified asset loading and off-main-thread inference |
| `app.js`, `index.html`, `styles.css` | Upload, NaFlex preview, variant switcher, editable output, and timing readouts |
| `setup.mjs`, `model-source.json` | Prepare ONNX Runtime Web and verify/stage model files |
| `serve.mjs` | Local static server with COOP/COEP headers for multi-threaded WASM |

## Tests

Run all preprocessing, position-interpolation, decoding, syntax-repair, policy,
and manifest integrity tests with:

```sh
npm test
```

## Static hosting & privacy

Serve the client files in this directory plus the contents of `public/` at the
same URL base (`model/`, `ort/`, `example/`). Set
`Cross-Origin-Opener-Policy: same-origin` and
`Cross-Origin-Embedder-Policy: require-corp` over HTTPS or localhost to enable
multi-threaded WASM.

## License

Project inference code and project-authored example images: MIT. Model terms
and upstream notices are retained in `LICENSE`, `NOTICE.md`, and `licenses/`.
