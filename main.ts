// Pump.fun 6h free paper replay bot: broad-flow momentum, tiny tickets.
//
// The economics first: on pump.fun's curve every round trip pays roughly
// 1.25% of curve fee each way plus a per-order priority fee, and most
// fresh coins go to zero. A bot that churns therefore bleeds by design.
// This one trades rarely and small. After the hello it watches each
// batch of events and only sends buy orders for a young coin that many
// distinct wallets are already pushing up together: strong net inflow
// over the last 90 seconds, a high buy share, no single whale carrying
// the flow, the creator not loading up ahead of a dump, and a price
// lift versus two minutes ago that says momentum without parabolia.
// One ticket per mint, ever; never more open positions than the caps
// in hello allow; exits are fast (take-profit, stop-loss, trailing
// stop off the peak, flow reversal, stale coin, plain time stop).
//
// Two extra sleeves sit beside the main signal. A graduation sleeve
// buys curves already most of the way to completion while broad inflow
// is still arriving, since the house closes the position when the
// curve completes. A guardrail probe accepts a weaker version of the
// signal at a smaller stake while the round-trip count is short of the
// house bar (round trips on at least 20 mints), loosening further when
// behind the pace that reaches the bar inside the 6h final window: a
// missed guardrail ranks below every bot that met it, which costs more
// than a few small probe tickets. A book-level brake shrinks stakes
// when marked equity slips and stops new entries entirely below a
// hard floor, so a bad window ends as a small loss, not a blow-up.
//
// Everything is deterministic: decisions read only the batch stream
// (slot times, events, marks, fills) -- no clock, no randomness.
// Amounts are reasoned about in SOL as plain numbers and converted to
// lamports only when an order is written.

import { runBot, type OrderInput } from './vendor/makefun-bot.ts';

const CFG = {
  // main entry window: young curve, still far from completion
  minAgeSec: 15,
  maxAgeSec: 600,
  minRealSol: 1.2,
  maxRealSol: 28,
  flowWindowSec: 90,
  minNetFlowSol: 0.6,
  minBuyVolSol: 1.0,
  minBuyShare: 0.7,
  minBuyers: 4,
  minRecentTrades: 7,
  maxWhaleShare: 0.55,
  maxCreatorShare: 0.15,
  minLift: 0.04, // price vs ~120s ago
  maxLift: 1.6,
  // graduation sleeve
  gradMinRealSol: 55,
  gradMaxRealSol: 80,
  gradMinNetFlowSol: 1.0,
  gradMinBuyers: 5,
  gradStakeSol: 0.06,
  // sizing: deliberately tiny -- on the dev window the per-trade edge
  // is thin and mostly eaten by fees, so bigger tickets mostly
  // multiply the fee bleed. Dev grades at 0.07/0.05/0.035 base stake
  // gave net PnL -0.056/-0.043/-0.039 SOL with the same 60 round
  // trips, so the smallest ticket that still clears the guardrail's
  // 0.01 SOL round-trip bar with room to spare is the one kept.
  baseStakeSol: 0.035,
  probeStakeSol: 0.02,
  maxStakeSol: 0.06,
  minStakeSol: 0.02,
  guardrailMints: 26, // aim a little past the house bar of 20
  // exits: fast beats clever here
  takeProfit: 0.12,
  stopLoss: -0.09,
  trailArm: 0.05,
  trailGiveBack: 0.05,
  maxHoldSec: 300,
  staleSec: 120,
  // book brake
  brakeEquitySol: 9.25,
  hardStopEquitySol: 8.6,
  cashCushionSol: 0.5,
  buySlippageBps: 600,
  sellSlippageBps: 1200,
};

interface Tick {
  t: number;
  sol: number; // signed: buy positive, sell negative
  user: string;
}

interface Coin {
  createdAt: number | null;
  firstSeenAt: number;
  lastTradeAt: number;
  flow: Tick[];
  marks: { t: number; price: number }[];
  creator: string | null;
  creatorBuySol: number;
  traded: boolean;
  complete: boolean;
}

interface Held {
  entryPrice: number;
  peakPrice: number;
  openedAt: number;
  selling: boolean;
}

const coins = new Map<string, Coin>();
const held = new Map<string, Held>();
const pendingBuy = new Set<string>();
let roundTrips = 0;
let nowSec = 0;
let firstBatchSec = 0;

function coinFor(mint: string, t: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      createdAt: null,
      firstSeenAt: t,
      lastTradeAt: t,
      flow: [],
      marks: [],
      creator: null,
      creatorBuySol: 0,
      traded: false,
      complete: false,
    };
    coins.set(mint, c);
  }
  return c;
}

// Curve price in SOL per token, scaled for readability; only ratios
// of prices are ever compared, so the scale is arbitrary.
function priceOf(virtualQuote: bigint, virtualToken: bigint): number {
  if (virtualToken === 0n) return 0;
  return (Number(virtualQuote) / Number(virtualToken)) * 1e6;
}

function prune(c: Coin): void {
  const flowCut = nowSec - CFG.flowWindowSec - 30;
  while (c.flow.length > 0 && c.flow[0].t < flowCut) c.flow.shift();
  const markCut = nowSec - 300;
  while (c.marks.length > 2 && c.marks[0].t < markCut) c.marks.shift();
}

interface Flow {
  net: number;
  buyVol: number;
  sellVol: number;
  buyers: number;
  trades: number;
  whaleShare: number;
  buyShare: number;
}

function flowOf(c: Coin): Flow {
  const cut = nowSec - CFG.flowWindowSec;
  let net = 0;
  let buyVol = 0;
  let sellVol = 0;
  let trades = 0;
  let biggestBuy = 0;
  const buyers = new Set<string>();
  for (const f of c.flow) {
    if (f.t < cut) continue;
    trades += 1;
    net += f.sol;
    if (f.sol > 0) {
      buyVol += f.sol;
      buyers.add(f.user);
      if (f.sol > biggestBuy) biggestBuy = f.sol;
    } else {
      sellVol += -f.sol;
    }
  }
  return {
    net,
    buyVol,
    sellVol,
    buyers: buyers.size,
    trades,
    whaleShare: buyVol > 0 ? biggestBuy / buyVol : 1,
    buyShare: buyVol / Math.max(buyVol + sellVol, 1e-9),
  };
}

// Price lift versus the mark closest to `agoSec` in the past.
function liftOf(c: Coin, price: number, agoSec: number): number | null {
  const target = nowSec - agoSec;
  let best: { t: number; price: number } | null = null;
  for (const m of c.marks) {
    if (m.t <= target && (best === null || m.t > best.t)) best = m;
  }
  if (!best || best.price <= 0) return null;
  return price / best.price - 1;
}

await runBot({
  onBatch(state, batch) {
    const orders: OrderInput[] = [];
    const touched = new Set<string>();

    // Learn from this batch first: orders decide on the same
    // information the replay just delivered for this slot.
    for (const e of batch.events) {
      const t = Number(e.timestamp);
      if (t > nowSec) nowSec = t;
      if (firstBatchSec === 0) firstBatchSec = t;
      const c = coinFor(e.mint, t);
      touched.add(e.mint);
      if (e.event === 'CreateEvent') {
        c.createdAt = t;
        c.creator = e.creator;
      } else if (e.event === 'CompleteEvent') {
        c.complete = true;
      } else {
        const sol = Number(BigInt(e.sol_amount)) / 1e9;
        c.flow.push({ t, sol: e.is_buy ? sol : -sol, user: e.user });
        if (e.is_buy && c.creator !== null && e.user === c.creator) c.creatorBuySol += sol;
        if (c.creator === null) c.creator = e.creator;
        c.lastTradeAt = t;
        const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
        const last = c.marks[c.marks.length - 1];
        if (!last || t - last.t >= 5) c.marks.push({ t, price });
        else last.price = price;
      }
      prune(c);
    }

    // Reconcile fills: a filled buy becomes a held position, a filled
    // sell closes one and counts toward the round-trip guardrail.
    for (const f of batch.fills) {
      if (f.status !== 'filled') {
        if (f.side === 'buy') pendingBuy.delete(f.mint);
        const h = held.get(f.mint);
        if (h && f.side === 'sell') h.selling = false;
        continue;
      }
      if (f.side === 'buy') {
        pendingBuy.delete(f.mint);
        const curve = state.curves.get(f.mint);
        const price = curve ? priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves) : 0;
        held.set(f.mint, { entryPrice: price, peakPrice: price, openedAt: nowSec, selling: false });
      } else if (held.delete(f.mint)) {
        roundTrips += 1;
      }
    }
    // Positions the harness closed itself (completion / flatten)
    // vanish from the account; drop our mirror of them too.
    for (const mint of [...held.keys()]) {
      if (!state.positions.has(mint) && !held.get(mint)?.selling) {
        held.delete(mint);
        roundTrips += 1;
      }
    }

    const txSol = Number(state.txFeeLamports()) / 1e9;
    let freeSol = Number(state.freeCashLamports()) / 1e9;

    // Mark the book (cash plus held tokens at curve price, haircut
    // for the sell fee) -- this only drives the drawdown brake.
    let equitySol = Number(state.cash) / 1e9;
    for (const [mint, pos] of state.positions) {
      const curve = state.curves.get(mint);
      if (!curve) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      equitySol += ((Number(pos.token_amount) * price) / 1e6 / 1e9) * 0.985;
    }

    // ---- exits first: freeing a slot matters more than a new entry ----
    for (const [mint, h] of held) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (h.selling) continue;
      const pos = state.positions.get(mint);
      const curve = state.curves.get(mint);
      const c = coins.get(mint);
      if (!pos || !curve || curve.complete) continue;
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      if (price > h.peakPrice) h.peakPrice = price;
      const ret = h.entryPrice > 0 ? price / h.entryPrice - 1 : 0;
      const peakRet = h.entryPrice > 0 ? h.peakPrice / h.entryPrice - 1 : 0;
      const age = nowSec - h.openedAt;
      const flow = c ? flowOf(c) : null;
      const flowTurned = flow !== null && age > 60 && flow.net < -0.35 && flow.sellVol > flow.buyVol;
      const stale = c !== undefined && nowSec - c.lastTradeAt > CFG.staleSec && age > CFG.staleSec;
      const shouldSell =
        ret >= CFG.takeProfit ||
        ret <= CFG.stopLoss ||
        (peakRet >= CFG.trailArm && price <= h.peakPrice * (1 - CFG.trailGiveBack)) ||
        age >= CFG.maxHoldSec ||
        flowTurned ||
        stale;
      if (shouldSell) {
        orders.push({
          side: 'sell',
          mint,
          token_amount: pos.token_amount,
          max_slippage_bps: CFG.sellSlippageBps,
        });
        h.selling = true;
        freeSol -= txSol;
      }
    }

    // ---- entries ----
    if (equitySol <= CFG.hardStopEquitySol) return orders;
    let slots = state.hello.caps.max_open_positions - state.committedPositionCount();
    const bookedMints = roundTrips + held.size + pendingBuy.size;
    const needGuardrail = bookedMints < CFG.guardrailMints;
    // The final window is 6 hours, so guardrail pace is judged on
    // that clock, not the longer dev window: behind the pace that
    // reaches the bar by hour 4.5, the probe signal loosens.
    const elapsedSec = firstBatchSec > 0 ? nowSec - firstBatchSec : 0;
    const paceTarget = CFG.guardrailMints * Math.min(elapsedSec / (4.5 * 3600), 1);
    const behindPace = needGuardrail && bookedMints < paceTarget;

    interface Candidate {
      mint: string;
      score: number;
      stakeSol: number;
    }
    const candidates: Candidate[] = [];
    for (const mint of touched) {
      const c = coins.get(mint);
      const curve = state.curves.get(mint);
      if (!c || !curve || c.complete || curve.complete || c.traded) continue;
      if (held.has(mint) || pendingBuy.has(mint) || state.positions.has(mint)) continue;
      const age = nowSec - (c.createdAt ?? c.firstSeenAt);
      const realSol = Number(curve.real_quote_reserves) / 1e9;
      const gradRange = realSol >= CFG.gradMinRealSol && realSol <= CFG.gradMaxRealSol;
      const maxAge = behindPace ? 1800 : CFG.maxAgeSec;
      if (!gradRange && c.createdAt !== null && (age < CFG.minAgeSec || age > maxAge)) continue;
      if (!gradRange && c.createdAt === null && age > maxAge) continue;
      const minReal = behindPace ? 0.8 : CFG.minRealSol;
      const maxReal = behindPace ? 45 : CFG.maxRealSol;
      if (!gradRange && (realSol < minReal || realSol > maxReal)) continue;

      const flow = flowOf(c);
      const creatorShare = c.creatorBuySol / Math.max(realSol, 0.01);
      const price = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
      const lift = liftOf(c, price, 120);

      const strong =
        flow.net >= CFG.minNetFlowSol &&
        flow.buyVol >= CFG.minBuyVolSol &&
        flow.buyShare >= CFG.minBuyShare &&
        flow.buyers >= CFG.minBuyers &&
        flow.trades >= CFG.minRecentTrades &&
        flow.whaleShare <= CFG.maxWhaleShare &&
        creatorShare <= CFG.maxCreatorShare &&
        lift !== null &&
        lift >= CFG.minLift &&
        lift <= CFG.maxLift;
      const probe =
        needGuardrail &&
        flow.net >= (behindPace ? 0.22 : CFG.minNetFlowSol * 0.6) &&
        flow.buyVol >= (behindPace ? 0.45 : CFG.minBuyVolSol * 0.65) &&
        flow.buyShare >= (behindPace ? 0.6 : 0.66) &&
        flow.buyers >= (behindPace ? 3 : 4) &&
        flow.trades >= (behindPace ? 5 : 7) &&
        flow.whaleShare <= 0.7 &&
        creatorShare <= 0.35 &&
        (lift === null ? behindPace : lift >= (behindPace ? -0.08 : 0.0) && lift <= CFG.maxLift);
      const graduation =
        gradRange &&
        flow.net >= CFG.gradMinNetFlowSol &&
        flow.buyers >= CFG.gradMinBuyers &&
        flow.buyShare >= 0.6 &&
        creatorShare <= 0.35;
      if (!strong && !probe && !graduation) continue;

      const capSol = Number(state.maxBuyLamports(mint)) / 1e9;
      let stake = graduation ? CFG.gradStakeSol : strong ? CFG.baseStakeSol : CFG.probeStakeSol;
      if (equitySol <= CFG.brakeEquitySol) stake *= 0.6;
      stake = Math.min(stake, CFG.maxStakeSol, capSol);
      if (stake < CFG.minStakeSol) continue;
      // Graduation candidates outrank the rest (their window closes
      // at completion); otherwise prefer clean net flow. Breadth
      // past a point is late, not strong, so buyers add no score.
      const score = (graduation ? 100 : 0) + flow.net - flow.sellVol + (lift ?? 0);
      candidates.push({ mint, score, stakeSol: stake });
    }
    candidates.sort((a, b) => b.score - a.score);

    for (const cand of candidates) {
      if (orders.length >= state.hello.caps.max_orders_per_batch) break;
      if (slots <= 0) break;
      if (freeSol < cand.stakeSol + txSol + CFG.cashCushionSol) break;
      const c = coins.get(cand.mint);
      if (!c) continue;
      c.traded = true;
      pendingBuy.add(cand.mint);
      orders.push({
        side: 'buy',
        mint: cand.mint,
        quote_lamports: BigInt(Math.floor(cand.stakeSol * 1e9)),
        max_slippage_bps: CFG.buySlippageBps,
      });
      freeSol -= cand.stakeSol + txSol;
      slots -= 1;
    }

    return orders;
  },
});
