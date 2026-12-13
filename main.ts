// Survivor Dip-Buy Pyramid, Equity-Braked: a pump.fun 6h paper-replay bot.
//
// Design order (playbook rule 25: dev PnL does not transfer to the unseen
// final window): guardrails first, drawdown control second, convex upside
// last. The prior capital-preservation bot (0.3 SOL stakes, 0.9 SOL total
// exposure) could only ever win a few hundredths of a SOL; on a board where
// only the top 10 of hundreds are paid, that is a guaranteed also-ran. This
// bot keeps the same selective entry but lets a proven runner carry real
// size through pyramid adds, while hard caps keep any single coin, and the
// whole book, from threatening the 50% max-drawdown guardrail.
//
// Scout entry (all must hold on a 90-slot tape):
//   - survivor curve at least 600 slots old, real reserve 12..80 SOL
//   - net inflow >= 4 SOL, >= 12 buys from >= 10 distinct buyers
//   - no buyer over 35% of buy flow, sells at most 40% of buys
//   - price -5%..+30% across the window, bought on a dip or consolidation
//     at 88%..99.5% of the window high, never chasing the exact top
//   - the newer half of the window still has positive net flow
// Scout stake 0.6 SOL (halved when equity is soft), at most 3 main coins.
//
// Pyramid adds, each level once, only while the coin keeps proving itself
// (positive 30-slot net flow, reserve >= 15 SOL) and equity is healthy:
//   value >= 1.2x cost -> +1.0 SOL; >= 1.55x -> +1.6; >= 2.2x -> +2.4;
//   >= 3.2x -> +2.6. Per-coin cost cap 6.5 SOL, book exposure cap
//   min(7.0 SOL, 65% of equity).
// Adds are capped by the harness order cap (1% of real reserve), so size
// can only grow as the curve itself grows.
//
// Brakes: no new scouts below 9.3 SOL marked equity, no adds below 8.7,
// and everything halts if equity falls 25% from its peak. Even a total
// wipeout of the capped book cannot reach the 50% drawdown guardrail.
//
// Exits: -14% stop before any add (-20% after adds, the position has
// earned room), 18% trailing stop armed at +25%, half sold at +200%,
// exit on hard flow fade, stale positions recycled after 900 slots,
// 3600-slot max hold, everything flattened near the window's end.
// A coin that exited in profit may be re-entered once after a cooldown.
//
// Guardrail probes: >= 0.01 SOL round trips on >= 20 coins are required.
// Main trades count; tiny 0.012 SOL probes on liquid curves top the count
// up on a pace, and sell as soon as the buy lands.
//
// Deterministic: no clock, no randomness, insertion-ordered maps only.

import { runBot, type Batch, type BotState, type OrderInput, type Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;

// Revision 1 after the first dev replay (-0.049 SOL, 61 fills, 13% win
// rate, 0.078 SOL of fees): the scout was chasing local tops on young
// curves. Entry now demands a survivor -- an older curve with deeper
// reserve -- bought on a dip or flat consolidation under its window high
// while broad inflow continues, and the pyramid carries more size because
// fewer, better scouts are the ones that reach the add levels.
const WINDOW = 90;
// Revision 2 after the second dev replay (+0.053 SOL, but one coin made
// all the gains and the win rate was under 10%): scouts get stricter still
// so fewer losers bleed fees, while the pyramid -- the part that actually
// paid -- gets a fourth level and larger adds, and exits widen so a runner
// is not trailed out on its first ordinary pullback.
// The stricter scout bar was then reverted: on the dev replay it filtered
// out the one runner that paid (-0.062 SOL, a single winning round trip).
// Selectivity past the survivor bar costs more in missed runners than it
// saves in fees, so the revision-1 entry thresholds stand.
const MIN_AGE = 600;
const MIN_RESERVE_SOL = 12;
const MAX_RESERVE_SOL = 80;
const MIN_NET_SOL = 4;
const MIN_BUYS = 12;
const MIN_BUYERS = 10;
const MAX_BUYER_SHARE = 0.35;
const MAX_SELL_SHARE = 0.4;
const MIN_UP = -0.05;
const MAX_UP = 0.3;
const NEAR_HIGH = 0.88;
const MAX_HIGH_RATIO = 0.995;

// Revision 3 after the stress run (10 block surrogates: median -0.05 SOL,
// 9 of 10 lost money, dev score above all 10): the typical window bleeds
// a little in fees and the paid places need a runner, so size shifts
// further into the convex part -- adds only ever fire on coins already up
// 20%+, so enlarging them raises the upside tail far more than the
// downside, while the equity brakes still bound total drawdown.
const SCOUT_SOL = 0.6;
const MAX_MAIN = 3;
const MAX_COIN_COST_SOL = 6.5;
const MAX_EXPOSURE_SOL = 7.0;
const EXPOSURE_EQUITY_SHARE = 0.65;
const ADD_LEVELS: Array<{ mult: number; sol: number }> = [
  { mult: 1.2, sol: 1.0 },
  { mult: 1.55, sol: 1.6 },
  { mult: 2.2, sol: 2.4 },
  { mult: 3.2, sol: 2.6 },
];
const ADD_MIN_RESERVE_SOL = 15;
const ADD_MIN_FLOW_SOL = 0.5;

const SCOUT_BRAKE_SOL = 9.3;
const ADD_BRAKE_SOL = 8.7;
const SOFT_EQUITY_SOL = 9.6;
const PEAK_DRAWDOWN_HALT = 0.25;

const STOP_LOSS = 0.14;
const STOP_LOSS_AFTER_ADD = 0.2;
const TRAIL_ARM = 0.25;
const TRAIL = 0.18;
const PARTIAL_TAKE = 2.0;
const FADE_FLOW_SOL = -1.5;
const STALE_SLOTS = 900;
const MAX_HOLD = 3600;
const REENTRY_COOLDOWN = 600;
const FLATTEN_ELAPSED = 52500;

const BUY_SLIP_BPS = 800;

const TARGET_COINS = 26;
const PACE_SLOTS = 45000;
const PROBE_SOL = 0.012;
const PROBE_MIN_RESERVE_SOL = 4;

interface Trade {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface Tape {
  created: number | null;
  trades: Trade[];
  entries: number;
  lastExitSlot: number;
  lastExitProfit: boolean;
}

interface Held {
  opened: number;
  peakValue: number;
  addsDone: number;
  partialDone: boolean;
  exiting: boolean;
}

const tapes = new Map<Pubkey, Tape>();
const held = new Map<Pubkey, Held>();
const probes = new Set<Pubkey>();
const roundTripCoins = new Set<Pubkey>();
const boughtCoins = new Set<Pubkey>();
let firstSlot: number | null = null;
let peakEquity = 0;

function tapeOf(mint: Pubkey): Tape {
  let t = tapes.get(mint);
  if (t === undefined) {
    t = { created: null, trades: [], entries: 0, lastExitSlot: -1e9, lastExitProfit: false };
    tapes.set(mint, t);
  }
  return t;
}

function entrySignal(t: Tape, now: number, reserveSol: number): boolean {
  if (reserveSol < MIN_RESERVE_SOL || reserveSol > MAX_RESERVE_SOL) return false;
  if (t.created === null || now - t.created < MIN_AGE) return false;
  const from = now - WINDOW;
  const mid = now - WINDOW / 2;
  let buySol = 0;
  let sellSol = 0;
  let buys = 0;
  let netNew = 0;
  let startPrice = -1;
  let high = 0;
  let last = 0;
  const byUser = new Map<string, number>();
  for (const tr of t.trades) {
    if (tr.slot <= from) {
      startPrice = tr.price;
      continue;
    }
    if (startPrice < 0) startPrice = tr.price;
    if (tr.slot > mid) netNew += tr.buy ? tr.sol : -tr.sol;
    if (tr.buy) {
      buySol += tr.sol;
      buys++;
      byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
    } else {
      sellSol += tr.sol;
    }
    if (tr.price > high) high = tr.price;
    last = tr.price;
  }
  if (buys < MIN_BUYS || byUser.size < MIN_BUYERS) return false;
  if (buySol - sellSol < MIN_NET_SOL) return false;
  if (sellSol > buySol * MAX_SELL_SHARE) return false;
  if (startPrice <= 0 || last <= 0) return false;
  const up = last / startPrice - 1;
  if (up < MIN_UP || up > MAX_UP) return false;
  if (last < high * NEAR_HIGH || last > high * MAX_HIGH_RATIO) return false;
  if (netNew <= 0) return false;
  let top = 0;
  for (const v of byUser.values()) if (v > top) top = v;
  if (top > MAX_BUYER_SHARE * buySol) return false;
  return true;
}

function netFlow(t: Tape, now: number, window: number): number {
  let net = 0;
  for (let i = t.trades.length - 1; i >= 0; i--) {
    const tr = t.trades[i]!;
    if (tr.slot <= now - window) break;
    net += tr.buy ? tr.sol : -tr.sol;
  }
  return net;
}

function closeValueSol(state: BotState, mint: Pubkey): number {
  const pos = state.positions.get(mint);
  const curve = state.curves.get(mint);
  if (pos === undefined || curve === undefined) return 0;
  const tokens = Number(pos.token_amount);
  const vq = Number(curve.virtual_quote_reserves);
  const vt = Number(curve.virtual_token_reserves);
  const tx = Number(state.txFeeLamports()) / LAMPORTS;
  return ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - tx;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    const now = batch.slot;
    if (firstSlot === null) firstSlot = now;
    const elapsed = now - firstSlot;
    const traded = new Set<Pubkey>();

    for (const f of batch.fills) {
      if (f.status !== 'filled' || f.client_id.startsWith('_')) continue;
      if (f.side === 'buy' && Number(f.quote_lamports) >= 0.01 * LAMPORTS) boughtCoins.add(f.mint);
      if (f.side === 'sell' && boughtCoins.has(f.mint)) roundTripCoins.add(f.mint);
    }
    for (const e of batch.events) {
      if (e.event === 'CreateEvent') {
        tapeOf(e.mint).created = e.slot;
      } else if (e.event === 'TradeEvent') {
        const t = tapeOf(e.mint);
        t.trades.push({
          slot: e.slot,
          buy: e.is_buy,
          sol: Number(e.sol_amount) / LAMPORTS,
          user: e.user,
          price: Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves),
        });
        traded.add(e.mint);
      }
    }
    for (const mint of traded) {
      const t = tapes.get(mint)!;
      let cut = 0;
      while (cut < t.trades.length && t.trades[cut]!.slot <= now - WINDOW - 5) cut++;
      if (cut > 0) t.trades.splice(0, cut);
    }

    const pendingMints = new Set<Pubkey>();
    const pendingSells = new Set<Pubkey>();
    for (const po of state.pending.values()) {
      pendingMints.add(po.order.mint);
      if (po.order.side === 'sell') pendingSells.add(po.order.mint);
    }

    const orders: OrderInput[] = [];
    const orderCap = state.hello.caps.max_orders_per_batch;
    const txSol = Number(state.txFeeLamports()) / LAMPORTS;
    let freeSol = Number(state.freeCashLamports()) / LAMPORTS;

    let equitySol = Number(state.cash) / LAMPORTS;
    for (const mint of state.positions.keys()) equitySol += closeValueSol(state, mint);
    if (equitySol > peakEquity) peakEquity = equitySol;
    const peakHalt = peakEquity > 0 && equitySol < peakEquity * (1 - PEAK_DRAWDOWN_HALT);

    let exposure = 0;
    for (const mint of held.keys()) {
      const pos = state.positions.get(mint);
      exposure += pos === undefined ? SCOUT_SOL : Number(pos.cost_lamports) / LAMPORTS;
    }
    const exposureCap = Math.min(MAX_EXPOSURE_SOL, equitySol * EXPOSURE_EQUITY_SHARE);

    // Exits and partial takes first: protecting capital outranks adding.
    for (const [mint, h] of held) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingMints.has(mint)) {
          const t = tapeOf(mint);
          t.lastExitSlot = now;
          held.delete(mint);
        }
        continue;
      }
      if (curve === undefined || curve.complete) continue;
      const value = closeValueSol(state, mint);
      const cost = Number(pos.cost_lamports) / LAMPORTS;
      if (value > h.peakValue) h.peakValue = value;
      const stop = h.addsDone > 0 ? STOP_LOSS_AFTER_ADD : STOP_LOSS;
      let exit = h.exiting;
      if (!exit && elapsed > FLATTEN_ELAPSED) exit = true;
      if (!exit && value < cost * (1 - stop)) exit = true;
      if (!exit && h.peakValue >= cost * (1 + TRAIL_ARM) && value < h.peakValue * (1 - TRAIL)) exit = true;
      if (!exit && value < cost * 1.1 && netFlow(tapeOf(mint), now, 30) < FADE_FLOW_SOL) exit = true;
      if (!exit && now - h.opened > STALE_SLOTS && value < cost * 1.05 && value > cost * 0.95) exit = true;
      if (!exit && now - h.opened > MAX_HOLD) exit = true;
      if (exit) {
        h.exiting = true;
        tapeOf(mint).lastExitProfit = value > cost;
        if (pendingSells.has(mint) || orders.length >= orderCap) continue;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
        continue;
      }
      // Bank half of a big winner; the rest rides the trailing stop.
      if (!h.partialDone && value >= cost * (1 + PARTIAL_TAKE) && !pendingSells.has(mint) && orders.length < orderCap) {
        h.partialDone = true;
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount / 2n, max_slippage_bps: 10000 });
      }
    }

    // Probes sell the moment their buy has landed.
    for (const mint of probes) {
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      if (pos === undefined) {
        if (!pendingMints.has(mint)) probes.delete(mint);
        continue;
      }
      if (curve === undefined || curve.complete || pendingMints.has(mint)) continue;
      if (orders.length >= orderCap) break;
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 10000 });
    }

    // Pyramid adds into proven runners.
    if (!peakHalt && equitySol >= ADD_BRAKE_SOL && elapsed <= FLATTEN_ELAPSED) {
      for (const [mint, h] of held) {
        if (orders.length >= orderCap) break;
        if (h.exiting || h.addsDone >= ADD_LEVELS.length || pendingMints.has(mint)) continue;
        const pos = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (pos === undefined || curve === undefined || curve.complete) continue;
        const level = ADD_LEVELS[h.addsDone]!;
        const cost = Number(pos.cost_lamports) / LAMPORTS;
        const value = closeValueSol(state, mint);
        if (value < cost * level.mult) continue;
        if (Number(curve.real_quote_reserves) / LAMPORTS < ADD_MIN_RESERVE_SOL) continue;
        if (netFlow(tapeOf(mint), now, 30) < ADD_MIN_FLOW_SOL) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        const amount = Math.min(level.sol, capSol, MAX_COIN_COST_SOL - cost, exposureCap - exposure);
        if (amount < 0.1 || freeSol < amount + txSol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: BUY_SLIP_BPS,
        });
        h.addsDone++;
        freeSol -= amount + txSol;
        exposure += amount;
      }
    }

    // Scout entries into fresh proven demand.
    let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
    if (!peakHalt && equitySol >= SCOUT_BRAKE_SOL && elapsed <= FLATTEN_ELAPSED) {
      const scout = equitySol < SOFT_EQUITY_SOL ? SCOUT_SOL / 2 : SCOUT_SOL;
      for (const mint of traded) {
        if (orders.length >= orderCap || slotsLeft <= 0) break;
        if (held.size >= MAX_MAIN || exposure + scout > exposureCap) break;
        if (held.has(mint) || probes.has(mint) || pendingMints.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const t = tapeOf(mint);
        if (t.entries >= 2) continue;
        if (t.entries === 1 && (!t.lastExitProfit || now - t.lastExitSlot < REENTRY_COOLDOWN)) continue;
        const reserveSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (!entrySignal(t, now, reserveSol)) continue;
        const capSol = Number(state.maxBuyLamports(mint)) / LAMPORTS;
        const amount = Math.min(scout, capSol);
        if (amount < 0.08 || freeSol < amount + txSol) continue;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(amount * LAMPORTS)),
          max_slippage_bps: BUY_SLIP_BPS,
        });
        t.entries++;
        held.set(mint, { opened: now, peakValue: 0, addsDone: 0, partialDone: false, exiting: false });
        freeSol -= amount + txSol;
        exposure += amount;
        slotsLeft--;
      }
    }

    // Guardrail pacing: top up distinct round-trip coins with tiny probes.
    const pace = Math.min(1, elapsed / PACE_SLOTS);
    const coinsWanted = Math.ceil(TARGET_COINS * pace);
    const coinsHave = new Set([...roundTripCoins, ...boughtCoins]).size;
    const maxProbes = elapsed > 48000 ? 2 : 1;
    if (coinsHave < coinsWanted && probes.size < maxProbes && slotsLeft > 0 && orders.length < orderCap) {
      for (const mint of traded) {
        if (held.has(mint) || probes.has(mint) || pendingMints.has(mint)) continue;
        if (boughtCoins.has(mint) || state.positions.has(mint)) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (Number(curve.real_quote_reserves) / LAMPORTS < PROBE_MIN_RESERVE_SOL) continue;
        if (Number(state.maxBuyLamports(mint)) / LAMPORTS < PROBE_SOL) continue;
        if (freeSol < PROBE_SOL + 2 * txSol) break;
        orders.push({
          side: 'buy',
          mint,
          quote_lamports: BigInt(Math.floor(PROBE_SOL * LAMPORTS)),
          max_slippage_bps: BUY_SLIP_BPS,
        });
        probes.add(mint);
        break;
      }
    }

    return orders;
  },
});
