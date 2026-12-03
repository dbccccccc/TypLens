import { protectLiterals } from "./formula-syntax.js";

export const VISUAL_OUTPUT_SCHEMA = "visual-formula-output-policy-v2";
export const VISUAL_CALLS = new Set((
  "acute arrow arrow.l arrow.r arrow.l.r attach bar bb bold breve cal cancel caron cases class " +
  "diaer dot dot.double dot.triple dot.quad floor ceil frac frak grave hat limits lr macron mat " +
  "mid norm op overbrace overbracket overline overshell root round sans serif sqrt stretch tilde " +
  "underbrace underbracket underline undershell upright vec abs binom accent " +
  "sin cos tan cot sec csc arcsin arccos arctan sinh cosh tanh coth sech csch " +
  "log ln exp min max lim limsup liminf sup inf det dim gcd lcm mod Pr arg ker hom deg " +
  "tr Tr Re Im div grad curl rank diag span supp sgn sign dif " +
  "italic mono display inline script sscript scripts " +
  "quad wide thin med thick in in.not subset subset.eq supset supset.eq " +
  "plus.minus minus.plus times dot.op ast.op star.op circle.small circle.tiny " +
  "partial nabla ell infinity dagger dagger.double bar.v bar.v.double chevron.l chevron.r " +
  "approx equiv prop tilde.op tilde.eq simeq cong forall exists and or not union sect perp parallel " +
  "CC RR NN ZZ QQ EE PP HH " +
  "alpha beta gamma delta epsilon epsilon.alt zeta eta theta theta.alt iota kappa lambda mu nu xi " +
  "pi pi.alt rho rho.alt sigma sigma.alt tau upsilon phi phi.alt chi psi omega " +
  "Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega"
).split(" "));

const LITERALS = ["#center", "#left", "#none", "#right"];

// Shared syntax & safety checks; this does not compile the formula or score correctness.
export function checkVisualFormulaText(text) {
  const reject = (reason) => ({ accepted: false, reason });
  if (typeof text !== "string" || !text.trim() || [...text].length > 8192) {
    return reject("empty-or-too-long");
  }
  let skeleton;
  try {
    ({ skeleton } = protectLiterals(text));
  } catch {
    return reject("invalid-literal");
  }
  for (const literal of new Set(skeleton.match(/#[A-Za-z][A-Za-z0-9_.-]*/g) ?? [])) {
    if (!LITERALS.includes(literal)) return reject("forbidden-code-literal");
    const key = literal === "#none" ? "delim" : "align";
    const pattern = new RegExp("\\b" + key + "\\s*:\\s*" + literal + "\\b", "g");
    if (!pattern.test(skeleton)) return reject("code-literal-context");
    skeleton = skeleton.replace(pattern, key + ": ");
  }
  // In Typst math mode ($ ... $), `{ ... }` are literal math set braces, not code blocks.
  // Executable code markers (`#`, `$`, `@`, backticks, comments) remain strictly forbidden.
  if (/[#$@`]/.test(skeleton) || ["//", "/*", "*/"].some((x) => skeleton.includes(x))) {
    return reject("code-marker");
  }
  const stack = [];
  const pairs = { ")": "(", "]": "[", "}": "{" };
  for (const c of skeleton) {
    if (c === "(" || c === "[" || c === "{") stack.push(c);
    else if (pairs[c] && stack.pop() !== pairs[c]) return reject("unbalanced-delimiters");
  }
  if (stack.length) return reject("unbalanced-delimiters");
  // In Typst math, function calls require NO whitespace between identifier and `(` (`foo(x)`).
  // `quad (x)` or `times (1 - x)` is a symbol followed by a parenthesized math group.
  // Calls also trigger right after `_`, digits, or `.` (`x_eval(...)`, `2eval(...)`, `2.eval(...)`),
  // while `-` is subtraction (`x-sin(y)` calls `sin`, not `x-sin`), so match from any non-letter
  // and stop at `-`.
  for (const m of skeleton.matchAll(/(?<![A-Za-z])([A-Za-z][A-Za-z0-9.]*)\(/g)) {
    if (m[1].length > 1 && !VISUAL_CALLS.has(m[1])) {
      return reject("unapproved-call:" + m[1]);
    }
  }
  return { accepted: true, reason: "policy-passed" };
}
