// Settled-launch rider for the Pump.fun 6h paper sprint.
//
// The hello handshake gives us 10 SOL of paper capital and the caps; every
// batch after that carries the slot's events, marks and fills, and we answer
// with orders. The edge this bot trades is launch sequencing, not momentum:
// a coin whose opening seconds settle into broad, honest buying (small
// creator buy, real reserve already built, creator not dumping, no single
// wallet dominating the early buys) tends to keep a bid for the next minute,
// while coins that open as one wallet's exit do not.
//
// Buy rule (all must hold, 2-10 slots after the CreateEvent):
//   - creator bought at most 1.5 SOL in the create slot
//   - real quote reserve already at least 1 SOL
//   - creator has not sold before our entry
//   - no single non-creator buyer holds over 80% of early buy SOL
// Stake is min(0.5 SOL, the harness cap of 1% of real reserve), one entry
// per coin ever, at most 5 open positions (the harness cap).
//
// Exit rule (first trigger wins): take profit +8%, stop loss -15%,
// trailing stop armed at +5% peak and trailing 10% below that peak,
// max hold 40 slots, or 600 slots with no trade on the curve (stale).
// The +8% take profit sits in the middle of a flat region on the dev
// window (+7% and +9% both earn less, +6% collapses): the settled-launch
// bid is a short pop, and holding out for +12% gives most of it back.
// Everything is a pure function of the batch stream: no clock, no random,
// no I/O, so two runs on the same data produce identical orders.

import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

const SOL = 1_000_000_000n;
const MIN_AGE_SLOTS = 2;
const MAX_AGE_SLOTS = 10;
const MAX_CREATOR_BUY = (3n * SOL) / 2n; // 1.5 SOL in the create slot
const MIN_REAL_RESERVE = SOL; // curve must already hold 1 SOL of real reserve
const MAX_BUYER_SHARE_BPS = 8000n; // one wallet over 80% of early buys = skip
const MAX_STAKE = SOL / 2n; // 0.5 SOL; the 1%-of-reserve cap usually binds first
const MIN_STAKE = SOL / 100n; // 0.01 SOL, the guardrail round-trip floor
const TAKE_PROFIT = 1.08;
const STOP_LOSS = 0.85;
const TRAIL_ARM = 1.05;
const TRAIL_GIVEBACK = 0.9;
const MAX_HOLD_SLOTS = 40;
const STALE_SLOTS = 600;
const BUY_SLIPPAGE_BPS = 2000;
const SELL_SLIPPAGE_BPS = 3000;

interface Launch {
  createdSlot: number;
  creator: string;
  creatorBuy: bigint;
  creatorSold: boolean;
  buyByWallet: Map<string, bigint>;
  totalBuy: bigint;
}

interface Held {
  entrySlot: number;
  peakRatio: number;
  sellSent: boolean;
}

const launches = new Map<string, Launch>();
const held = new Map<string, Held>();
const traded = new Set<string>();

function watchEvents(batch: Batch): void {
  for (const e of batch.events) {
    if (e.event === 'CreateEvent') {
      launches.set(e.mint, {
        createdSlot: e.slot,
        creator: e.user,
        creatorBuy: 0n,
        creatorSold: false,
        buyByWallet: new Map(),
        totalBuy: 0n,
      });
    } else if (e.event === 'TradeEvent') {
      const launch = launches.get(e.mint);
      if (!launch) continue;
      const amount = BigInt(e.quote_amount);
      if (e.is_buy) {
        launch.totalBuy += amount;
        launch.buyByWallet.set(e.user, (launch.buyByWallet.get(e.user) ?? 0n) + amount);
        if (e.user === launch.creator && e.slot === launch.createdSlot) {
          launch.creatorBuy += amount;
        }
      } else if (e.user === launch.creator && !traded.has(e.mint)) {
        launch.creatorSold = true;
      }
    }
  }
}

function launchIsClean(launch: Launch): boolean {
  if (launch.creatorBuy > MAX_CREATOR_BUY) return false;
  if (launch.creatorSold) return false;
  if (launch.totalBuy <= 0n) return false;
  for (const [wallet, bought] of launch.buyByWallet) {
    if (wallet === launch.creator) continue;
    if (bought * 10000n > launch.totalBuy * MAX_BUYER_SHARE_BPS) return false;
  }
  return true;
}

// Current curve value of the holding over what we paid for it (fees in cost).
function valueRatio(state: BotState, mint: string): number | null {
  const curve = state.curves.get(mint);
  const position = state.positions.get(mint);
  if (!curve || !position || curve.virtual_token_reserves <= 0n) return null;
  const value =
    (Number(position.token_amount) * Number(curve.virtual_quote_reserves)) /
    Number(curve.virtual_token_reserves);
  return value / Number(position.cost_lamports);
}

function exitOrders(state: BotState, batch: Batch): OrderInput[] {
  const orders: OrderInput[] = [];
  for (const [mint, position] of state.positions) {
    let h = held.get(mint);
    if (!h) {
      h = { entrySlot: batch.slot, peakRatio: 1, sellSent: false };
      held.set(mint, h);
    }
    if (h.sellSent) continue;
    const ratio = valueRatio(state, mint);
    if (ratio === null) continue;
    if (ratio > h.peakRatio) h.peakRatio = ratio;
    const curve = state.curves.get(mint);
    const stale = curve !== undefined && batch.slot - curve.reserves_slot >= STALE_SLOTS;
    const trailHit = h.peakRatio >= TRAIL_ARM && ratio <= h.peakRatio * TRAIL_GIVEBACK;
    if (
      ratio >= TAKE_PROFIT ||
      ratio <= STOP_LOSS ||
      trailHit ||
      batch.slot - h.entrySlot >= MAX_HOLD_SLOTS ||
      stale
    ) {
      h.sellSent = true;
      orders.push({
        side: 'sell',
        mint,
        token_amount: position.token_amount,
        max_slippage_bps: SELL_SLIPPAGE_BPS,
      });
    }
  }
  return orders;
}

function entryOrders(state: BotState, batch: Batch, slotsLeft: number): OrderInput[] {
  const orders: OrderInput[] = [];
  if (slotsLeft <= 0) return orders;
  const candidates: { mint: string; reserve: bigint }[] = [];
  for (const [mint, launch] of launches) {
    const age = batch.slot - launch.createdSlot;
    if (age < MIN_AGE_SLOTS || age > MAX_AGE_SLOTS) continue;
    if (traded.has(mint) || state.positions.has(mint)) continue;
    const curve = state.curves.get(mint);
    if (!curve || curve.complete) continue;
    if (curve.real_quote_reserves < MIN_REAL_RESERVE) continue;
    if (!launchIsClean(launch)) continue;
    candidates.push({ mint, reserve: curve.real_quote_reserves });
  }
  // Deepest reserve first: deterministic, and the cap lets us size up there.
  candidates.sort((a, b) => (a.reserve === b.reserve ? 0 : a.reserve > b.reserve ? -1 : 1));
  let free = state.freeCashLamports();
  for (const { mint } of candidates) {
    if (orders.length >= slotsLeft) break;
    const cap = state.maxBuyLamports(mint);
    const stake = cap < MAX_STAKE ? cap : MAX_STAKE;
    if (stake < MIN_STAKE || stake > free) continue;
    free -= stake;
    traded.add(mint);
    orders.push({ side: 'buy', mint, quote_lamports: stake, max_slippage_bps: BUY_SLIPPAGE_BPS });
  }
  return orders;
}

await runBot({
  onBatch(state: BotState, batch: Batch): OrderInput[] {
    watchEvents(batch);
    const sells = exitOrders(state, batch);
    const openAfterSells = state.committedPositionCount() - sells.length;
    const room = state.hello.caps.max_open_positions - openAfterSells;
    const buys = entryOrders(state, batch, room);
    // Forget launches too old to enter and not held, so the map stays small.
    for (const [mint, launch] of launches) {
      if (batch.slot - launch.createdSlot > MAX_AGE_SLOTS && !state.positions.has(mint)) {
        launches.delete(mint);
      }
    }
    return [...sells, ...buys].slice(0, state.hello.caps.max_orders_per_batch);
  },
});
