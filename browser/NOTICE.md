# License and attribution

## Released weights and metadata

TypLens V2-Pro combines a fine-tuned single-channel grayscale vision encoder
derived from Google **SigLIP 2 NaFlex** (`google/siglip2-base-patch16-naflex`)
with an original 8-layer RoPE/GQA/SwiGLU Typst decoder and 4,096-token
math-aware byte-level vocabulary. The FP32, INT8, and INT4 ONNX exports are
variants of the same checkpoint. Copyright (c) 2026 dbcccc.

Project-authored contributions to the model architecture, decoder weights,
tokenizer, inference pipeline, and browser interface are licensed under the
**MIT License** ([LICENSE](LICENSE)). Upstream rights and notices are retained.
Keep `LICENSE`, this `NOTICE.md`, and the `licenses/` directory with
redistributed files. No training source code or training datasets are included.

## Pretrained vision encoder attribution

- **SigLIP 2 (`google/siglip2-base-patch16-naflex`)** by Google LLC:
  [model card](https://huggingface.co/google/siglip2-base-patch16-naflex),
  licensed under the **Apache License, Version 2.0**
  (full text retained in `licenses/SIGLIP2-APACHE-2.0.txt`).
- Modifications include analytical 3-channel-to-1-channel grayscale projection
  folding, joint fine-tuning with a custom Typst decoder under the
  `v2-gray-naflex-1024` preprocessing contract, and custom 2-graph KV-cache
  ONNX export (FP32, dynamic INT8, and 4-bit `MatMulNBits`).

## Training-data attribution (datasets are not redistributed)

- **OleehyO/latex-formulas (`cleaned_formulas`)**:
  [Hugging Face dataset](https://huggingface.co/datasets/OleehyO/latex-formulas).
- **linxy/LaTeX_OCR (`full` printed split only)**:
  [Hugging Face dataset](https://huggingface.co/datasets/linxy/LaTeX_OCR).
- **Project-authored synthetic Typst corpus**:
  260,000 original Typst formulas rendered with Typst 0.15.

No dataset images, upstream annotations, or source PDFs are redistributed.

## Browser runtime, inference source, and resampling

- The browser interface, NaFlex preprocessing, 2D position interpolation,
  syntax repair, and project-authored example images (`formula.png`,
  `example-cases.png`, `example-multiline.png`) are released under the project
  **MIT License**.
- This browser example installs **ONNX Runtime Web 1.22.0** from npm; the
  ready-to-run ZIP bundles its JavaScript/WASM runtime together with its
  Microsoft MIT license (`licenses/ONNXRUNTIME-MIT.txt`) and complete
  third-party notices (`licenses/ONNXRUNTIME-THIRD-PARTY-NOTICES.txt`).
- The deterministic uint8 bicubic resampler in `preprocess.js` follows Pillow
  12.2.0 `Resample.c` to match training preprocessing bit-for-bit. Pillow/PIL
  copyright and MIT-CMU terms are retained in `licenses/PILLOW-LICENSE.txt`.
  Pillow itself is not bundled.
