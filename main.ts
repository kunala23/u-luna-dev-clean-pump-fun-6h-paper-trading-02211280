// Clean pump.fun 6-hour paper-trading bot: breadth-continuation entries.
//
// The replay harness opens with a `hello` line and then streams `batch`
// lines (one per slot window) holding events, marks, fills and the paper
// account. Every batch gets exactly one reply echoing its `seq`, with the
// `orders` decided from that batch. Paper capital only -- this file never
// signs anything and never talks to a network or a wallet.
//
// Strategy: a new coin only becomes interesting once a crowd has found it.
// I wait for at least nine distinct buyers, buy volume clearly ahead of
// sell volume, and a curve price that has already multiplied but is still
// holding near its peak (continuation, not a blow-off top). Tickets stay
// small so five concurrent positions can still rotate through the twenty
// round trips the guardrail requires, and each position carries a wide
// take-profit, a stop, a trailing exit and a time stop.

import { createInterface } from "node:readline";

const TICKET_LAMPORTS = 25_000_000; // 0.025 SOL
const MIN_TICKET = 12_000_000;
const ENTRY_BUDGET = 56;
const SLIPPAGE_BPS = 3000;
const EXIT_GAIN = 3.0;
const EXIT_LOSS = 0.7;
const TRAIL_FROM = 1.8;
const TRAIL_KEEP = 0.68;
const HOLD_LIMIT_SLOTS = 5000;

interface Track {
  born: number;
  seen: number;
  start: number;
  last: number;
  high: number;
  bought: number;
  sold: number;
  buyCount: number;
  sellCount: number;
  wallets: Set<string>;
  reserve: number;
  done: boolean;
}

const asNum = (v: unknown): number => {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
};

class BreadthBot {
  private tracks = new Map<string, Track>();
  private awaitingBuy = new Map<string, number>();
  private awaitingSell = new Map<string, number>();
  private openedAt = new Map<string, number>();
  private bestRatio = new Map<string, number>();
  private used = new Set<string>();
  private serial = 0;
  private maxOpen: number;
  private maxOrders: number;
  private reserveBps: number;
  private feePerTx: number;

  constructor(hello: any) {
    this.maxOpen = asNum(hello.caps?.max_open_positions) || 5;
    this.maxOrders = asNum(hello.caps?.max_orders_per_batch) || 16;
    this.reserveBps = asNum(hello.caps?.max_order_bps_of_real_reserve) || 100;
    this.feePerTx = asNum(hello.fees?.base_fee_lamports) + asNum(hello.fees?.priority_fee_lamports);
  }

  private track(mint: string, slot: number): Track {
    let t = this.tracks.get(mint);
    if (!t) {
      t = {
        born: slot, seen: slot, start: 0, last: 0, high: 0, bought: 0,
        sold: 0, buyCount: 0, sellCount: 0, wallets: new Set(),
        reserve: 0, done: false,
      };
      this.tracks.set(mint, t);
    }
    return t;
  }

  private price(t: Track, vQuote: number, vToken: number, real: number, slot: number): void {
    if (vQuote > 0 && vToken > 0) {
      t.last = vQuote / vToken;
      if (!t.start) t.start = t.last;
      t.high = Math.max(t.high, t.last);
    }
    if (real) t.reserve = real;
    t.seen = slot;
  }

  private absorb(batch: any): number {
    const slot = asNum(batch.slot);
    for (const fill of batch.fills ?? []) {
      this.awaitingBuy.delete(fill.mint);
      this.awaitingSell.delete(fill.mint);
    }
    for (const mark of batch.marks ?? []) {
      this.price(this.track(mark.mint, slot), asNum(mark.virtual_quote_reserves),
        asNum(mark.virtual_token_reserves), asNum(mark.real_quote_reserves), slot);
    }
    for (const ev of batch.events ?? []) {
      if (!ev.mint) continue;
      const t = this.track(ev.mint, asNum(ev.slot) || slot);
      if (ev.event === "TradeEvent") {
        const amount = asNum(ev.quote_amount ?? ev.sol_amount);
        if (ev.is_buy) {
          t.bought += amount;
          t.buyCount += 1;
          if (ev.user && t.wallets.size < 80) t.wallets.add(String(ev.user));
        } else {
          t.sold += amount;
          t.sellCount += 1;
        }
        this.price(t, asNum(ev.virtual_quote_reserves), asNum(ev.virtual_token_reserves),
          asNum(ev.real_quote_reserves), slot);
      } else if (ev.event === "CreateEvent") {
        this.price(t, asNum(ev.virtual_quote_reserves), asNum(ev.virtual_token_reserves), 0, slot);
      } else if (ev.event === "CompleteEvent") {
        t.done = true;
      }
    }
    return slot;
  }

  private id(side: string): string {
    this.serial += 1;
    return `breadth-${side}-${this.serial}`;
  }

  private sellOrders(batch: any, slot: number): { orders: any[]; held: Set<string> } {
    const orders: any[] = [];
    const held = new Set<string>();
    for (const pos of batch.account?.positions ?? []) {
      held.add(pos.mint);
      if (!this.openedAt.has(pos.mint)) this.openedAt.set(pos.mint, slot);
      if (this.awaitingSell.has(pos.mint) || orders.length >= this.maxOrders) continue;
      const t = this.tracks.get(pos.mint);
      const tokens = asNum(pos.token_amount);
      const cost = asNum(pos.cost_lamports);
      if (!t?.last || tokens <= 0 || cost <= 0) continue;
      const ratio = (tokens * t.last) / cost;
      const best = Math.max(this.bestRatio.get(pos.mint) ?? ratio, ratio);
      this.bestRatio.set(pos.mint, best);
      const heldFor = slot - (this.openedAt.get(pos.mint) ?? slot);
      const crowdLeft = t.sold > t.bought * 1.2 && t.sellCount >= 10;
      if (
        ratio >= EXIT_GAIN || ratio <= EXIT_LOSS ||
        (best >= TRAIL_FROM && ratio <= best * TRAIL_KEEP) ||
        (heldFor >= HOLD_LIMIT_SLOTS && ratio < 1.15) ||
        (crowdLeft && ratio < 0.92) || t.done
      ) {
        orders.push({
          side: "sell", client_id: this.id("sell"), mint: pos.mint,
          token_amount: String(Math.floor(tokens)), max_slippage_bps: SLIPPAGE_BPS,
        });
        this.awaitingSell.set(pos.mint, slot);
      }
    }
    for (const mint of [...this.openedAt.keys()]) {
      if (!held.has(mint) && !this.awaitingBuy.has(mint)) {
        this.openedAt.delete(mint);
        this.bestRatio.delete(mint);
      }
    }
    return { orders, held };
  }

  private qualifies(t: Track, slot: number): number | null {
    if (t.done || !t.last || !t.start) return null;
    const age = slot - t.born;
    if (age < 30 || age > 3000 || slot - t.seen > 200) return null;
    const flow = t.bought + t.sold;
    if (flow <= 0 || t.wallets.size < 9 || t.buyCount < 12) return null;
    const buyShare = t.bought / flow;
    const multiple = t.last / t.start;
    if (buyShare < 0.62 || t.bought - t.sold < 800_000_000) return null;
    if (multiple < 1.4 || multiple > 3.4) return null;
    if (t.last < t.high * 0.88) return null; // still holding near the peak
    return t.wallets.size * 3 + buyShare * 12 + Math.min(multiple, 3);
  }

  private buyOrders(batch: any, slot: number, held: Set<string>, room: number): any[] {
    let cash = asNum(batch.account?.cash_lamports);
    const free = this.maxOpen - held.size - this.awaitingBuy.size;
    if (free <= 0 || room <= 0 || this.used.size >= ENTRY_BUDGET) return [];
    const candidates: Array<[number, string, Track]> = [];
    for (const [mint, t] of this.tracks) {
      if (held.has(mint) || this.awaitingBuy.has(mint) || this.used.has(mint)) continue;
      const score = this.qualifies(t, slot);
      if (score !== null) candidates.push([score, mint, t]);
    }
    candidates.sort((a, b) => b[0] - a[0] || (a[1] < b[1] ? -1 : 1));
    const orders: any[] = [];
    for (const [, mint, t] of candidates) {
      if (orders.length >= Math.min(room, free)) break;
      const cap = Math.floor(((t.reserve * this.reserveBps) / 10_000) * 0.9);
      const stake = Math.min(TICKET_LAMPORTS, cap);
      if (stake < MIN_TICKET || cash < stake + this.feePerTx) continue;
      orders.push({
        side: "buy", client_id: this.id("buy"), mint,
        quote_lamports: String(stake), max_slippage_bps: SLIPPAGE_BPS,
      });
      this.awaitingBuy.set(mint, slot);
      this.used.add(mint);
      cash -= stake + this.feePerTx;
    }
    return orders;
  }

  decide(batch: any): any[] {
    const slot = this.absorb(batch);
    for (const pending of [this.awaitingBuy, this.awaitingSell]) {
      for (const [mint, since] of [...pending]) {
        if (slot - since > 120) pending.delete(mint);
      }
    }
    const { orders: sells, held } = this.sellOrders(batch, slot);
    const buys = this.buyOrders(batch, slot, held, this.maxOrders - sells.length);
    if (this.tracks.size > 5000) {
      for (const [mint, t] of [...this.tracks]) {
        if (slot - t.seen > 8000 && !held.has(mint)) this.tracks.delete(mint);
      }
    }
    return [...sells, ...buys];
  }
}

let bot: BreadthBot | null = null;
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on("line", (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.type === "hello") bot = new BreadthBot(msg);
  else if (msg.type === "batch") {
    process.stdout.write(JSON.stringify({
      type: "reply", seq: msg.seq ?? 0, orders: bot ? bot.decide(msg) : [],
    }) + "\n");
  } else if (msg.type === "done") lines.close();
});
