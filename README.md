# ⏱️ 60-Second Market Pit

A real-time trading game that runs **entirely inside a MagicBlock
Ephemeral Rollup** on Solana devnet. Built for Solana Blitz v11
"Play the Market".

**Play:** **https://elpablo61.github.io/60-second-market-pit/** (or open `app/index.html`) → Start round →
flip **LONG / SHORT / FLAT** against a momentum bot for 60 seconds.

## How it works

1. **Initialize** — your round PDA (`["round", wallet]`) is created on
   Solana devnet with a synthetic price of $100.00.
2. **Delegate** — the round account is delegated to the MagicBlock
   Ephemeral Rollup (devnet-as validator) via the Delegation Program.
3. **Play in the ER** — every second the client crank sends a `tick`
   transaction (synthetic price delta + bot position); every flip you
   tap sends a `flip` transaction. All of these are zero-fee,
   low-latency ER transactions. Scores settle on-chain per tick:
   `score += position × delta`. A full round is ~60–80 transactions —
   economically impossible on the base layer, trivial in the ER.
4. **Settle** — at the bell, `settle` commits the final state and
   undelegates the account back to Solana. One commit per round.

The Ephemeral Rollup is load-bearing, not decorative: tick + flip
frequency *is* the game.

## Program

- Program ID (devnet): `9Vdmi2AdgdozzpB8PCVdktLMjvTmGHPdGBt9ogAxRnuV`
- Anchor 1.0.2 + `ephemeral-rollups-sdk` 0.16.2 (`#[ephemeral]`,
  `#[delegate]`, `#[commit]`, `MagicIntentBundleBuilder`)
- Instructions: `initialize(seed)`, `delegate`, `flip(pos)`,
  `tick(delta, bot_pos)`, `commit`, `settle` (commit + undelegate)

## Run it yourself

```bash
# program
anchor-1.0.2 build          # CARGO_BUILD_JOBS=1 on small machines
solana program deploy target/deploy/market_pit.so --url devnet

# ER round-trip gate (initialize → delegate → flip/tick in ER → settle)
npm install
node scripts/roundtrip.mjs

# frontend: serve app/ statically, e.g.
npx serve app
```

Devnet only. The browser generates a throwaway wallet and airdrops
devnet SOL for delegation fees; ER transactions are zero-fee.
