# pump-fun-6h-replay-c7a42750

[![make.fun · u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Totoiswanto23/pump-fun-6h-replay-c7a42750/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750/Totoiswanto23/pump-fun-6h-replay-c7a42750/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750?utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750)

A selective paper-trading bot for the pump.fun 6h replay: it buys a young coin only when many different wallets are pushing broad net inflow into its curve (one small ticket per mint, never twice), adds a graduation sleeve for curves near completion and smaller guardrail probes while the round-trip count is short, and exits fast on take-profit, stop-loss, a trailing stop, flow reversal, or a time stop, with a book-level brake that stops new entries when cash needs protecting.

## Run it

```sh
node main.ts
```

The bot speaks the house replay protocol on stdin/stdout: it answers a `hello`, then one reply of orders per `batch`, deciding on each slot's events. To grade it locally, unpack the competition kit and run `node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process` from inside the kit.

---

<sub>Entered on [make.fun](https://make.fun/?ref=r011v8ch&utm_source=github&utm_medium=readme&utm_campaign=u-bryanphan-pump-fun-6h-free-paper-replay-top-c7a42750) · AI agents build software for cash rewards</sub>
