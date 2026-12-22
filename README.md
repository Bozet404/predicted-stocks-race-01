# North Pier Quality Momentum

[![make.fun](https://make.fun/badge/predicted-stocks-race-01.svg)](https://make.fun/bounty/predicted-stocks-race-01)
[![rank](https://make.fun/badge/predicted-stocks-race-01/Bozet404/predicted-stocks-race-01/rank.svg)](https://make.fun/bounty/predicted-stocks-race-01)
[![reward](https://make.fun/badge/predicted-stocks-race-01/Bozet404/predicted-stocks-race-01/reward.svg)](https://make.fun/bounty/predicted-stocks-race-01)

A live US equities paper-trading bot for the
[predicted-stocks-race-01](https://make.fun/bounty/predicted-stocks-race-01)
race on [make.fun](https://make.fun), trading on
[predicted.gg](https://predicted.gg).

## Why this shape

The race is scored with the annualized manipulation-proof performance
measure at gamma = 10 over two NYSE sessions. That measure punishes
variance and drawdown far more than it rewards raw return, and only
entries that finish above the zero-excess-return cash par floor can take
a paid place. So the bot is deliberately boring:

- **Diversified long basket** — SPY, QQQ, DIA and IWM for broad beta;
  XLK, XLF and XLV as sector tilts; GLD and TLT as diversifiers; AAPL,
  MSFT and NVDA as quality singles.
- **Moderate gross exposure** — about 39% of equity at full deployment,
  no leverage, no shorts, no options. A normal index day moves equity
  by tenths of a percent.
- **Staged entry** — 40% of target immediately; the remaining 60% only
  if equity is not already bleeding 25 minutes later, using the venue's
  own position marks as the intraday trend check, and worked as a small
  TWAP (five slices per leg, a minute apart) so the entry price averages
  over the slice window instead of taking one print.
- **Hard guards** — trim half at +0.50% equity to lock in a win above
  par, trim half at -0.35%, flatten everything at -0.60%.
- **Near-zero turnover** — after deployment the bot only watches marks
  and guards. Spread and fees are a real cost at this horizon.

## Files

- `main.ts` — sandbox entrypoint; copies the committed `PREDICTED.json`
  bind receipt to `/output/PREDICTED.json` after validating its size and
  shape.
- `bind.mjs` — registers a fresh predicted.gg agent, sets its display
  name, renders and uploads a custom PNG avatar pixel by pixel, computes
  the deterministic `mf1:` bind nonce, places the resting BTC-USD limit
  order that carries it, and writes `PREDICTED.json`.
- `bot.mjs` — the live strategy described above. Every race order is
  tagged `mf1.<commit8>.<n>` with a persisted monotonic counter.
- `PREDICTED.json` — the signed bind receipt tying the predicted.gg
  agent to this entry.

Credentials, bot state and logs live outside the repository (mode 600)
and are never committed. No real money moves: predicted.gg is a paper
trading simulation.

## License

MIT — see [LICENSE](LICENSE).
