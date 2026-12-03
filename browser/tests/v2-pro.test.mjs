import assert from "node:assert/strict";
import test from "node:test";
import { chooseNaflexGrid, preprocessV2Rgba } from "../native-preprocess.js";
import { interpolatePosGrid } from "../native-inference.js";
import { repairTypstFormula } from "../formula-syntax.js";
import { checkVisualFormulaText } from "../visual-policy.js";

function wideFormulaRgba(width = 320, height = 56) {
  const rgba = new Uint8ClampedArray(width * height * 4).fill(255);
  const put = (x, y, v = 0) => {
    for (let c = 0; c < 3; c += 1) rgba[4 * (y * width + x) + c] = v;
  };
  for (let x = 12; x < width - 12; x += 1) put(x, Math.floor(height / 2));
  for (let y = 8; y < height - 8; y += 1) {
    put(24, y);
    put(width - 24, y);
  }
  return { rgba, width, height };
}

test("chooseNaflexGrid preserves wide aspect ratios and obeys maxPatches cap", () => {
  const wide = chooseNaflexGrid(300, 50);
  assert.equal(wide.gridH, 4);
  assert.equal(wide.gridW, 19);
  assert.ok(wide.gridH * wide.gridW <= 1024);

  const tiny = chooseNaflexGrid(40, 20);
  assert.ok(tiny.resizedH >= 48);
  assert.ok(tiny.gridH * tiny.gridW <= 1024);

  const huge = chooseNaflexGrid(2400, 1200);
  assert.ok(huge.gridH * huge.gridW <= 1024);
  assert.ok(huge.gridW > huge.gridH);
});

test("preprocessV2Rgba is border-invariant and polarity-invariant", () => {
  const base = wideFormulaRgba(240, 64);
  const ref = preprocessV2Rgba(base.rgba, base.width, base.height);
  assert.equal(ref.channels, 1);
  assert.equal(ref.patches.length, ref.numPatches * 256);
  assert.equal(ref.canvasWidth, ref.gridW * 16);
  assert.equal(ref.canvasHeight, ref.gridH * 16);
  assert.ok(ref.gridW > ref.gridH);

  // Dark-mode inverted image produces identical patches
  const inverted = Uint8ClampedArray.from(base.rgba, (v, i) => (i % 4 === 3 ? v : 255 - v));
  const invRes = preprocessV2Rgba(inverted, base.width, base.height);
  assert.equal(invRes.preprocessing.inverted, true);
  assert.deepEqual(invRes.patches, ref.patches);
});

test("interpolatePosGrid preserves identity on 16x16 and constant fields on arbitrary grids", () => {
  const dim = 8;
  const base = new Float32Array(16 * 16 * dim);
  for (let i = 0; i < 16 * 16; i += 1) {
    for (let d = 0; d < dim; d += 1) base[i * dim + d] = d + 1.5;
  }
  const same = interpolatePosGrid(base, 16, dim, 16, 16);
  assert.deepEqual(same, base);

  const wide = interpolatePosGrid(base, 16, dim, 3, 21);
  assert.equal(wide.length, 3 * 21 * dim);
  for (let i = 0; i < 3 * 21; i += 1) {
    for (let d = 0; d < dim; d += 1) {
      assert.ok(Math.abs(wide[i * dim + d] - (d + 1.5)) < 1e-5);
    }
  }
});

test("repairTypstFormula fixes unescaped inner-product commas inside frac without altering valid formulas", () => {
  const broken = "frac(| chevron.l f, phi_k chevron.r |^2, lambda_k)";
  const fixed = repairTypstFormula(broken);
  assert.equal(fixed.repaired, true);
  assert.equal(fixed.text, "frac(| chevron.l f comma phi_k chevron.r |^2, lambda_k)");
  assert.equal(checkVisualFormulaText(fixed.text).accepted, true);

  const valid = "frac(a + b, c) + chevron.l f, g chevron.r";
  const unchanged = repairTypstFormula(valid);
  assert.equal(unchanged.repaired, false);
  assert.equal(unchanged.text, valid);
});
