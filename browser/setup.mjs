import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const includeOptional = process.argv.includes("--all");
const source = JSON.parse(await readFile(path.join(root, "model-source.json"), "utf8"));

async function matches(file, expected) {
  try {
    if ((await stat(file)).size !== expected.bytes) return false;
    const hash = createHash("sha256");
    for await (const chunk of createReadStream(file)) hash.update(chunk);
    return hash.digest("hex") === expected.sha256;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

function localCandidatePaths(name) {
  const candidates = [];
  if (source.local_model_dir && name === "token-bytes.json") {
    candidates.push(path.resolve(root, source.local_model_dir, "token-bytes.json"));
  }
  if (source.local_onnx_dir) {
    const onnxBase = path.resolve(root, source.local_onnx_dir);
    if (name === "encoder_pos_grid.f32") {
      candidates.push(path.join(onnxBase, "fp32", "encoder_pos_grid.f32"));
    } else if (name.startsWith("q8/")) {
      candidates.push(path.join(onnxBase, "int8", name.slice(3)));
    } else {
      candidates.push(path.join(onnxBase, name));
    }
  }
  return candidates;
}

async function prepareModelFile(name, expected) {
  const dest = path.join(root, "public/model", name);
  if (await matches(dest, expected)) return true;

  // Prefer verified local export artifacts when available (offline / dev workflow).
  for (const candidate of localCandidatePaths(name)) {
    if (await matches(candidate, expected)) {
      await mkdir(path.dirname(dest), { recursive: true });
      await copyFile(candidate, dest);
      return true;
    }
  }

  if (expected.optional && !includeOptional) return false;
  if (!source.base_url) {
    throw new Error(
      `Missing local model file public/model/${name} (${(expected.bytes / 1e6).toFixed(1)} MB) and no remote base_url is configured. See README.md for manual/offline setup.`,
    );
  }

  await mkdir(path.dirname(dest), { recursive: true });
  const partial = dest + ".download";
  console.log(`Downloading ${name} (${(expected.bytes / 1e6).toFixed(1)} MB)…`);
  try {
    const response = await fetch(new URL(expected.remote, source.base_url), {
      signal: AbortSignal.timeout(15 * 60 * 1000),
    });
    if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
    await pipeline(Readable.fromWeb(response.body), createWriteStream(partial));
    if (!await matches(partial, expected)) throw new Error("File size or SHA-256 mismatch");
    await rename(partial, dest);
    return true;
  } catch (error) {
    await rm(partial, { force: true });
    throw new Error(`Could not prepare ${name}: ${error.message}. Retry npm run setup. See README.md for manual/offline setup.`);
  }
}

try {
  for (const [name, expected] of Object.entries(source.runtime_files)) {
    const dest = path.join(root, "public/ort", name);
    if (await matches(dest, expected)) continue;
    const installed = path.join(root, "node_modules/onnxruntime-web/dist", name);
    if (!await matches(installed, expected)) {
      throw new Error(`ONNX Runtime Web ${source.runtime_version} is missing or differs from the pinned runtime. Run npm ci first.`);
    }
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(installed, dest);
  }
  for (const [name, expected] of Object.entries(source.files)) {
    await prepareModelFile(name, expected);
  }
  console.log(`${source.model} browser runtime and model files are ready. Images are never uploaded.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
