// Two-tier pullback bot v2 for the Pump.fun 6h Paper Sprint
// (u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81, harness
// pumpfun-replay/v2, template pumpfun-forward-6h, ranked by net_pnl).
//
// Why v2 exists: v1 traded only ~25 coins over the 24h dev window, which
// projects to roughly 6 coins in the 6h final window — under the 20-coin
// minimum bar, so it would rank below every guardrail-met entry no matter
// its PnL — and its stress median was -0.08 SOL. This version keeps v1's
// proven-runner pullback signal as the money tier but sizes it up and adds
// a minimum-stake breadth tier whose only job is clearing the coin bar at
// bounded cost:
//
// - Main tier: a runner aged 40-1800 slots, >= 15 real SOL in the curve,
//   >= 2.5x create price at a recent high set <= 40 slots ago, still
//   >= 1.8x now, pulled back 12-35% from that high, with buyers stepping
//   back in (>= 7 buys in the last 12 trades, >= 0.3 SOL net inflow, no
//   single sell >= 2 SOL, creator has not sold). Stake is 0.40 SOL capped
//   by the harness 1%-of-real-reserve order cap (so 0.15 SOL on a 15-SOL
//   curve, the full 0.40 once the curve holds 40 SOL). One buy per coin.
//   Exits: 34% out at +8% of cost, the rest rides to -6% stop, 60-slot
//   stall below +2%, 300-slot hard cap, -25% breakdown from the recent
//   high, or a creator sell.
// - Breadth tier: 0.01 SOL (the minimum round-trip size that counts toward
//   the bar) on looser pullbacks — age >= 20 slots, >= 6 real SOL, >= 1.1x
//   create price, 2-45% below a high set <= 160 slots ago, same buy-flow
//   test. Exits are a lottery shape: +30% take, -15% stop, 900-slot cap.
//   At most 32 breadth buys per run: once the bar is safely cleared the
//   tier stops spending. On the dev window split into 6h quarters this
//   tier held 25-37 distinct coins per quarter (mean 30) at a cost small
//   enough that the quarter-median PnL stayed positive in local replay.
//
// Deterministic: no clock, no environment, no randomness, insertion-order
// iteration only. A buy fills two slots after it is decided, so a position
// whose buy is still pending stays on the books; a sent sell is only
// forgotten once the holding is gone, and a failed sell is re-sent.

import { runBot } from './vendor/makefun-bot.ts';
import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

const LAMPORTS = 1_000_000_000;

const CFG = {
  lookbackSlots: 240,
  // main tier
  mainFreshHighSlots: 40,
  mainDipMin: 0.12,
  mainDipMax: 0.35,
  mainRunUpAtHigh: 2.5,
  mainRunUpNow: 1.8,
  mainMinRealSol: 15,
  mainMaxRealSol: 120,
  mainMinAgeSlots: 40,
  mainMaxAgeSlots: 1800,
  mainStakeSol: 0.4,
  mainMinStakeSol: 0.1,
  mainTakeProfit: 0.08,
  mainTakeFrac: 0.34,
  mainStopLoss: 0.06,
  mainStallSlots: 60,
  mainMaxHoldSlots: 300,
  mainBreakdownDrop: 0.25,
  // shared flow test
  flowWindow: 12,
  flowMinBuys: 7,
  flowMinNetSol: 0.3,
  flowMaxSellSol: 2,
  // breadth tier
  breadthStakeSol: 0.01,
  breadthCap: 32,
  breadthMinAgeSlots: 20,
  breadthMaxAgeSlots: 1800,
  breadthMinRealSol: 6,
  breadthRunUp: 1.1,
  breadthFreshHighSlots: 160,
  breadthDipMin: 0.02,
  breadthDipMax: 0.45,
  breadthTakeProfit: 0.3,
  breadthStopLoss: 0.15,
  breadthMaxHoldSlots: 900,
  // portfolio
  maxBuysPerBatch: 3,
  maxOpenPositions: 5,
  buySlippageBps: 2000,
};

interface Tick {
  slot: number;
  price: number;
}

interface FlowTrade {
  isBuy: boolean;
  sol: number;
}

interface Book {
  createdSlot: number | null;
  creator: string | null;
  createPrice: number | null;
  ticks: Tick[];
  flow: FlowTrade[];
  creatorSold: boolean;
  mainTried: boolean;
  breadthTried: boolean;
}

interface Live {
  tier: 'main' | 'breadth';
  openedSlot: number;
  tookPartial: boolean;
  selling: boolean;
}

function priceOf(virtualQuote: bigint, virtualTokens: bigint): number {
  const q = Number(virtualQuote);
  const t = Number(virtualTokens);
  if (q <= 0 || t <= 0) return 0;
  return q / t;
}

function makeBot(): Bot {
  const books = new Map<Pubkey, Book>();
  const live = new Map<Pubkey, Live>();
  let breadthBuys = 0;
  const keepTicks = CFG.lookbackSlots + 60;

  const bookFor = (mint: Pubkey): Book => {
    let book = books.get(mint);
    if (book === undefined) {
      book = {
        createdSlot: null,
        creator: null,
        createPrice: null,
        ticks: [],
        flow: [],
        creatorSold: false,
        mainTried: false,
        breadthTried: false,
      };
      books.set(mint, book);
    }
    return book;
  };

  const recentHigh = (book: Book, now: number): { high: number; highSlot: number } => {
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

  const flowIsBuying = (book: Book, capSingleSell: boolean): boolean => {
    const window = book.flow.slice(-CFG.flowWindow);
    if (window.length < CFG.flowWindow) return false;
    let buys = 0;
    let netSol = 0;
    for (const trade of window) {
      if (trade.isBuy) {
        buys += 1;
        netSol += trade.sol;
      } else {
        netSol -= trade.sol;
        if (capSingleSell && trade.sol >= CFG.flowMaxSellSol) return false;
      }
    }
    return buys >= CFG.flowMinBuys && netSol >= CFG.flowMinNetSol;
  };

  const dipFromHigh = (book: Book, now: number): { dip: number; high: number; highAge: number } => {
    const last = book.ticks[book.ticks.length - 1];
    const { high, highSlot } = recentHigh(book, now);
    if (last === undefined || high <= 0 || highSlot < 0) return { dip: -1, high: 0, highAge: -1 };
    return { dip: (high - last.price) / high, high, highAge: now - highSlot };
  };

  const mainSignal = (book: Book, now: number, realSol: number): boolean => {
    if (book.createdSlot === null || book.createPrice === null || book.createPrice <= 0) return false;
    if (book.mainTried || book.creatorSold) return false;
    const age = now - book.createdSlot;
    if (age < CFG.mainMinAgeSlots || age > CFG.mainMaxAgeSlots) return false;
    if (realSol < CFG.mainMinRealSol || realSol > CFG.mainMaxRealSol) return false;
    const last = book.ticks[book.ticks.length - 1];
    if (last === undefined || last.price < book.createPrice * CFG.mainRunUpNow) return false;
    const { dip, high, highAge } = dipFromHigh(book, now);
    if (high < book.createPrice * CFG.mainRunUpAtHigh) return false;
    if (highAge < 0 || highAge > CFG.mainFreshHighSlots) return false;
    if (dip < CFG.mainDipMin || dip > CFG.mainDipMax) return false;
    return flowIsBuying(book, true);
  };

  const breadthDone = (ratio: number, held: number, book: Book | undefined): boolean =>
    ratio >= 1 + CFG.breadthTakeProfit ||
    ratio <= 1 - CFG.breadthStopLoss ||
    held >= CFG.breadthMaxHoldSlots ||
    (book !== undefined && book.creatorSold);

  const mainSellAll = (ratio: number, held: number, px: number, book: Book | undefined, now: number): boolean => {
    if (book !== undefined && book.creatorSold) return true;
    if (ratio <= 1 - CFG.mainStopLoss) return true;
    if (held >= CFG.mainMaxHoldSlots) return true;
    if (held >= CFG.mainStallSlots && ratio < 1.02) return true;
    if (book !== undefined) {
      const { high } = recentHigh(book, now);
      if (high > 0 && px <= high * (1 - CFG.mainBreakdownDrop)) return true;
    }
    return false;
  };

  const breadthSignal = (book: Book, now: number, realSol: number): boolean => {
    if (breadthBuys >= CFG.breadthCap) return false;
    if (book.createdSlot === null || book.createPrice === null || book.createPrice <= 0) return false;
    if (book.mainTried || book.breadthTried || book.creatorSold) return false;
    const age = now - book.createdSlot;
    if (age < CFG.breadthMinAgeSlots || age > CFG.breadthMaxAgeSlots) return false;
    if (realSol < CFG.breadthMinRealSol) return false;
    const last = book.ticks[book.ticks.length - 1];
    if (last === undefined || last.price < book.createPrice * CFG.breadthRunUp) return false;
    const { dip, highAge } = dipFromHigh(book, now);
    if (highAge < 0 || highAge > CFG.breadthFreshHighSlots) return false;
    if (dip < CFG.breadthDipMin || dip > CFG.breadthDipMax) return false;
    return flowIsBuying(book, false);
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
          book.createPrice = priceOf(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
          moved.add(event.mint);
        } else if (event.event === 'TradeEvent') {
          const book = bookFor(event.mint);
          if (book.createdSlot === null) book.createdSlot = event.slot;
          if (book.creator === null) book.creator = event.creator;
          if (book.createPrice === null) {
            book.createPrice = priceOf(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves));
          }
          book.ticks.push({
            slot: event.slot,
            price: priceOf(BigInt(event.virtual_quote_reserves), BigInt(event.virtual_token_reserves)),
          });
          if (book.ticks.length > keepTicks) book.ticks.splice(0, book.ticks.length - keepTicks);
          book.flow.push({ isBuy: event.is_buy, sol: Number(BigInt(event.sol_amount)) / LAMPORTS });
          if (book.flow.length > 40) book.flow.splice(0, book.flow.length - 40);
          if (!event.is_buy && book.creator !== null && event.user === book.creator) book.creatorSold = true;
          moved.add(event.mint);
        } else if (event.event === 'CompleteEvent') {
          live.delete(event.mint);
        }
      }

      const pendingBuys = new Set<Pubkey>();
      const pendingSells = new Set<Pubkey>();
      for (const pending of state.pending.values()) {
        if (pending.order.side === 'buy') pendingBuys.add(pending.order.mint);
        else pendingSells.add(pending.order.mint);
      }

      // Exits first. Value ratio is gross token value over cost (fees in),
      // matching the local replay the parameters were measured with.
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
        const px = priceOf(curve.virtual_quote_reserves, curve.virtual_token_reserves);
        if (px <= 0 || holding.cost_lamports <= 0n) continue;
        const ratio = (Number(holding.token_amount) * px) / Number(holding.cost_lamports);
        const book = books.get(mint);
        const held = now - pos.openedSlot;
        if (pos.tier === 'breadth') {
          if (breadthDone(ratio, held, book)) {
            orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10000 });
            pos.selling = true;
          }
          continue;
        }
        if (mainSellAll(ratio, held, px, book, now)) {
          orders.push({ side: 'sell', mint, token_amount: holding.token_amount, max_slippage_bps: 10000 });
          pos.selling = true;
          continue;
        }
        if (!pos.tookPartial && ratio >= 1 + CFG.mainTakeProfit) {
          const part = (holding.token_amount * BigInt(Math.round(CFG.mainTakeFrac * 100))) / 100n;
          if (part > 0n) {
            orders.push({ side: 'sell', mint, token_amount: part, max_slippage_bps: 10000 });
            pos.tookPartial = true;
          }
        }
      }

      // Entries, main tier before breadth on any coin that qualifies for both.
      let buysSent = 0;
      for (const mint of moved) {
        if (buysSent >= CFG.maxBuysPerBatch) break;
        if (live.has(mint) || pendingBuys.has(mint)) continue;
        if (state.committedPositionCount() + buysSent >= CFG.maxOpenPositions) break;
        const book = books.get(mint);
        if (book === undefined) continue;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        const realSol = Number(curve.real_quote_reserves) / LAMPORTS;
        if (mainSignal(book, now, realSol)) {
          const cap = state.maxBuyLamports(mint);
          const want = BigInt(Math.round(CFG.mainStakeSol * LAMPORTS));
          const spend = cap < want ? cap : want;
          if (spend < BigInt(Math.round(CFG.mainMinStakeSol * LAMPORTS))) continue;
          if (state.freeCashLamports() < spend + state.txFeeLamports()) continue;
          orders.push({ side: 'buy', mint, quote_lamports: spend, max_slippage_bps: CFG.buySlippageBps });
          book.mainTried = true;
          live.set(mint, { tier: 'main', openedSlot: now, tookPartial: false, selling: false });
          buysSent += 1;
          continue;
        }
        if (breadthSignal(book, now, realSol)) {
          const spend = BigInt(Math.round(CFG.breadthStakeSol * LAMPORTS));
          if (state.maxBuyLamports(mint) < spend) continue;
          if (state.freeCashLamports() < spend + state.txFeeLamports()) continue;
          orders.push({ side: 'buy', mint, quote_lamports: spend, max_slippage_bps: CFG.buySlippageBps });
          book.breadthTried = true;
          breadthBuys += 1;
          live.set(mint, { tier: 'breadth', openedSlot: now, tookPartial: false, selling: false });
          buysSent += 1;
        }
      }
      return orders;
    },
  };
}

await runBot(makeBot());
