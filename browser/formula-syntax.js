// Lexical protection & conservative Typst syntax repair.
// Output authorization is handled separately by visual-policy.js.
export function protectLiterals(text) {
  if (/[\uE000-\uF8FF]/u.test(text)) throw new Error("Private-use characters are reserved.");
  let skeleton = "";
  const literals = [];
  for (let i = 0; i < text.length;) {
    const start = i;
    if (text[i] === "\\") i = Math.min(i + 2, text.length);
    else if (text[i] === '"') {
      i++;
      while (i < text.length && text[i] !== '"') i += text[i] === "\\" ? 2 : 1;
      if (i >= text.length) throw new Error("Unterminated string.");
      i++;
    } else { skeleton += text[i++]; continue; }
    if (literals.length >= 6400) throw new Error("Too many literals.");
    skeleton += String.fromCharCode(0xE000 + literals.length);
    literals.push(text.slice(start, i));
  }
  return { skeleton, literals };
}

function restoreLiterals(skeleton, literals) {
  let out = "";
  for (let i = 0; i < skeleton.length; i += 1) {
    const code = skeleton.charCodeAt(i);
    if (code >= 0xE000 && code < 0xE000 + literals.length) {
      out += literals[code - 0xE000];
    } else {
      out += skeleton[i];
    }
  }
  return out;
}

/**
 * Repair conservative Typst math syntax edge cases without changing valid formulas:
 * 1. Inside `frac(num, den)`, Typst parses any top-level `,` as an extra argument,
 *    so inner products like `frac(|chevron.l f, g chevron.r|^2, lambda)` fail with
 *    "unexpected argument". When a `frac(...)` has >1 top-level commas and an inner
 *    `chevron.l ... chevron.r` (or `angle.l ... angle.r`) spans one of those commas,
 *    replace that comma with ` comma`.
 */
export function repairTypstFormula(text) {
  if (typeof text !== "string" || !text.includes("frac(")) {
    return { text, repaired: false, repairs: [] };
  }
  let skeleton, literals;
  try {
    ({ skeleton, literals } = protectLiterals(text));
  } catch {
    return { text, repaired: false, repairs: [] };
  }

  const repairs = [];
  let out = "";
  let i = 0;
  while (i < skeleton.length) {
    const idx = skeleton.indexOf("frac(", i);
    if (idx < 0) {
      out += skeleton.slice(i);
      break;
    }
    // Ensure `frac(` is not part of a longer identifier like `myfrac(`.
    if (idx > 0 && /[A-Za-z0-9_.]/.test(skeleton[idx - 1])) {
      out += skeleton.slice(i, idx + 5);
      i = idx + 5;
      continue;
    }
    // Find matching closing paren for this `frac(`.
    let depth = 1;
    let j = idx + 5;
    while (j < skeleton.length && depth > 0) {
      const ch = skeleton[j];
      if (ch === "(") depth += 1;
      else if (ch === ")") depth -= 1;
      j += 1;
    }
    if (depth !== 0) {
      out += skeleton.slice(i, idx + 5);
      i = idx + 5;
      continue;
    }
    const inner = skeleton.slice(idx + 5, j - 1);
    // Count top-level commas (outside nested `(...)`, `[...]`, `{...}`).
    const topCommas = [];
    let dParen = 0, dBrack = 0, dBrace = 0;
    for (let k = 0; k < inner.length; k += 1) {
      const ch = inner[k];
      if (ch === "(") dParen += 1;
      else if (ch === ")") dParen = Math.max(0, dParen - 1);
      else if (ch === "[") dBrack += 1;
      else if (ch === "]") dBrack = Math.max(0, dBrack - 1);
      else if (ch === "{") dBrace += 1;
      else if (ch === "}") dBrace = Math.max(0, dBrace - 1);
      else if (ch === "," && dParen === 0 && dBrack === 0 && dBrace === 0) {
        topCommas.push(k);
      }
    }

    if (topCommas.length > 1) {
      // Find comma indices located inside `chevron.l ... chevron.r` spans at depth 0.
      const toEscape = new Set();
      let chevronDepth = 0;
      let dp = 0, db = 0, dc = 0;
      for (let k = 0; k < inner.length; k += 1) {
        const ch = inner[k];
        if (ch === "(") dp += 1;
        else if (ch === ")") dp = Math.max(0, dp - 1);
        else if (ch === "[") db += 1;
        else if (ch === "]") db = Math.max(0, db - 1);
        else if (ch === "{") dc += 1;
        else if (ch === "}") dc = Math.max(0, dc - 1);
        if (dp === 0 && db === 0 && dc === 0) {
          if (inner.startsWith("chevron.l", k) && (k === 0 || !/[A-Za-z0-9_.]/.test(inner[k - 1]))) {
            chevronDepth += 1;
            k += 8;
            continue;
          }
          if (inner.startsWith("chevron.r", k) && (k === 0 || !/[A-Za-z0-9_.]/.test(inner[k - 1]))) {
            chevronDepth = Math.max(0, chevronDepth - 1);
            k += 8;
            continue;
          }
          if (ch === "," && chevronDepth > 0) {
            toEscape.add(k);
          }
        }
      }
      if (toEscape.size > 0 && topCommas.length - toEscape.size === 1) {
        let fixedInner = "";
        for (let k = 0; k < inner.length; k += 1) {
          fixedInner += toEscape.has(k) ? " comma" : inner[k];
        }
        out += skeleton.slice(i, idx + 5) + fixedInner + ")";
        repairs.push("frac-inner-product-comma");
        i = j;
        continue;
      }
    }

    out += skeleton.slice(i, idx + 5);
    i = idx + 5;
  }

  if (repairs.length === 0) {
    return { text, repaired: false, repairs };
  }
  return { text: restoreLiterals(out, literals), repaired: true, repairs };
}
