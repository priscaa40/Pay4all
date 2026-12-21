# Pay4All

**Passkey Business Checkout, Protocol 30 Muxed Auto-Split, Recurring Payouts, Multi-Oracle Price Guard & Post-Quantum ML-DSA-44 Emergency Recovery on Stellar.**

Built for **Stellar Hacks: Full Orbit (2026)** on **Stellar Protocol 30 ("Bell")** using `soroban-sdk 30.1.0`, `stellar-cli 30.1.0`, and `@stellar/stellar-sdk 17.5.0`.

---

## What Pay4All Solves

Freelancers, agencies, and global small businesses using crypto for invoicing still face four painful gaps:
1. **Messy payment reconciliation** — sharing one wallet address mixes up customer payments unless every invoice deploys a separate contract or relies on fragile memos.
2. **Manual accounting & payouts** — business owners have to manually split every payment into operating cash, tax savings, and partner shares, and manually send recurring contractor or family transfers.
3. **Single-oracle price risk** — trusting a single price feed exposes automated settlements to flash glitches or manipulation.
4. **Key-loss & future quantum risk** — losing a phone or signing key means losing treasury control with no future-proof emergency freeze.

**Pay4All** brings all four together into one cohesive Protocol 30 Soroban router + Passkey-ready web dashboard:
- **Protocol 30 Muxed Contract Addresses (`W...`)**: Every invoice gets its own unique `W...` deposit address encoding `(router_contract_id, invoice_id)` on a single deployed router contract.
- **Atomic Auto-Split Settlement**: Paying an invoice splits funds atomically in one transaction (e.g., **70% Main Business / 20% Tax Savings / 10% Partner**, with zero rounding dust).
- **Scheduled Recurring Payouts**: On-chain schedules for monthly contractor pay, subscriptions, or family support — gated by the same freeze and oracle safety checks.
- **3-Feed Multi-Oracle Price Guard & On-Chain Circuit Breaker**: Makes 3 cross-contract SEP-40 `lastprice()` calls, computes the exact median, rejects stale or >5% outlier feeds, and trips an on-chain circuit breaker that blocks settlement with 0 funds moved.
- **Protocol 30 Native Post-Quantum Freeze & Recovery (`ml_dsa_44_verify`)**: A backup guardian holds a **NIST FIPS 204 ML-DSA-44** post-quantum key (1,312-byte public key, 2,420-byte signature) verified natively by Soroban Protocol 30's `env.crypto().ml_dsa_44_verify` to freeze payouts and rotate ownership.
- **Passkey (`secp256r1`) + Fee-Sponsored UX**: Users bind a WebAuthn P-256 Passkey on-chain (`env.crypto().secp256r1_verify`) and submit transactions wrapped in real Stellar **Fee-Bump Transactions** so end users pay 0 XLM in gas.

---

## Live Stellar Testnet Deployment (Verified)

All contracts below are genuinely compiled, deployed, and verified on **Stellar Testnet** (manifest in [`deployments/testnet.json`](./deployments/testnet.json)):

| Contract | Testnet Contract ID | Explorer |
| --- | --- | --- |
| **Pay4AllRouter** | `CDMGQRUTM6CE3QHVPW5KONE3CVQFNJVPKWRMVUGNBYQ27D32KFAZYMYP` | [Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CDMGQRUTM6CE3QHVPW5KONE3CVQFNJVPKWRMVUGNBYQ27D32KFAZYMYP) |
| **Price Feed #1 (Reflector-compat SEP-40)** | `CDJDAAEYWRLQJOKKHXFU2YKRC3D7Q3HBAPAQG5E4VYGCK2DKEQ4KNU2K` | [Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CDJDAAEYWRLQJOKKHXFU2YKRC3D7Q3HBAPAQG5E4VYGCK2DKEQ4KNU2K) |
| **Price Feed #2 (RedStone-compat SEP-40)** | `CCD2AE5U6AIYVT5YSTMSC4PIN6AFJBLXVP3UCY4CJKW3LXJJZXAIRH75` | [Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CCD2AE5U6AIYVT5YSTMSC4PIN6AFJBLXVP3UCY4CJKW3LXJJZXAIRH75) |
| **Price Feed #3 (Pyth-compat SEP-40)** | `CDZDMHMXDOSKW664QNWWENBLI73SYBTAJSDWXKB4YQD6TTWGQMV2XUCV` | [Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CDZDMHMXDOSKW664QNWWENBLI73SYBTAJSDWXKB4YQD6TTWGQMV2XUCV) |
| **Native XLM SAC (Settlement Token)** | `CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC` | [Stellar Expert ↗](https://stellar.expert/explorer/testnet/contract/CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC) |

### Real End-to-End Testnet Transaction Proofs

| Flow | Fee Sponsored | Transaction Hash |
| --- | --- | --- |
| **1. Create Invoice #1001** (100 XLM, `W...` muxed address `WDMGQR...5E3PI`) | Yes (Fee-Bump) | [`b0eb1cc8...29a2938` ↗](https://stellar.expert/explorer/testnet/tx/b0eb1cc82b73b7b69dd909a4c0bc8fb25b566ec60300ec228fb4caefc29a2938) |
| **2. Pay Invoice #1001 via `W...` Muxed Address -> Atomic 70/20/10 Split** | Yes (Fee-Bump) | [`da2f6789...d41c814` ↗](https://stellar.expert/explorer/testnet/tx/da2f6789b790cdde5f3a441f51057a29aabda2f92c2e85f51683f484ed41c814) |
| **3. Simulate +25% Oracle Outlier ($1.25 on Feed #3)** | Direct | [`9c73ba87...4462f0e` ↗](https://stellar.expert/explorer/testnet/tx/9c73ba87422309f24dff366a0ff2bb16dd4729af0b5f4f9869c2adc424462f0e) |
| **4. On-Chain Circuit Breaker Trips (`OUTLIER`) & Blocks Invoice #1002 (0 XLM moved)** | Yes (Fee-Bump) | [`3c781aed...7bbd388` ↗](https://stellar.expert/explorer/testnet/tx/3c781aed5eb07479a195788494feddb7178d67e832c74f1a3481c80517bbd388) |
| **5. Restore Feed #3 & Reset On-Chain Circuit Breaker** | Yes (Fee-Bump) | [`e82b63f1...ae09c48` ↗](https://stellar.expert/explorer/testnet/tx/e82b63f180338393737585021b364cfef0e4967d24c6c4750e82b6880ae09c48) |
| **6. Settle Invoice #1002 After Reset (50 XLM -> 35/10/5 Split)** | Yes (Fee-Bump) | [`99dbbc17...f0bee8b` ↗](https://stellar.expert/explorer/testnet/tx/99dbbc17b2ffd95b295a7c4ab57f25c49e966a899d89d3e968083e885f0bee8b) |
| **7. Execute Scheduled Recurring Payout #1 (25 XLM to Contractor)** | Yes (Fee-Bump) | [`120f4b21...74dea58e` ↗](https://stellar.expert/explorer/testnet/tx/120f4b210ec0825a55cb57d4879dacfd3075ac4cb71d4ce53beb073c74dea58e) |
| **8. Protocol 30 Post-Quantum ML-DSA-44 Emergency Freeze (2420B sig)** | Direct | [`951d3a26...801bb2b` ↗](https://stellar.expert/explorer/testnet/tx/951d3a2604ebbbedf79615032c01378f63de7965a27cd56388c6830d6801bb2b) |
| **9. Protocol 30 Post-Quantum ML-DSA-44 Owner Recovery & Unfreeze** | Direct | [`601f3d69...bbf6dc58` ↗](https://stellar.expert/explorer/testnet/tx/601f3d696f193a7c49515ff8389cdc82fe0885e562ca7c67a5b41c7dbbf6dc58) |

---

## Quick Start (One-Command Judge Demo)

### Prerequisites
- **Node.js 22.12+** (tested on Node 24)
- **Rust** + `wasm32v1-none` target & **Stellar CLI 30.1.0** (only needed if recompiling/redeploying contracts)

### 1. Run the published-style demo (no secrets required)
```bash
npm install
npm run build
npm start
```
Open **http://localhost:3000**. The production server serves the built dashboard and `/api/*` together. It reads live Stellar Testnet state from `https://soroban-testnet.stellar.org` using the public IDs in `deployments/testnet.json`. If write keys are not set, every dashboard button still works in a clearly labeled preview mode. Preview actions stay in the current browser session and do not move Testnet funds. The 9 verified live transactions remain linked on the Live proofs tab.

### 2. Local development
```bash
./scripts/demo.sh
```
Open **http://localhost:5173**. The Vite dashboard proxies `/api` to the Express server on port 3000.

### 3. Enable Interactive Live Testnet Writes (Fresh Funded Testnet Instance)
To send real Testnet transactions from the dashboard against freshly funded Testnet accounts:
```bash
npm run contracts:test      # Run all 8 Soroban Rust unit & integration tests
npm run contracts:build     # Build release wasm32v1-none contracts
npm run deploy:testnet      # Auto-funds 7 Testnet accounts via Friendbot, deploys all 4 contracts, runs E2E proofs, writes local .env
npm run demo                # Launch API (:3000) + Web Dashboard (:5173)
```

---

## Architecture

```
Pay4all/
├── contracts/
│   ├── pay4all_router/      # Protocol 30 Soroban router (MuxedAddress, splits, oracle guard, recurring, ML-DSA-44, secp256r1)
│   └── price_feed/          # SEP-40 compatible price feed contract (deployed x3 as independent feeds)
├── server/
│   ├── stellar.ts           # Shared Protocol 30 SDK helper (W... MuxedContract encoding, Fee-Bump sponsorship, FIPS 204 ML-DSA-44)
│   └── index.ts             # Express API + Testnet Fee-Bump Sponsor Relayer
├── web/                     # Vite + React + TypeScript interactive dashboard with WebAuthn Passkey binding
├── scripts/
│   ├── deploy-testnet.ts    # Automated Friendbot funding, WASM deploy & live E2E verification
│   ├── verify-testnet.ts    # Read-only live Testnet RPC state verifier
│   └── demo.sh              # One-command judge demo launcher
└── deployments/
    └── testnet.json         # Public deployment manifest & verifiable tx hashes (no secrets)
```

---

## Honest Disclosure: What Is Wired On-Chain vs. Demo Helpers

We follow the hackathon rule strictly: *"Anything the judges can't confirm counts as not done, so be upfront about what's finished."*

- **100% Real On-Chain (Protocol 30 Soroban Testnet):**
  - Protocol 30 `MuxedAddress` (`W...` muxed contract address) parsing and validation inside `pay_invoice`.
  - Atomic multi-bucket token splitting via Stellar's native XLM SAC (`token::Client::transfer`).
  - Cross-contract 3-feed SEP-40 `lastprice()` oracle reads, exact median calculation, staleness & outlier deviation checks, and persistent on-chain circuit breaker tripping/resetting.
  - On-chain scheduled recurring payouts with interval enforcement and freeze/breaker gating.
  - Native Protocol 30 **NIST FIPS 204 ML-DSA-44** post-quantum signature verification (`env.crypto().ml_dsa_44_verify`) for emergency freeze and owner recovery with replay-protected nonces.
  - Real Stellar **Fee-Bump Transactions** (`TransactionBuilder.buildFeeBumpTransaction`) sponsoring network fees on Testnet.
  - On-chain WebAuthn `secp256r1` Passkey public key registration and native `env.crypto().secp256r1_verify`.
- **Demo Helpers (for fast, repeatable judge testing):**
  - The 3 deployed price feeds implement the standard SEP-40 `lastprice()` interface (compatible with Reflector/RedStone/Pyth adapters) and are admin-updatable on Testnet specifically so judges can click **"Simulate Bad Price (+25%)"** and watch the real on-chain circuit breaker trip without waiting for a real market crash.
  - In local interactive mode (`npm run deploy:testnet`), the Express server holds freshly generated **Testnet-only** keys in gitignored `.env` to sign demo payer/owner/guardian actions in one click. In production, the owner signs via a Passkey smart account and the guardian holds the ML-DSA-44 key offline.
  - The hosted demo does **not** ask visitors for secrets. When `OWNER_SECRET`, `SPONSOR_SECRET`, `PAYER_SECRET`, and `PQ_GUARDIAN_SECRET_HEX` are unset, interactive buttons run in preview mode while the page continues to show live Testnet contract state and the verified transaction links.
  - If a judge runs the dashboard in a headless browser without a hardware WebAuthn authenticator, the Passkey button cleanly falls back to WebCrypto P-256 so the on-chain `register_passkey` flow can still be tested end to end.

---

## Acknowledgments

Pay4All was developed by Prisca Chidimma (`@priscaa40`) with AI coding assistance from Cursor Agent.
