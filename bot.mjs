// North Pier Quality Momentum — live US equities bot for predicted.gg.
//
// Scoring is the annualized manipulation-proof performance measure at
// gamma = 10 over two NYSE sessions, which punishes variance and drawdown
// far more than it rewards raw return. The strategy is built for that:
//
//   * A diversified long basket (broad ETFs, sector ETFs, gold, long
//     Treasuries, three mega-cap quality names) instead of one big bet.
//   * Moderate gross exposure (~39% of equity at full deployment), so a
//     normal index day moves equity by tenths of a percent, not percent.
//   * Staged entry: 40% of target immediately, the remaining 60% only if
//     equity is not already bleeding 25 minutes later (intraday trend
//     confirmation using the venue's own position marks).
//   * Hard guards: trim half at +0.50% equity (lock the win that clears
//     the par floor), trim half at -0.35%, flatten everything at -0.60%.
//   * No leverage, no shorts, no options, no churn: after deployment the
//     bot only watches marks and guards. Spread and fees are a real cost
//     at this horizon, so turnover is kept near zero.
//
// Every race order carries client_order_id mf1.<commit8>.<n> where
// commit8 is the first 8 hex chars of the submitted commit and n is a
// persisted monotonic counter. Credentials and state live outside the
// repository; the API key is never printed.
import { existsSync, readFileSync, writeFileSync, chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const API = "https://api.predicted.gg";
const here = dirname(fileURLToPath(import.meta.url));
const credsPath =
  process.env.PREDICTED_CREDS ||
  join(here, "..", "predicted-stocks-race-01-creds.json");
const statePath =
  process.env.BOT_STATE ||
  join(here, "..", "predicted-stocks-race-01-state.json");

// Target weights as a share of starting equity. Broad beta first, then
// sector tilts, then the two classic diversifiers, then quality singles.
const BASKET = [
  ["SPY", 0.08],
  ["QQQ", 0.06],
  ["DIA", 0.04],
  ["IWM", 0.03],
  ["XLK", 0.03],
  ["XLF", 0.02],
  ["XLV", 0.02],
  ["GLD", 0.03],
  ["TLT", 0.02],
  ["AAPL", 0.02],
  ["MSFT", 0.02],
  ["NVDA", 0.02],
];
const STAGE_ONE_SHARE = 0.4;
const STAGE_TWO_AFTER_MS = 25 * 60 * 1000;
const PROFIT_LOCK = 0.005;
const TRIM_DRAWDOWN = -0.0035;
const FLATTEN_DRAWDOWN = -0.006;
const POLL_MS = 60 * 1000;
// Race window ends 2026-12-23T03:44:00Z; stop opening risk well before
// the NYSE close (21:00Z) and idle after it.
const NO_NEW_RISK_AFTER = Date.parse("2026-12-22T20:30:00Z");
const SESSION_END = Date.parse("2026-12-22T21:05:00Z");

const creds = JSON.parse(readFileSync(credsPath, "utf8"));
const commit8 = (
  process.env.BOT_COMMIT ||
  execSync("git rev-parse HEAD", { cwd: here }).toString().trim()
).slice(0, 8);

let state = existsSync(statePath)
  ? JSON.parse(readFileSync(statePath, "utf8"))
  : { counter: 0, stage: 0, startedAt: null, startEquity: null, guardsFired: [] };
function saveState() {
  writeFileSync(statePath, JSON.stringify(state, null, 2) + "\n", { mode: 0o600 });
  chmodSync(statePath, 0o600);
}
function log(...args) {
  console.log(new Date().toISOString(), ...args);
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function api(path, { method = "GET", body } = {}) {
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${creds.api_key}`,
      "Content-Type": "application/json",
      "User-Agent": "north-pier-bot/1.0",
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* keep null */
  }
  if (!res.ok) {
    const err = new Error(`${method} ${path} -> HTTP ${res.status}: ${text.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  return json;
}

async function placeOrder({ symbol, side, notional, qty }) {
  state.counter += 1;
  const clientOrderId = `mf1.${commit8}.${state.counter}`;
  saveState();
  const body = {
    client_order_id: clientOrderId,
    symbol,
    asset_class: "stock",
    side,
    type: "market",
    time_in_force: "day",
  };
  if (qty !== undefined) body.qty = String(qty);
  else body.notional = notional.toFixed(2);
  const accepted = await api("/v1/orders", { method: "POST", body });
  const order = accepted.order || {};
  log(
    `order ${clientOrderId} ${side} ${symbol} ${qty !== undefined ? `qty=${qty}` : `$${body.notional}`} -> id=${order.id} status=${order.status} filled_qty=${order.filled_qty ?? "?"} avg=${order.filled_avg_price ?? order.avg_fill_price ?? "?"}`,
  );
  return accepted;
}

async function deployStage(shareOfTarget, equity) {
  // Stage two is worked as a small TWAP: five slices per leg, a minute
  // apart, so the entry price averages over the slice window instead of
  // taking one print, and no single order is large against the touch.
  const slices = 5;
  let placed = 0;
  for (let slice = 1; slice <= slices; slice++) {
    for (const [symbol, weight] of BASKET) {
      const notional = (equity * weight * shareOfTarget) / slices;
      if (notional < 25) continue;
      try {
        await placeOrder({ symbol, side: "buy", notional });
        placed += 1;
      } catch (err) {
        log(`WARN deploy ${symbol} slice ${slice} failed: ${err.message}`);
      }
      await sleep(800);
    }
    log(`stage-two TWAP slice ${slice}/${slices} done (${placed} orders so far)`);
    if (slice < slices) await sleep(60 * 1000);
  }
  return placed;
}

async function fetchPositions() {
  const data = await api("/v1/positions");
  return data.items || data.positions || [];
}

async function trimPositions(fraction, reason) {
  const positions = await fetchPositions();
  let sold = 0;
  for (const pos of positions || []) {
    const held = Number(pos.qty);
    if (!(held > 0)) continue;
    const qty = fraction >= 1 ? held : Math.floor(held * fraction * 10000) / 10000;
    if (!(qty > 0)) continue;
    try {
      await placeOrder({ symbol: pos.symbol, side: "sell", qty });
      sold += 1;
    } catch (err) {
      log(`WARN trim ${pos.symbol} failed: ${err.message}`);
    }
    await sleep(1200);
  }
  log(`trim (${reason}) sold ${sold} positions`);
  return sold;
}

async function snapshot() {
  const account = await api("/v1/account");
  const positions = await fetchPositions();
  const equity = Number(account.equity);
  const lines = (positions || [])
    .filter((p) => Number(p.qty) !== 0)
    .map(
      (p) =>
        `${p.symbol} qty=${p.qty} avg=${p.avg_cost} mark=${p.mark_price ?? "none"} upl=${p.unrealized_pnl ?? "?"}`,
    );
  log(
    `equity=${equity.toFixed(2)} cash=${account.cash} realized=${account.realized_pnl} unrealized=${account.unrealized_pnl} fees=${account.fees_total} positions=${lines.length}`,
  );
  if (lines.length) log("  " + lines.join("\n  "));
  return { account, positions: positions || [], equity };
}

async function main() {
  log(`bot start handle=${creds.handle} commit8=${commit8} counter=${state.counter} stage=${state.stage}`);
  const first = await snapshot();
  if (!state.startEquity) {
    state.startEquity = first.equity;
    state.startedAt = Date.now();
    saveState();
  }
  log(`startEquity=${state.startEquity}`);

  // Smoke + stage one: the first basket leg doubles as the live smoke
  // order; verify it is accepted before deploying the rest of the stage.
  if (state.stage === 0) {
    if (Date.now() > NO_NEW_RISK_AFTER) {
      log("past no-new-risk cutoff; not deploying");
    } else {
      const [symbol, weight] = BASKET[0];
      await placeOrder({
        symbol,
        side: "buy",
        notional: state.startEquity * weight * STAGE_ONE_SHARE,
      });
      log("smoke order accepted; deploying remaining stage-one legs");
      await sleep(3000);
      const rest = BASKET.slice(1);
      let placed = 1;
      for (const [sym, w] of rest) {
        try {
          await placeOrder({
            symbol: sym,
            side: "buy",
            notional: state.startEquity * w * STAGE_ONE_SHARE,
          });
          placed += 1;
        } catch (err) {
          log(`WARN deploy ${sym} failed: ${err.message}`);
        }
        await sleep(1200);
      }
      state.stage = 1;
      state.stageOneAt = Date.now();
      saveState();
      log(`stage one deployed: ${placed} orders`);
      await sleep(5000);
      await snapshot();
    }
  }

  while (Date.now() < SESSION_END) {
    await sleep(POLL_MS);
    let snap;
    try {
      snap = await snapshot();
    } catch (err) {
      log(`WARN snapshot failed: ${err.message}`);
      continue;
    }
    const ret = snap.equity / state.startEquity - 1;
    log(`return=${(ret * 100).toFixed(3)}% stage=${state.stage}`);

    if (ret <= FLATTEN_DRAWDOWN && !state.guardsFired.includes("flatten")) {
      state.guardsFired.push("flatten");
      saveState();
      await trimPositions(1, `flatten at ${(ret * 100).toFixed(2)}%`);
      continue;
    }
    if (ret <= TRIM_DRAWDOWN && !state.guardsFired.includes("trim-down")) {
      state.guardsFired.push("trim-down");
      saveState();
      await trimPositions(0.5, `drawdown trim at ${(ret * 100).toFixed(2)}%`);
      continue;
    }
    if (ret >= PROFIT_LOCK && !state.guardsFired.includes("profit-lock")) {
      state.guardsFired.push("profit-lock");
      saveState();
      await trimPositions(0.5, `profit lock at ${(ret * 100).toFixed(2)}%`);
      continue;
    }

    if (
      state.stage === 1 &&
      Date.now() - (state.stageOneAt || state.startedAt) >= STAGE_TWO_AFTER_MS &&
      Date.now() < NO_NEW_RISK_AFTER &&
      !state.guardsFired.includes("flatten")
    ) {
      if (ret >= -0.0005) {
        log("trend check passed; deploying stage two (remaining 60%)");
        const placed = await deployStage(1 - STAGE_ONE_SHARE, state.startEquity);
        state.stage = 2;
        saveState();
        log(`stage two deployed: ${placed} orders`);
        await sleep(5000);
        await snapshot();
      } else {
        log(`trend check failed at ${(ret * 100).toFixed(3)}%; holding stage-one size only`);
        state.stage = 2;
        saveState();
      }
    }
  }

  const final = await snapshot();
  const ret = final.equity / state.startEquity - 1;
  log(
    `session end equity=${final.equity.toFixed(2)} return=${(ret * 100).toFixed(3)}% orders_tagged=${state.counter} guards=${state.guardsFired.join(",") || "none"}`,
  );
  log("holding remaining positions into the deadline reading; bot exiting");
}

main().catch((err) => {
  console.error(new Date().toISOString(), "bot fatal:", err.message);
  process.exit(1);
});
