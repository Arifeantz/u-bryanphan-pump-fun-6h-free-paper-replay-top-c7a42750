# u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Arifeantz/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Arifeantz/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

Survivor Dip-Buy Pyramid, Equity-Braked: a deterministic paper-trading bot for the 6h pump.fun replay. It scouts only survivor curves (600+ slots old, 12–80 SOL real reserve) bought on a dip or flat consolidation under the window high while broad inflow continues (net ≥ 4 SOL over 90 slots, 12+ buys from 10+ distinct buyers, no wallet over 35% of flow), stakes 0.6 SOL on at most 3 coins, then pyramids into proven runners in four adds (at 1.2x/1.55x/2.2x/3.2x value) under per-coin and book exposure caps. Equity brakes halt scouts below 9.3 SOL and adds below 8.7 SOL, everything halts 25% below peak equity, and exits combine stops, an 18% trailing stop, a half-sale at +200%, flow-fade and stale recycling. Tiny probes keep the 20-coin round-trip guardrail. Dev replay: +0.084 SOL net, 60 fills over 26 coins, 1.8% max drawdown, guardrails met — two coins made all the gains, stress surrogates mostly lost a little, and dev PnL does not transfer to the unseen final window, so guardrails and drawdown control come first.

## Run it

```sh
node main.ts
```

---

<sub>Entered on [make.fun](https://make.fun/?ref=x2bp757s&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
