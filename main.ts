// North Pier Quality Momentum — sandbox entrypoint.
// The grader mounts this repository at /bot and expects the bind receipt at
// /output/PREDICTED.json, byte-identical across two runs. Nothing else the
// sandbox program writes is scored, so this file does exactly one copy and
// refuses to invent a receipt when the committed file is missing.
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const candidates = ["/bot/PREDICTED.json", join(here, "PREDICTED.json")];
const source = candidates.find((path) => existsSync(path));

if (!source) {
  console.error("PREDICTED.json not found next to the entrypoint");
  process.exit(1);
}

// Fail loudly on a receipt the intake gate would reject anyway: the bind
// file must be valid UTF-8 JSON of at most 16,384 bytes holding a handle,
// an order and a signed receipt.
if (statSync(source).size > 16384) {
  console.error("PREDICTED.json exceeds the 16384 byte bind-file cap");
  process.exit(1);
}
const parsed = JSON.parse(readFileSync(source, "utf8"));
if (!parsed.handle || !parsed.order || !parsed.receipt?.signature) {
  console.error("PREDICTED.json is missing handle, order or receipt.signature");
  process.exit(1);
}

const outDir = existsSync("/output") || process.env.MAKEFUN_SANDBOX ? "/output" : join(here, "output");
mkdirSync(outDir, { recursive: true });
copyFileSync(source, join(outDir, "PREDICTED.json"));
console.log(`bind receipt copied from ${source} to ${join(outDir, "PREDICTED.json")}`);
