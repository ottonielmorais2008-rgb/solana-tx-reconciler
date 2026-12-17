# Solana Transaction Reconciler

**Live site:** https://solana-tx-reconciler.vercel.app

Read-only Solana mainnet transaction reconciler. Paste a transaction signature (or a Solscan / Solana Explorer link) and, optionally, the balance changes you expected. The app reads the finalised transaction from a public RPC and calculates exact per-account SOL and SPL token balance changes, the network fee, SOL conservation, and any difference against your expected values.

Inspired by [@agenv2runit's "Settlement Replay"](https://x.com/agenv2runit/status/2133360214330192238). Unlike prose transaction explainers, this tool focuses strictly on the accounting maths.

> **Read-only and not financial advice.** No wallet connection, no signing, no private keys, and no API keys. It reads finalised Solana mainnet transactions only and is provided for verification and informational purposes, not financial advice.

## What it does

- **Exact arithmetic**: computes SOL deltas (in lamports) and SPL token deltas (in raw token units) using `BigInt`, avoiding floating-point rounding drift.
- **Per-account breakdown**: shows pre, post, and net change for every account, separates the fee payer's network fee from its transfer delta, and verifies SOL conservation (`sum(SOL deltas) + fee = 0`).
- **SPL token reconciliation**: pairs `preTokenBalances` and `postTokenBalances` by account and mint, handling newly created or closed associated token accounts, and labels common mainnet mints (USDC, USDT, WSOL, JUP, BONK, PYTH, RAY, mSOL, jitoSOL).
- **Expected vs actual**: add optional expected balance changes per account and asset (`SOL`, a known symbol, or a Base58 mint address) to flag exact matches and mismatches with exact differences.
- **Failed transactions**: detects `meta.err`, displays the on-chain error, and reconciles the network fee paid.
- **Shareable links & JSON export**: encodes the signature and expected rows in the URL query string (`?sig=...&exp=...`) and exports a structured JSON report.
- **Keyless public RPC with fallback**: calls `https://solana-rpc.publicnode.com` directly from the browser (verified 200 with `access-control-allow-origin: *`) and falls back to `https://solana-mainnet.gateway.tatum.io` on rate limits or outages. Checked on 17 December 2026 with a browser-like request (Origin `https://solana-tx-reconciler.vercel.app`): Tatum answered `getTransaction` with HTTP 200 and allowed the origin on both the preflight and the actual response (`access-control-allow-origin` echoed the site origin), with no key. The previous fallback, `https://api.mainnet-beta.solana.com`, answered HTTP 403 to the same kind of request. Tatum also returned `result: null` for a valid signature that is not on chain, which the app reports as "not found".

## Accessibility

- Skip link, semantic landmarks (`header`, `main`, `footer`), single `h1`, and explicit labels on every input.
- Error summary with `role="alert"` that takes focus on invalid submission, with links to each invalid field.
- Focus moves to the results heading when a check finishes; a polite live region announces loading and clipboard actions.
- Status badges (`Success`/`Failed`, `Match`/`Mismatch`, `Balanced`/`Imbalance`) use text labels, never colour alone.
- Responsive layout tested down to 375 px with horizontally scrollable tables.

## Tech

React 19, TypeScript (strict), Vite 8, Vitest, Testing Library, axe-core, jsdom, ESLint 9, GitHub Actions CI (lint, typecheck, tests, build).

- `src/lib/signature.ts`: Base58 decoder, 64-byte signature and 32-byte public key validation, explorer URL extraction.
- `src/lib/rpc.ts`: keyless JSON-RPC client with timeout, cancellation, endpoint fallback and error classification.
- `src/lib/reconcile.ts`: pure `BigInt` SOL and SPL token delta calculation, conservation check, expected-vs-actual matching, and JSON report builder.
- `src/lib/share.ts`: URL query-string encoder/decoder for shareable links.
- `tests/fixtures/`: four real Solana mainnet `getTransaction` responses saved on 17 December 2026 (SOL transfer, USDC multi-recipient transfer, multi-mint transaction, and failed transaction).

## Run it locally

Node 20.9 or newer.

```bash
git clone https://github.com/ottonielmorais2008-rgb/solana-tx-reconciler.git
cd solana-tx-reconciler
npm install
npm run dev
```

Scripts: `npm run dev`, `npm run build`, `npm run preview`, `npm test`, `npm run typecheck`, `npm run lint`.

## Tests

`npm test` runs **30 tests** in 2 files, all passing when this README was written. No test calls a live RPC.

| File | Tests | Covers |
| --- | ---: | --- |
| `tests/reconcile.test.ts` | 19 | Base58 & signature validation, explorer URL extraction, exact decimal formatting/parsing, real mainnet fixtures (SOL transfer, USDC transfer, multi-mint, failed tx), synthetic multi-token swap match/mismatch, JSON report, share URL round-trip, RPC fallback, endpoint list and error handling |
| `tests/app.test.tsx` | 11 | Validation error summary and focus, SOL match, SPL mismatch, failed tx banner, not-found and RPC error states, plus 5 axe-core checks in jsdom (empty form, validation error, reconciled result, failed tx, RPC error) |

Also run and passing: `tsc --noEmit`, `eslint .` and `vite build`.

### Live accessibility check

On 17 December 2026, axe-core 4.14.1 was run in headless Chrome against the deployed site, with the WCAG 2.0 and 2.1 A and AA rules and best-practice rules. **9 states, 0 violations and 0 items needing review:**

1. empty form
2. validation error summary
3. live mainnet SOL transfer (all matched)
4. live mainnet USDC transfer (mismatch)
5. live mainnet failed transaction
6. transaction not found (simulated `result: null`)
7. RPC rate-limit error (simulated HTTP 429)
8. loading state (requests held open)
9. 375 px mobile screen with reconciled result (no horizontal overflow)

The live mainnet lookups in this run answered HTTP 200 from `https://solana-rpc.publicnode.com` with `access-control-allow-origin: *`.

### Not yet tested

- Manual testing with a screen reader.
- Real phones and tablets, and browsers other than Chrome.
- Zoom, text spacing and forced-colours mode.
- Colour contrast in the unit tests (jsdom has no layout).
- Address lookup table (ALT) edge cases on versioned transactions beyond what `jsonParsed` resolves.
- Transactions pruned by public RPC nodes or on devnet/testnet.

## Licence

[MIT](LICENSE).
