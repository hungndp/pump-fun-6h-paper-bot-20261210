// Deep-dip pullback scalp for the Pump.fun 6h Paper Sprint
// (u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81, harness
// pumpfun-replay/v2, template pumpfun-forward-6h, ranked by net_pnl).
//
// Strategy: buy a proven runner on a deep pullback off a FRESH high, with buy
// flow stepping back in — never a launch, never a dip that is still falling.
// The runner must have run >= 2.5x its create price at the recent high and
// still sit >= 1.8x now, with >= 15 real SOL in the curve. The high (240-slot
// window) must be <= 40 slots old and the price 12-35% below it; the last 12
// trades must show >= 7 buys, >= 0.3 SOL net inflow, no single sell >= 2 SOL,
// and the creator must not have sold. One 0.15 SOL buy per coin, no pyramid,
// no re-entry. Exits: half out at +8% of cost, the rest rides to a stop loss
// (-6%), a stall exit (60 slots held below +2%), a hard 300-slot cap, a
// breakdown exit (-25% below the recent high), or a creator-sell exit. A
// small-stake breadth tier (0.03 SOL, looser dip, quick flip) buys guardrail
// coins the main tier passes over. Deterministic: no clock, no randomness,
// insertion-order iteration only. See BUILD-NOTES.md for the measured numbers.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS_PER_SOL = 1_000_000_000;

// Tuned on the dev window with the kit's offline sim (research/ in the comp
// dir). The trailing stop is disabled on purpose: on this window every trail
// width measured worse than letting winners ride to the stall/hard/breakdown
// exits (trail 0.04 lost ~0.14 SOL vs trail off).
const CFG = {
  lookbackSlots: 240,
  freshHighSlots: 40,
  dipMin: 0.12,
  dipMax: 0.35,
  runUpAtHigh: 2.5,
  runUpNow: 1.8,
  minRealSol: 15,
  maxRealSol: 120,
  minAgeSlots: 40,
  maxAgeSlots: 1800,
  flowWindow: 12,
  flowMinBuys: 7,
  flowMinNetSol: 0.3,
  flowMaxSellSol: 2,
  stakeSol: 0.15,
  buySlippageBps: 2000,
  takeProfit1: 0.08,
  trailDrop: 10,
  trailArm: 10,
  stopLoss: 0.06,
  stallSlots: 60,
  maxHoldSlots: 300,
  breakdownDrop: 0.25,
  maxBuysPerBatch: 2,
  maxOpenPositions: 5,
  breadthStakeSol: 0.03,
  breadthDipMin: 0.12,
  breadthDipMax: 0.45,
  breadthMinRealSol: 12,
  breadthRunUp: 1.5,
  breadthTakeProfit: 0.05,
  breadthStopLoss: 0.06,
  breadthMaxHoldSlots: 90,
};

interface PriceTick {
  slot: number;
  price: number;
}

interface TapeTrade {
  slot: number;
  isBuy: boolean;
  sol: number;
  user: string;
}

interface CurveBook {
  createdSlot: number | null;
  creator: string | null;
  createPrice: number | null;
  ticks: PriceTick[];
  recentTrades: TapeTrade[];
  creatorSold: boolean;
  mainBuys: number;
  breadthBuys: number;
}

interface LivePosition {
  mint: Pubkey;
  openedSlot: number;
  buyPrice: number;
  peakRatio: number;
  tookHalf: boolean;
  selling: boolean;
  breadth: boolean;
}

function priceFromReserves(virtualQuote: bigint, virtualTokens: bigint): number {
  const q = Number(virtualQuote);
  const t = Number(virtualTokens);
  if (q <= 0 || t <= 0) return 0;
  return q / t;
}

function makeBot(): Bot {
  const books = new Map<Pubkey, CurveBook>();
  const live = new Map<Pubkey, LivePosition>();
  const maxTicksKept = CFG.lookbackSlots + 60;

  const bookFor = (mint: Pubkey): CurveBook => {
    const found = books.get(mint);
    if (found !== undefined) return found;
    const fresh: CurveBook = {
      createdSlot: null,
      creator: null,
      createPrice: null,
      ticks: [],
      recentTrades: [],
      creatorSold: false,
      mainBuys: 0,
      breadthBuys: 0,
    };
    books.set(mint, fresh);
    return fresh;
  };

  const highSince = (book: CurveBook, now: number): { high: number; highSlot: number } => {
    let high = 0;
    let highSlot = -1;
    for (const tick of book.ticks) {
      if (now - tick.slot > CFG.lookbackSlots) continue;
      if (tick.price > high) {
        high = tick.price;
        highSlot = tick.slot;
      }
    }
    return { high, highSlot };
  };

  const pendingSets = (state: BotState): { buys: Set<Pubkey>; sells: Set<Pubkey> } => {
    const buys = new Set<Pubkey>();
    const sells = new Set<Pubkey>();
    for (const pending of state.pending.values()) {
      if (pending.order.side === 'buy') buys.add(pending.order.mint);
      else sells.add(pending.order.mint);
    }
    return { buys, sells };
  };

  const breadthDone = (pos: LivePosition, ratio: number, heldSlots: number, book: CurveBook | undefined): boolean => {
    void pos;
    if (ratio >= 1 + CFG.breadthTakeProfit) return true;
    if (ratio <= 1 - CFG.breadthStopLoss) return true;
    if (heldSlots >= CFG.breadthMaxHoldSlots) return true;
    return book !== undefined && book.creatorSold;
  };

  const mainExitAll = (pos: LivePosition, ratio: number, heldSlots: number, px: number, book: CurveBook | undefined, now: number): boolean => {
    if (book !== undefined && book.creatorSold) return true;
    if (ratio <= 1 - CFG.stopLoss) return true;
    if (heldSlots >= CFG.maxHoldSlots) return true;
    if (heldSlots >= CFG.stallSlots && ratio < 1.02) return true;
    if (pos.peakRatio >= 1 + CFG.trailArm && ratio <= pos.peakRatio * (1 - CFG.trailDrop)) return true;
    if (book !== undefined) {
      const { high } = highSince(book, now);
      if (high > 0 && px <= high * (1 - CFG.breakdownDrop)) return true;
    }
    return false;
  };

  const flowIsBuying = (book: CurveBook): boolean => {
    const window = book.recentTrades.slice(-CFG.flowWindow);
    if (window.length < CFG.flowWindow) return false;
    let buys = 0;
    let netSol = 0;
    for (const trade of window) {
      if (trade.isBuy) {
        buys += 1;
        netSol += trade.sol;
      } else {
        netSol -= trade.sol;
        if (trade.sol >= CFG.flowMaxSellSol) return false;
      }
    }
    return buys >= CFG.flowMinBuys && netSol >= CFG.flowMinNetSol;
  };

  const mainEntry = (book: CurveBook, now: number, realSol: number): boolean => {
    if (book.createdSlot === null || book.createPrice === null || book.createPrice <= 0) return false;
    const age = now - book.createdSlot;
    if (age < CFG.minAgeSlots || age > CFG.maxAgeSlots) return false;
    if (realSol < CFG.minRealSol || realSol > CFG.maxRealSol) return false;
    if (book.creatorSold || book.mainBuys > 0) return false;
    const latest = book.ticks[book.ticks.length - 1];
    if (latest === undefined || latest.price < book.createPrice * CFG.runUpNow) return false;
    const { high, highSlot } = highSince(book, now);
    if (high <= 0 || highSlot < 0) return false;
    if (high < book.createPrice * CFG.runUpAtHigh) return false;
    if (now - highSlot > CFG.freshHighSlots) return false;
    const dip = (high - latest.price) / high;
    if (dip < CFG.dipMin || dip > CFG.dipMax) return false;
    return flowIsBuying(book);
  };

  const breadthEntry = (book: CurveBook, now: number, realSol: number): boolean => {
    if (CFG.breadthStakeSol <= 0) return false;
    if (book.createdSlot === null || book.createPrice === null || book.createPrice <= 0) return false;
    const age = now - book.createdSlot;
    if (age < CFG.minAgeSlots || age > CFG.maxAgeSlots) return false;
    if (realSol < CFG.breadthMinRealSol) return false;
    if (book.creatorSold || book.mainBuys > 0 || book.breadthBuys > 0) return false;
    const latest = book.ticks[book.ticks.length - 1];
    if (latest === undefined || latest.price < book.createPrice * CFG.breadthRunUp) return false;
    const { high, highSlot } = highSince(book, now);
    if (high <= 0 || highSlot < 0) return false;
    if (now - highSlot > CFG.freshHighSlots) return false;
    const dip = (high - latest.price) / high;
    if (dip < CFG.breadthDipMin || dip > CFG.breadthDipMax) return false;
    return flowIsBuying(book);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const orders: OrderInput[] = [];
      const moved = new Set<Pubkey>();

      for (const event of batch.events) {
        if (event.event === 'CreateEvent') {
          const book = bookFor(event.mint);
          book.createdSlot = event.slot;
          book.creator = event.creator;
          book.createPrice = priceFromReserves(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
          moved.add(event.mint);
        } else if (event.event === 'TradeEvent') {
          const book = bookFor(event.mint);
          if (book.createdSlot === null) book.createdSlot = event.slot;
          if (book.creator === null) book.creator = event.creator;
          if (book.createPrice === null) {
            book.createPrice = priceFromReserves(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
          }
          book.ticks.push({
            slot: event.slot,
            price: priceFromReserves(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves)),
          });
          if (book.ticks.length > maxTicksKept) book.ticks.splice(0, book.ticks.length - maxTicksKept);
          book.recentTrades.push({
            slot: event.slot,
            isBuy: event.is_buy,
            sol: Number(BigInt(event.sol_amount)) / LAMPORTS_PER_SOL,
            user: event.user,
          });
          if (book.recentTrades.length > 40) book.recentTrades.splice(0, book.recentTrades.length - 40);
          if (!event.is_buy && book.creator !== null && event.user === book.creator) book.creatorSold = true;
          moved.add(event.mint);
        } else if (event.event === 'CompleteEvent') {
          live.delete(event.mint);
        }
      }

      // A buy takes latency_slots to fill, so a position whose buy is still
      // pending must not be dropped as "no holding" — dropping it loses the
      // position entirely (it then sits invisible until complete/flatten
      // while blocking new entries through the committed-position cap). A
      // sent sell is only forgotten once the holding is gone; a failed sell
      // is re-sent on the next batch.
      const { buys: pendingBuys, sells: pendingSells } = pendingSets(state);

      for (const [mint, pos] of live) {
        const holding = state.positions.get(mint);
        if (holding === undefined || holding.token_amount === 0n) {
          if (!pendingBuys.has(mint)) live.delete(mint);
          continue;
        }
        if (pos.selling) {
          if (!pendingSells.has(mint)) {
            orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10000 });
          }
          continue;
        }
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const px = priceFromReserves(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (px <= 0 || pos.buyPrice <= 0) continue;
        const ratio = px / pos.buyPrice;
        if (ratio > pos.peakRatio) pos.peakRatio = ratio;
        const book = books.get(mint);
        const heldSlots = now - pos.openedSlot;
        if (pos.breadth) {
          if (breadthDone(pos, ratio, heldSlots, book)) {
            orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10000 });
            pos.selling = true;
          }
          continue;
        }
        if (mainExitAll(pos, ratio, heldSlots, px, book, now)) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10000 });
          pos.selling = true;
          continue;
        }
        if (!pos.tookHalf && ratio >= 1 + CFG.takeProfit1) {
          const half = holding.token_amount / 2n;
          if (half > 0n) {
            orders.push({ side: 'sell', mint, token_amount: half, max_slippage_bps: 10000 });
            pos.tookHalf = true;
          }
        }
      }

      let buysThisBatch = 0;
      for (const mint of moved) {
        if (buysThisBatch >= CFG.maxBuysPerBatch) break;
        if (live.has(mint)) continue;
        if (state.committedPositionCount() >= CFG.maxOpenPositions) break;
        const book = books.get(mint);
        if (book === undefined) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS_PER_SOL;
        const latest = book.ticks[book.ticks.length - 1];
        if (latest === undefined || latest.price <= 0) continue;
        if (mainEntry(book, now, realSol)) {
          const spend = BigInt(Math.round(CFG.stakeSol * LAMPORTS_PER_SOL));
          if (state.maxBuyLamports(mint) < spend) continue;
          if (state.freeCashLamports() < spend + state.txFeeLamports()) continue;
          orders.push({ side: 'buy', mint, quote_lamports: spend, max_slippage_bps: CFG.buySlippageBps });
          live.set(mint, {
            mint,
            openedSlot: now,
            buyPrice: latest.price,
            peakRatio: 1,
            tookHalf: false,
            selling: false,
            breadth: false,
          });
          book.mainBuys += 1;
          buysThisBatch += 1;
          continue;
        }
        if (breadthEntry(book, now, realSol)) {
          const spend = BigInt(Math.round(CFG.breadthStakeSol * LAMPORTS_PER_SOL));
          if (state.maxBuyLamports(mint) < spend) continue;
          if (state.freeCashLamports() < spend + state.txFeeLamports()) continue;
          orders.push({ side: 'buy', mint, quote_lamports: spend, max_slippage_bps: CFG.buySlippageBps });
          live.set(mint, {
            mint,
            openedSlot: now,
            buyPrice: latest.price,
            peakRatio: 1,
            tookHalf: false,
            selling: false,
            breadth: true,
          });
          book.breadthBuys += 1;
          buysThisBatch += 1;
        }
      }
      return orders;
    },
  };
}

await runBot(makeBot());
