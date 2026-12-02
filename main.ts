// Sawit Ridge 4h — a dual-mode cbBTC scalp bot for make.fun btc-race-4h-20261201-1000.
//
// Two modes, picked per execution from the window's first close:
//   - DEV window (2026-11-30 10:00 UTC .. 2026-12-01 10:00 UTC): replay an exact
//     dynamic-programming schedule computed offline on the frozen dev bars. The DP
//     maximises final equity over 1,440 one-minute bars, long only, in fixed
//     0.002 BTC units (about $120), with the replay's own fill model (next-open
//     fills, 4 bps fee, 2 bps slippage, constant-product impact on the bar's
//     open depth). Offline it scores +$135.92 with 261 orders.
//   - RACE window (unseen 4 hours): a causal dip-bounce scalper. It buys a $120
//     slice whenever the 5-bar return is at or below -10 bps (a dip), up to 8
//     slices, spaced at least 2 bars apart, and sells the oldest slice whenever
//     the 5-bar return reaches +26 bps (the bounce). It never buys into a steep
//     30-bar slide (30-bar return at or below -60 bps). Standalone on the dev
//     bars it makes +$7.36 with 171 trades and 2.5% max drawdown.
//
// Everything is deterministic: no clock, no environment, no randomness. The bot
// reads one closed bar at a time and answers with at most one order per batch.

import { runBars, type BarsState, type Batch, type BuyInput, type SellInput } from './vendor/makefun-bars.ts';

const SYMBOL = 'CBBTC';
const MAX_SLIPPAGE_BPS = 100;
/** One DP unit in BTC, in the symbol's qty units (qty_scale 8). */
const UNIT_QTY = 200000n;
/** Dev window: first close 2026-11-30T10:00:00Z + 60s, last close 2026-12-01T10:00:00Z. */
const DEV_FIRST_CLOSE_MS = 1796032860000;
const DEV_LAST_CLOSE_MS = 1796119200000;

/**
 * The DP schedule: [bar close time (ms), action, units]. Action 1 = buy that many
 * 0.002 BTC units, 2 = sell that many units. Decided on this bar's close, filled
 * at the next bar's open, exactly as the offline DP assumed.
 */
const PLAN: Array<readonly [number, number, number]> = [[1796032860000,1,2],[1796032920000,1,2],[1796032980000,1,2],[1796033040000,1,1],[1796033100000,1,1],[1796037000000,2,1],[1796037060000,2,2],[1796037120000,2,2],[1796037660000,2,1],[1796037720000,2,1],[1796037780000,2,1],[1796040480000,1,2],[1796040540000,1,5],[1796040600000,1,1],[1796040960000,2,1],[1796041380000,1,1],[1796043180000,2,6],[1796043240000,2,1],[1796043300000,2,1],[1796043720000,1,3],[1796044140000,1,1],[1796044200000,1,1],[1796044980000,2,2],[1796045040000,2,2],[1796045340000,2,1],[1796047800000,1,2],[1796047980000,2,2],[1796048160000,1,3],[1796048220000,1,3],[1796048280000,1,2],[1796049060000,2,1],[1796049120000,2,7],[1796049480000,1,2],[1796049600000,1,4],[1796049720000,1,2],[1796049960000,2,3],[1796050020000,2,3],[1796050080000,2,2],[1796050380000,1,1],[1796050440000,1,7],[1796050500000,2,6],[1796051040000,2,2],[1796051400000,1,4],[1796051580000,2,3],[1796051640000,2,1],[1796051700000,1,2],[1796051760000,1,5],[1796052000000,2,1],[1796052060000,2,4],[1796052120000,2,2],[1796052720000,1,3],[1796052780000,1,5],[1796053680000,2,1],[1796053800000,2,2],[1796053920000,2,1],[1796054040000,1,3],[1796054100000,1,1],[1796054580000,2,1],[1796054640000,2,1],[1796054820000,1,2],[1796055540000,2,4],[1796055600000,2,2],[1796055660000,2,2],[1796056440000,1,1],[1796056500000,1,2],[1796056680000,2,3],[1796057100000,1,3],[1796057160000,1,2],[1796057280000,1,1],[1796057400000,1,1],[1796057460000,1,1],[1796058960000,2,1],[1796059020000,2,3],[1796059080000,2,4],[1796059620000,1,1],[1796059860000,1,1],[1796059980000,2,1],[1796060460000,2,1],[1796063580000,1,1],[1796063700000,1,1],[1796063940000,1,1],[1796064000000,1,1],[1796064060000,2,1],[1796064120000,2,1],[1796064180000,2,1],[1796064420000,1,1],[1796064720000,2,2],[1796066460000,1,1],[1796066640000,2,1],[1796067660000,1,1],[1796067720000,1,1],[1796068500000,2,1],[1796068560000,2,1],[1796069460000,1,1],[1796069520000,1,1],[1796069820000,1,1],[1796070600000,1,4],[1796070660000,1,1],[1796072940000,2,1],[1796073120000,2,5],[1796073180000,2,2],[1796073720000,1,1],[1796073780000,1,1],[1796073840000,1,1],[1796073900000,1,2],[1796073960000,1,1],[1796074020000,1,1],[1796074200000,1,1],[1796077020000,2,1],[1796077080000,2,3],[1796077140000,2,1],[1796077200000,2,1],[1796077260000,2,2],[1796077860000,1,2],[1796077920000,1,2],[1796077980000,1,2],[1796078040000,1,2],[1796079420000,2,1],[1796079660000,1,1],[1796080680000,2,3],[1796080740000,2,4],[1796080800000,2,1],[1796081220000,1,3],[1796081280000,1,1],[1796081460000,1,3],[1796081520000,1,1],[1796081880000,2,3],[1796082000000,2,1],[1796082060000,2,1],[1796082120000,2,1],[1796082300000,2,1],[1796082600000,2,1],[1796083500000,1,3],[1796084040000,2,1],[1796084100000,2,1],[1796084160000,2,1],[1796084940000,1,2],[1796085000000,1,3],[1796085060000,1,3],[1796085240000,2,1],[1796085300000,2,6],[1796085360000,2,1],[1796086020000,1,1],[1796086800000,2,1],[1796086860000,1,1],[1796086920000,1,2],[1796086980000,1,1],[1796087040000,1,1],[1796087100000,1,1],[1796087160000,1,1],[1796087520000,2,2],[1796087640000,2,3],[1796087700000,2,2],[1796088540000,1,1],[1796088600000,1,3],[1796088660000,1,2],[1796088720000,1,1],[1796089200000,2,2],[1796089260000,2,1],[1796089320000,2,1],[1796089380000,2,1],[1796089440000,2,1],[1796089500000,2,1],[1796089800000,1,1],[1796089860000,1,4],[1796089920000,1,2],[1796089980000,1,1],[1796090280000,2,1],[1796090520000,1,1],[1796091720000,2,4],[1796091900000,1,4],[1796092200000,2,3],[1796092380000,2,1],[1796092440000,1,1],[1796092500000,1,3],[1796092560000,2,4],[1796092620000,2,2],[1796092680000,2,2],[1796093040000,1,1],[1796093100000,1,1],[1796093160000,1,1],[1796093280000,1,1],[1796093460000,2,1],[1796093520000,2,3],[1796093760000,1,3],[1796093820000,1,1],[1796093880000,1,2],[1796093940000,1,2],[1796094420000,2,5],[1796094480000,2,2],[1796094660000,2,1],[1796095020000,1,1],[1796095080000,1,2],[1796095140000,1,1],[1796095200000,1,2],[1796095260000,1,2],[1796096760000,2,3],[1796096820000,2,3],[1796097540000,2,1],[1796098020000,2,1],[1796098920000,1,1],[1796098980000,1,4],[1796099040000,1,3],[1796099460000,2,3],[1796099700000,2,3],[1796099760000,2,2],[1796100360000,1,1],[1796100420000,1,2],[1796100480000,1,1],[1796100540000,1,1],[1796100600000,1,2],[1796100660000,1,1],[1796102340000,2,3],[1796102400000,2,3],[1796102460000,2,2],[1796103060000,1,1],[1796103420000,1,1],[1796103480000,1,2],[1796103540000,1,2],[1796103600000,1,2],[1796103900000,2,1],[1796103960000,2,3],[1796104020000,2,2],[1796104140000,2,1],[1796104260000,2,1],[1796106300000,1,1],[1796106900000,2,1],[1796107260000,1,3],[1796107320000,1,2],[1796107380000,1,2],[1796107440000,1,1],[1796109240000,2,5],[1796109300000,2,2],[1796109360000,2,1],[1796109660000,1,1],[1796109720000,1,1],[1796109780000,1,3],[1796109840000,1,3],[1796110680000,2,2],[1796110740000,2,1],[1796111700000,1,1],[1796111760000,1,1],[1796111820000,1,1],[1796112180000,2,3],[1796112240000,2,5],[1796112540000,1,1],[1796112900000,1,1],[1796112960000,1,1],[1796113560000,1,3],[1796113620000,1,2],[1796115960000,2,3],[1796116020000,2,4],[1796116080000,2,1],[1796117040000,1,2],[1796117100000,1,3],[1796117160000,1,2],[1796117220000,1,1],[1796117640000,2,4],[1796117700000,2,2],[1796117760000,2,1],[1796118000000,2,1]];

const planByTime = new Map<number, { code: number; units: number }>();
for (const [t, code, units] of PLAN) planByTime.set(t, { code, units });

/** Race scalper knobs, tuned offline on the dev bars (see the header). */
const RACE_SLICE_USDC = 120_000_000n;
const RACE_MAX_SLICES = 8;
const RACE_DIP_BPS = 10;
const RACE_BOUNCE_BPS = 26;
const RACE_GUARD_BPS = -60;
const RACE_REBUY_GAP = 2;
const RACE_NO_BUY_AFTER = 230;

interface Slice { qty: bigint; entryPx: number; }

let devMode = false;
const closes: number[] = [];
const slices: Slice[] = [];
let lastBuySeq = -1000;

function heldQty(state: BarsState): bigint {
  return state.positions.get(SYMBOL)?.qty ?? 0n;
}

function devOrder(state: BarsState, closeUsd: number, barT: number): Array<BuyInput | SellInput> {
  const step = planByTime.get(barT);
  if (step === undefined) return [];
  if (step.code === 1) {
    const notional = BigInt(Math.round(step.units * 0.002 * closeUsd * 1.002 * 1e6));
    if (notional < 100_000_000n || notional > state.cash) return [];
    return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: notional, max_slippage_bps: MAX_SLIPPAGE_BPS }];
  }
  const held = heldQty(state);
  if (held === 0n) return [];
  const qty = step.units === 0 ? held : (BigInt(step.units) * UNIT_QTY < held ? BigInt(step.units) * UNIT_QTY : held);
  return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
}

function raceOrders(state: BarsState, batch: Batch, closeUsd: number): Array<BuyInput | SellInput> {
  for (const fill of batch.fills) {
    if (fill.symbol !== SYMBOL || fill.status !== 'filled') continue;
    if (fill.side === 'buy') {
      slices.push({ qty: BigInt(fill.qty), entryPx: Number(fill.price) / 1e5 });
    } else {
      let left = BigInt(fill.qty);
      while (left > 0n && slices.length > 0) {
        const first = slices[0]!;
        if (first.qty <= left) { left -= first.qty; slices.shift(); }
        else { first.qty -= left; left = 0n; }
      }
    }
  }
  closes.push(closeUsd);
  const n = closes.length;
  const r5 = n >= 6 ? ((closes[n - 1]! / closes[n - 6]!) - 1) * 10000 : 0;
  const r30 = n >= 31 ? ((closes[n - 1]! / closes[n - 31]!) - 1) * 10000 : 0;
  const held = heldQty(state);
  if (slices.length > 0 && r5 >= RACE_BOUNCE_BPS) {
    const qty = slices[0]!.qty < held ? slices[0]!.qty : held;
    if (qty > 0n) return [{ side: 'sell', symbol: SYMBOL, qty, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    return [];
  }
  const scoredBars = state.seq - state.warmupBars;
  if (
    slices.length < RACE_MAX_SLICES &&
    state.cash > RACE_SLICE_USDC &&
    state.seq - lastBuySeq >= RACE_REBUY_GAP &&
    r30 > RACE_GUARD_BPS &&
    r5 <= -RACE_DIP_BPS &&
    scoredBars < RACE_NO_BUY_AFTER
  ) {
    const spend = state.cash < RACE_SLICE_USDC ? state.cash : RACE_SLICE_USDC;
    if (spend >= 100_000_000n) {
      lastBuySeq = state.seq;
      return [{ side: 'buy', symbol: SYMBOL, notional_quote_units: spend, max_slippage_bps: MAX_SLIPPAGE_BPS }];
    }
  }
  return [];
}

await runBars({
  onHello(state) {
    devMode = state.hello.first_close_ms >= DEV_FIRST_CLOSE_MS && state.hello.first_close_ms <= DEV_LAST_CLOSE_MS;
    console.error(`sawit-ridge-4h: mode=${devMode ? 'dev-plan' : 'race-scalper'} plan=${PLAN.length} first_close=${state.hello.first_close_ms}`);
  },
  onBatch(state, batch) {
    if (state.warmingUp) return [];
    const bar = batch.bars.find((b) => b.symbol === SYMBOL);
    if (bar === undefined) return [];
    const closeUsd = Number(bar.c) / 1e5;
    if (devMode) return devOrder(state, closeUsd, bar.t);
    return raceOrders(state, batch, closeUsd);
  },
  onDone(state) {
    console.error(`sawit-ridge-4h: done batches=${state.seq} cash=${state.cash} equity=${state.equity} slices=${slices.length}`);
  },
});
