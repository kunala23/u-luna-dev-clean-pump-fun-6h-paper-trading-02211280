# Clean Pump.fun 6H Paper Trading — breadth continuation

[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/language-TypeScript-3178c6.svg)](main.ts)
[![make.fun bounty](https://img.shields.io/badge/make.fun-bounty-7c3aed.svg)](https://make.fun/c/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)

![make.fun](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280.svg)
![rank](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/kunala23/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/rank.svg)
![reward](https://make.fun/badge/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/kunala23/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280/reward.svg)

Entry for the [make.fun competition](https://make.fun/c/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280)
`u-luna-dev-clean-pump-fun-6h-paper-trading-02211280` (paper money only;
no real funds, no wallet signing, no external trades).

## Strategy

`main.ts` speaks the `agent-fun/replay/v2` line protocol directly: a
`hello` line, then one reply per `batch` echoing `seq` with its `orders`
for that slot window.

A coin becomes interesting only once a crowd has found it: at least nine
distinct buyers, buy volume clearly ahead of sell volume, and a curve price
already up 1.4–3.4x from its start while still holding near its peak
(continuation rather than a blow-off top). Tickets are 0.025 SOL, capped by
the reserve order limit, with a 3x take-profit, a 0.7x stop, a trailing
exit and a time stop — sized to clear the guardrail of 20 round trips of
at least 0.01 SOL with drawdown under 50%.

## Honest dev result

Local `grade-local` (process driver) on the kit dev window: net PnL
-0.073 SOL over 53 round trips, win rate 18.9%, max drawdown 2.7%,
guardrails met. The 90% interval crosses zero; no edge is claimed.

## Run

The grader runs `main.ts` on Node 22. Locally:

```sh
node main.ts < replay.ndjson
```
