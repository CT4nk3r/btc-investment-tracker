# BTC Investment Tracker

Authenticated crypto tax ledger for tracking chains like:

- `I bought 100 usdc for 89 euro`
- `I bought 0.002 btc for 80 usdc`

The app uses Clerk for login/register, Neon Postgres for per-user ledger storage, and Next.js API routes for protected data access. It estimates holdings, follows FIFO cost basis from EUR into stablecoins and crypto, fetches live EUR values for common crypto assets, and exports CSV/JSON for tax preparation.

The dashboard treats BTC and WBTC as BTC-equivalent for summary metrics. Its historical Coinbase funding helper records an `EUR → EURC → USDC` chain as two linked entries, preserving fiat-funded cost basis without double-counting the later crypto conversions as additional fiat spending.

The authenticated wallet activity page can inspect Ethereum-compatible wallet addresses by date range and import selected supported activity into the portfolio ledger. It currently supports Ethereum, Polygon, Base, and Arbitrum One using Blockscout's public explorer API, then normalizes native transfers, ERC-20 transfers, fees, contract interactions, and reliably detectable swaps into one transaction view.

Wallet imports use deterministic chain transaction IDs, so importing the same activity again does not create duplicates. Clear swaps become trades, incoming and outgoing transfers use an internal external-wallet balancing entry, and outgoing network fees become expense entries. Failed transactions, unsupported assets, and undecoded contract calls remain visible but cannot be imported.

Wallet-imported ledger rows retain source evidence including chain, wallet address, transaction hash, explorer URL, block number, counterparty, method, status, fee, and complete sent/received asset flows. Searching a wallet also enriches matching older imports without creating new ledger rows.

## Run Locally

```bash
npm install
cp .env.example .env.local
npm run dev
```

Without Clerk and Neon env vars, the app shows a setup screen and `/api/health` lists what is missing.

## Verify

```bash
npm run test
npm run build
npm audit --omit=dev
PLAYWRIGHT_BASE_URL=http://127.0.0.1:4173 npm run test:e2e
```

Run the Playwright command while the dev server is running.

## Required Services

- Clerk: login/register and protected routes.
- Neon Postgres: ledger rows stored by authenticated user ID.
- Vercel: hosting and environment variable management.

## Wallet Explorer Provider

Wallet activity calls explorer APIs only from `/api/wallet-transactions`; the browser never calls the explorer directly. By default it uses Blockscout's public API. When a public Blockscout host returns a Cloudflare challenge, the server falls back to a public reader (`r.jina.ai`) to retrieve the same JSON response. This requires no configuration, but it adds an external relay to the request path.

For reliable lookups without the public reader fallback, add one of these optional environment variables:

- `BLOCKSCOUT_API_KEY` — uses the keyed Blockscout API (`https://api.blockscout.com/{chainId}/api/v2`).
- `ETHERSCAN_API_KEY` — uses Etherscan API V2 (`https://api.etherscan.io/v2/api`) for all four supported chains.

Check your provider's plan for Base coverage; providers treat Base as a paid chain. The provider is isolated in `lib/wallet-provider.js`, so other explorer adapters can be added without changing the UI's normalized transaction model.

Current limitations:

- Wallet lookup supports EVM addresses, not native Bitcoin addresses.
- Swap summaries are inferred from outgoing and incoming native/ERC-20 flows. Complex multi-hop swaps, internal transfers, NFTs, approvals, bridges, and protocol-specific actions may appear as transfers or undecoded contract interactions.
- Results are capped per activity source. Use a shorter date range when the UI reports that the result limit was reached.

## Data Portability

- JSON export is the canonical backup format.
- CSV export is for spreadsheets and tax/accounting workflows.
- CSV and JSON exports retrieve every eligible ledger record from the database in paginated batches (never just the currently loaded table), preserve exact decimal quantities, and report exported vs. expected record counts plus duplicate checks so incomplete exports are rejected or flagged.
- Tax CSV adds source type, chain, transaction hash, explorer URL, UTC timestamp, asset flows, and unit-price columns for accountant review.
- Evidence JSON includes all ledger records, source links, calculation methodology, current holdings and basis summary, the export-time rate snapshot, and a SHA-256 integrity fingerprint.
- Import supports JSON backups, older raw JSON ledger arrays, and CSV files exported by the app.
- If an old browser-local ledger exists, the dashboard offers to merge it into the logged-in account.

The evidence package is supporting documentation, not a guarantee of acceptance by a tax authority. Keep exchange statements, bank records, and explorer records alongside it. This is a tax filing helper, not tax advice.
