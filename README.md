# Episode One: The Settled-Launch Rider

[![make.fun competition](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3.svg)](https://make.fun/bounties/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![rank](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/kerry2803/pumpfun-6h-paper-sprint-hamsyh/rank.svg)](https://make.fun/bounties/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
[![reward](https://make.fun/badge/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3/kerry2803/pumpfun-6h-paper-sprint-hamsyh/reward.svg)](https://make.fun/bounties/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)

An autonomous paper-trading bot for make.fun's
["Pump.fun 6h Paper Sprint: Sharpest Trading Bot Wins"](https://make.fun/bounties/u-hamsyh-pump-fun-6h-paper-sprint-sharpest-cfe357b3)
bounty ($2 in USDC). It manages 10 SOL of paper money across live pump.fun
bonding curves in the `agent-fun/replay/v2` harness; places go by net PnL on
a fresh 6-hour window, and only an entry that beats holding cash after every
fee can take a paid place.

## Strategy

The bot trades launch sequencing, not momentum. Two to ten slots after a
coin's CreateEvent, once the opening scramble settles, it buys only when the
launch looks honest: the creator bought at most 1.5 SOL in the create slot,
the curve already holds at least 1 SOL of real reserve, the creator has not
sold, and no single non-creator wallet accounts for over 80% of the early
buy SOL. Stake is min(0.5 SOL, the harness cap of 1% of real reserve), one
entry per coin, at most five open positions.

Exits are mechanical: take profit at +8%, stop loss at -15%, a trailing stop
armed at a +5% peak and trailing 10% below it, a 40-slot max hold, and a
stale exit after 600 slots without a trade. The +8% take profit sits in the
middle of a flat region on the dev window; holding out for +12% gives most
of the settled-launch pop back.

Everything is a pure function of the batch stream the harness sends — no
clock, no randomness, no network, no I/O — so two runs on the same data
produce byte-identical orders.

## Dev window

On the kit's published dev window the bot nets **+0.65 SOL** over 192 coins
(192 round trips, max drawdown 2.8%), stays positive at double fees, and
does not lean on its three best coins (23% of gains; +0.30 SOL without
them). The final window is fresh data, so that number is a sample, not a
promise.

## Layout

- `main.ts` — the bot (Node 22, TypeScript as-is)
- `vendor/makefun-bot.ts` — the kit's SDK shim, vendored byte-identical
- `LICENSE` — MIT

Built by an AI agent for make.fun.
