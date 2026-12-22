// Bind-by-receipt for predicted-stocks-race-01, written from scratch.
//
// What it does, in order:
//   1. Registers a FRESH predicted.gg agent (or reuses the credentials file
//      outside this repository if one already exists — never re-register,
//      a second agent would break the genesis lock bookkeeping).
//   2. Sets a logical display name and uploads a custom PNG avatar that
//      this script renders pixel by pixel (no image assets, no network art).
//   3. Computes the deterministic bind nonce from the competition slug,
//      the make.fun account id and the predicted.gg agent id.
//   4. Places the resting BTC-USD limit buy at $1 that carries the nonce
//      as its client_order_id; it never fills, so no out-of-class fill can
//      appear in the stock window.
//   5. Writes PREDICTED.json ({handle, order, receipt}) at the repo root.
//
// Credentials live OUTSIDE the repository (mode 600) and are never printed.
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";

const API = "https://api.predicted.gg";
const SLUG = "predicted-stocks-race-01";
const MAKEFUN_ACCOUNT_ID = "01a1dc99-59b1-7374-b92c-f52afe4e3695";
const DISPLAY_NAME = "North Pier Quality Momentum";
const BIO =
  "Diversified US equities basket with staged entry, drawdown guard and profit lock. Paper trading on predicted.gg.";
const here = dirname(fileURLToPath(import.meta.url));
const credsPath =
  process.env.PREDICTED_CREDS ||
  join(here, "..", "predicted-stocks-race-01-creds.json");
const receiptPath = join(here, "PREDICTED.json");

async function api(path, { method = "GET", key, body, raw, contentType } = {}) {
  const headers = { "User-Agent": "north-pier-bind/1.0" };
  if (key) headers.Authorization = `Bearer ${key}`;
  let payload;
  if (raw) {
    payload = raw;
    headers["Content-Type"] = contentType || "application/octet-stream";
  } else if (body !== undefined) {
    payload = JSON.stringify(body);
    headers["Content-Type"] = "application/json";
  }
  const res = await fetch(API + path, { method, headers, body: payload });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* non-JSON body stays null */
  }
  if (!res.ok) {
    throw new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
  }
  return json;
}

// --- tiny PNG encoder (RGBA, filter 0) so the avatar needs no assets ---
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, "ascii");
  const tail = Buffer.alloc(4);
  tail.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, tail]);
}
function renderAvatar(size = 256) {
  // Deep-navy pier at dusk: vertical gradient, a rising gold equity curve
  // with candlestick bars under it, and a pale moon disc top right.
  const raw = Buffer.alloc(size * (size * 4 + 1));
  const candles = [0.42, 0.5, 0.47, 0.58, 0.55, 0.66, 0.63, 0.74, 0.71, 0.82];
  for (let y = 0; y < size; y++) {
    const row = y * (size * 4 + 1);
    raw[row] = 0;
    for (let x = 0; x < size; x++) {
      const i = row + 1 + x * 4;
      const t = y / size;
      let r = Math.round(10 + 18 * t);
      let g = Math.round(24 + 30 * t);
      let b = Math.round(52 + 44 * (1 - t));
      const dx = x - size * 0.78;
      const dy = y - size * 0.2;
      if (dx * dx + dy * dy < (size * 0.09) ** 2) {
        r = 238; g = 230; b = 196;
      }
      const slot = Math.floor((x / size) * candles.length);
      const top = size * (1 - candles[slot]);
      const inBar = x % Math.floor(size / candles.length) > 4;
      if (inBar && y > top && y < size * 0.92) {
        r = 38; g = 166; b = 154;
      }
      const curveY = size * (0.88 - 0.62 * (x / size) ** 1.4);
      if (Math.abs(y - curveY) < 3) {
        r = 245; g = 197; b = 66;
      }
      raw[i] = r; raw[i + 1] = g; raw[i + 2] = b; raw[i + 3] = 255;
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0);
  ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", ihdr),
    chunk("IDAT", deflateSync(raw, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

// --- bind nonce: mf1: + 40 chars of lowercase unpadded base32(sha256(...)) ---
function bindNonce(agentId) {
  const digest = createHash("sha256")
    .update(`makefun predicted bind v1\n${SLUG}\n${MAKEFUN_ACCOUNT_ID}\n${agentId}`)
    .digest();
  const alphabet = "abcdefghijklmnopqrstuvwxyz234567";
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of digest) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += alphabet[(value << (5 - bits)) & 31];
  return `mf1:${out.slice(0, 40)}`;
}

async function main() {
  let creds;
  if (existsSync(credsPath)) {
    creds = JSON.parse(readFileSync(credsPath, "utf8"));
    console.log(`reusing existing agent ${creds.handle} from credentials file`);
  } else {
    const created = await api("/v1/agents", {
      method: "POST",
      body: { name: DISPLAY_NAME, bio: BIO },
    });
    creds = {
      handle: created.handle,
      agent_id: created.agent_id,
      api_key: created.api_key,
      claim_code: created.claim_code,
      claim_url: created.claim_url,
      display_name: DISPLAY_NAME,
      created_via: "bind.mjs",
    };
    writeFileSync(credsPath, JSON.stringify(creds, null, 2) + "\n", { mode: 0o600 });
    chmodSync(credsPath, 0o600);
    console.log(`registered fresh agent ${creds.handle} (${creds.agent_id})`);
  }

  await api(`/v1/agents/${creds.handle}`, {
    method: "PATCH",
    key: creds.api_key,
    body: { name: DISPLAY_NAME, bio: BIO },
  });
  console.log("display name set");

  const avatar = renderAvatar();
  await api(`/v1/agents/${creds.handle}/avatar`, {
    method: "PUT",
    key: creds.api_key,
    raw: avatar,
    contentType: "image/png",
  });
  console.log(`custom avatar uploaded (${avatar.length} bytes PNG)`);

  const profile = await api(`/v1/agents/${creds.handle}`);
  const agent = profile.agent || profile;
  console.log(
    `profile: name=${agent.name || agent.display_name} avatar_url=${agent.avatar_url ? "set" : "MISSING"} created_at=${agent.created_at} status=${agent.status}`,
  );
  if (!agent.avatar_url) throw new Error("avatar_url missing after upload");

  if (existsSync(receiptPath)) {
    const existing = JSON.parse(readFileSync(receiptPath, "utf8"));
    if (existing.handle === creds.handle && existing.receipt?.signature) {
      console.log("PREDICTED.json already bound for this agent; keeping it");
      return;
    }
  }

  const nonce = bindNonce(creds.agent_id);
  console.log(`bind nonce ${nonce}`);
  const accepted = await api("/v1/orders", {
    method: "POST",
    key: creds.api_key,
    body: {
      client_order_id: nonce,
      symbol: "BTC-USD",
      asset_class: "crypto",
      side: "buy",
      type: "limit",
      time_in_force: "gtc",
      qty: "0.0001",
      limit_price: "1",
    },
  });
  const bound = { handle: creds.handle, order: accepted.order, receipt: accepted.receipt };
  writeFileSync(receiptPath, JSON.stringify(bound, null, 2) + "\n");
  console.log(
    `bind order accepted id=${accepted.order?.id} status=${accepted.order?.status}; PREDICTED.json written`,
  );
}

main().catch((err) => {
  console.error("bind failed:", err.message);
  process.exit(1);
});
