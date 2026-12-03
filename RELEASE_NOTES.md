# TypLens V2-Pro (`TypLens-V2`)

TypLens V2-Pro is a ground-up rebuild of TypLens for printed mathematical
formula OCR directly to **idiomatic Typst** in the browser.

## Highlights

- **New aspect-preserving vision backbone (`SigLIP 2 NaFlex`)**: Replaces V1.1's
  fixed `384×384` square encoder with a 12-layer `google/siglip2-base-patch16-naflex`
  encoder folded analytically to 1-channel grayscale (`16×16` patches, up to
  1,024 patches). Wide equations and tall multi-line proofs stay sharp without
  aspect-ratio distortion.
- **New 8-layer modern Typst decoder + 4,096 math BPE vocabulary**: `d=512`,
  RoPE, GQA (`8Q/4KV`), SwiGLU, RMSNorm (`121.5M` total parameters). Cuts token
  counts nearly in half compared to V1.1.
- **974k clean, compiler-verified native Typst corpus**: Eliminates MiTeX
  artifacts (`mat(delim: #none, zws, ...)`, escaped `\( \)`) in favor of clean
  `& = ... \` alignments, `cases(...)`, and native `mat(...)`.
- **WebGPU INT4 + multi-threaded WASM INT8 browser inference**:
  - **Compact INT4 (`MatMulNBits`, `84.9 MB`)**: Auto-selected when WebGPU is
    available (~83 ms encoder on Chromium WebGPU; tracks FP32 closely on hard
    long formulas).
  - **Balanced INT8 (`130.7 MB`)**: Auto-selected on WASM-only browsers (~939 ms
    total on 4-thread WASM for `cases(...)`, ~3.8 s for 2-line derivations).
  - **Full FP32 (`486.8 MB`)**: Unquantized ONNX reference (`max_logit_diff = 4.29e-6`).

## Evaluation highlights

- **450-formula zero-leakage test benchmark (`frozen_test_phase2`)**:
  **99.33%** Typst compile rate, **0.9699** mean visual CDM F1, **82.22%**
  visual exact match; **100% compile / 0.9840 CDM F1** on `513+`-token
  ultra-long formulas.
- **12 unseen L1–L5 OOD screenshots (Word Cambria Math, dark mode, JPEG PDF,
  wide ML equations, 3-line PDE, 4-line SGD proof)**:
  **V2-Pro FP32 `0.8427` / INT4 `0.8367` / INT8 `0.7976`** vs **V1.1 FP32
  `0.6437` / INT8 `0.6258`** (**+19 to +21 points CDM F1**).

## Breaking migration from V1.1

V2-Pro uses dynamic NaFlex patch inputs (`pixel_values [1, N, 256]`,
`pos_embeddings [1, N, 768]`) and a 4,096-token vocabulary. Replace
preprocessing, `encoder_pos_grid.f32`, `token-bytes.json`, and both ONNX graphs
together. See [INFERENCE.md](INFERENCE.md).

## Release assets

- `typlens-v2-browser.zip`: Ready-to-run offline browser package containing
  `Compact INT4` + `Balanced INT8` ONNX graphs, ONNX Runtime Web 1.22.0,
  `serve.mjs`, examples, and license notices (extract and run `node serve.mjs`).
- Full PyTorch safetensors + FP32 / INT8 / INT4 ONNX weights on
  [Hugging Face (`dbcccc/TypLens`)](https://huggingface.co/dbcccc/TypLens).

License: **MIT** (project code & decoder) + **Apache 2.0** (upstream Google
SigLIP 2 vision backbone; see `NOTICE.md` and `licenses/SIGLIP2-APACHE-2.0.txt`).
