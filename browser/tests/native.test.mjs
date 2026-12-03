import assert from "node:assert/strict";
import test from "node:test";
import { readFileSync } from "node:fs";
import { decodeNativeMfrTokens } from "../native-text.js";
import { checkVisualFormulaText } from "../visual-policy.js";
import { nativeEncoderInput } from "../native-inference.js";

test("single-channel models use grayscale directly; old RGB graphs get a compatibility copy", () => {
  const gray = new Float32Array(384 * 384).fill(.25);
  assert.equal(nativeEncoderInput(gray, 1), gray);
  const rgb = nativeEncoderInput(gray, 3);
  assert.equal(rgb.length, 3 * gray.length);
  assert.ok(rgb.every(value => value === .25));
  assert.throws(() => nativeEncoderInput(rgb, 1), /channels/);
});

test("native Typst decoding preserves UTF-8 split across tokens and literal syntax", () => {
  const pieces = [[], [], [], [], [], [0xcf], [0x81], [...new TextEncoder().encode(' _ ( c ) = sqrt( x + 1 )')]];
  const result = decodeNativeMfrTokens([1, 5, 6, 7, 2], pieces);
  assert.equal(result.typst, "ρ _ ( c ) = sqrt( x + 1 )");
  assert.equal(result.error, null);
});

test("unfinished or invalid native outputs cannot be delivered as Typst", () => {
  const pieces = [[], [], [], [], [], [120], [0xff]];
  for (const ids of [[1, 5], [1, 5, 3, 2], [1, 6, 2], [1, 2]]) {
    const result = decodeNativeMfrTokens(ids, pieces);
    assert.equal(result.typst, null);
    assert.ok(result.error);
  }
});

test("native formula checks accept math layout and set braces but reject executable code", () => {
  assert.equal(checkVisualFormulaText("mat(delim: #none, align: #center, x; y)").accepted, true);
  assert.equal(checkVisualFormulaText('f(x) = cases(x^2 + 1 &"if" x >= 0, -sin(x) &"if" x < 0)').accepted, true);
  assert.equal(checkVisualFormulaText("A = {w in M: M models rho(w, overline(a))}").accepted, true);
  assert.equal(checkVisualFormulaText("bar(x) + arg(z) + tr(A) + quad (x + 1)").accepted, true);
  assert.equal(checkVisualFormulaText("x-sin(y) + 2sin(x) + x_max(a) + x_0(t)").accepted, true);
  assert.equal(checkVisualFormulaText('#read("secret.txt")').accepted, false);
  assert.equal(checkVisualFormulaText('#eval("1 + 1")').accepted, false);
  assert.equal(checkVisualFormulaText('x_eval("1 + 1")').reason, "unapproved-call:eval");
  assert.equal(checkVisualFormulaText('2eval("1 + 1")').reason, "unapproved-call:eval");
  assert.equal(checkVisualFormulaText('2.eval("1 + 1")').reason, "unapproved-call:eval");
  assert.equal(checkVisualFormulaText("calc.pow(2, 3)").reason, "unapproved-call:calc.pow");
  assert.equal(checkVisualFormulaText("sqrt( x + 1").accepted, false);
});

test("webpage deployment manifest binds V2-Pro variants cleanly to the single-channel NaFlex checkpoint", () => {
  const manifest = JSON.parse(readFileSync(new URL("../public/model/deployment.json", import.meta.url)));
  assert.equal(manifest.schema_version, "v2-gray-naflex-browser-v1");
  assert.equal(manifest.model_name, "TypLens V2-Pro");
  assert.equal(manifest.vocabulary_size, 4096);
  assert.equal(manifest.input.channels, 1);
  assert.equal(manifest.input.patch_size, 16);
  assert.equal(manifest.input.max_patches, 1024);
  assert.equal(manifest.inference_conversion, "none");
  assert.ok(manifest.encoder_pos_grid.bytes === 16 * 16 * 768 * 4);
  assert.ok(manifest.token_bytes.bytes > 50_000);
  for (const variant of ["int4", "q8", "fp32"]) {
    const files = manifest.variants[variant].files;
    assert.equal(manifest.variants[variant].bytes, files["encoder.onnx"].bytes + files["decoder.onnx"].bytes);
  }
});
