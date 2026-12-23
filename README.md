# Pay4All

**Passkey business checkout, automatic payment splits, recurring payouts, multi-oracle price safety, and post-quantum emergency recovery on Stellar Protocol 30.**

Pay4All is a Stellar Protocol 30 ("Bell") Soroban app with a dark smoked Liquid Glass web workspace. Merchants sign in with Face ID or a fingerprint, create invoices, share a private customer checkout, and keep business money organized across four wallets.

---

## What Pay4All Does

Freelancers, agencies, and small businesses that invoice in crypto still run into four everyday problems:

1. **Messy payment matching** — one shared wallet address mixes customer payments unless every invoice uses a separate contract or a fragile memo.
2. **Manual accounting and payouts** — owners still split each payment into operating cash, tax, and partner shares, then send recurring contractor or family transfers by hand.
3. **Single-oracle price risk** — trusting one price feed leaves automated settlement exposed to a bad tick or a manipulated quote.
4. **Lost keys and future quantum risk** — losing a phone or signing key can lock the treasury, with no future-proof emergency freeze.

Pay4All puts those pieces in one Protocol 30 router and a Passkey-ready workspace:

- **Protocol 30 Muxed Contract Addresses (`W...`)**: each invoice gets a unique `W...` deposit address that encodes `(router_contract_id, invoice_id)` on one deployed router.
- **Atomic auto-split settlement**: paying an invoice splits funds in one transaction (for example **70% Business / 20% Tax / 10% Partner**).
- **Scheduled recurring payouts**: daily, weekly, or monthly payouts from the Payout Vault, gated by freeze and price-safety checks.
- **3-feed multi-oracle price guard and on-chain circuit breaker**: three SEP-40 `lastprice()` reads, an exact median, stale and >5% outlier rejection, and a circuit breaker that blocks settlement with 0 funds moved.
- **Protocol 30 native post-quantum freeze and recovery (`ml_dsa_44_verify`)**: a backup guardian holds a **NIST FIPS 204 ML-DSA-44** key (1,312-byte public key, 2,420-byte signature) verified by Soroban `env.crypto().ml_dsa_44_verify`.
- **Passkey (`secp256r1`) and fee-sponsored UX**: WebAuthn P-256 Passkeys can be registered on-chain (`env.crypto().secp256r1_verify`), and Testnet writes can be wrapped in Stellar **Fee-Bump Transactions** so the end user pays 0 XLM in network fees.

---

## The Workspace

The dashboard has five views on desktop and mobile. **Overview** shows income and recent invoices. **Invoices**, **Customers**, **Wallets & splits** and **Payouts** cover the main payment flow. Open the account menu for payment links, security, settings and sign-out.

- **Passkey sign-in** lets a business owner create or reopen a workspace using Face ID, a fingerprint, or the device screen lock. The device handles verification.
- **Wallets & splits** shows balances and shares for Business, Tax and Partner, plus the separate Payout Vault.
- **Invoices**: create a request in **USD**, **GBP**, **EUR**, or **NGN**. Pay4All converts the local amount to XLM at the live median price. Optional due dates, notes, saved customers, and a custom split for that invoice.
- **Private Customer Checkout**: each invoice or reusable payment link opens `/pay/<token>` with a scannable SVG QR code, local currency plus live XLM, **Connect Wallet**, then **Approve & Pay**. After payment, the customer can print or save a receipt.
- **Payment links**: reusable checkout links for a named offer, with a payment count.
- **Invoice actions**: copy a checkout link or reminder, cancel / void an unpaid invoice, or refund a paid invoice.
- **CSV Tax & Payment Report**: export invoices, payouts, and wallet activity from Settings.
- **Payouts**: schedule a payout, save contacts, transfer from Business to the Payout Vault, pause, edit, or cancel a schedule, and send when the payout is due.
- **Payout spending limit**: Every payout requires fresh passkey approval. The review flags amounts over your configured limit.
- **Emergency Freeze + offline Recovery Key**: freeze pauses payouts and settings while customers can still pay invoices. Recover with the saved recovery key.

---

## Live Stellar Testnet Deployment (Verified)

All contracts below are compiled, deployed, and verified on **Stellar Testnet** (manifest in [`deployments/testnet.json`](./deployments/testnet.json)):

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

## How to Run

### Prerequisites

- **Node.js 22+**
- **Rust**, the `wasm32v1-none` target, and **Stellar CLI** are optional. Install them only if you need to recompile or redeploy the Soroban contracts.

### Local start

```bash
npm install && npm run build && npm start
```

Open **http://localhost:3000**. The production server serves the built workspace and `/api/*` together. It reads live Stellar Testnet state from `https://soroban-testnet.stellar.org` using the public IDs in `deployments/testnet.json`.

If write keys are not configured, the workspace runs in **Test mode**. Actions use test money, persist with the workspace, and do not move Testnet funds.

### Local development

```bash
./scripts/demo.sh
```

Open **http://localhost:5173**. The Vite workspace proxies `/api` to the Express server on port 3000.

### Environment variables

Copy [`.env.example`](./.env.example) to `.env` only when you need live Testnet writes. Names and purpose only:

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port for `npm start` (defaults to `3000`) |
| `HOST` | Bind address (defaults to `0.0.0.0`) |
| `STELLAR_RPC_URL` | Soroban RPC endpoint (defaults to Stellar Testnet) |
| `ROUTER_CONTRACT_ID` | Pay4All router contract ID |
| `TOKEN_SAC_ID` | Native XLM SAC contract ID |
| `FEED_1_ID` | Price feed #1 contract ID |
| `FEED_2_ID` | Price feed #2 contract ID |
| `FEED_3_ID` | Price feed #3 contract ID, used for admin price updates |
| `OWNER_SECRET` | Testnet owner signing key for live writes |
| `SPONSOR_SECRET` | Testnet fee-bump sponsor signing key |
| `PAYER_SECRET` | Testnet payer signing key for live invoice settlement |
| `MAIN_WALLET_PUBLIC` | Public Business wallet address |
| `TAX_WALLET_PUBLIC` | Public Tax wallet address |
| `PARTNER_WALLET_PUBLIC` | Public Partner wallet address |
| `CONTRACTOR_WALLET_PUBLIC` | Public test payout recipient address |
| `PQ_GUARDIAN_SECRET_HEX` | ML-DSA-44 guardian secret used for live freeze and recovery |
| `PQ_GUARDIAN_PUBLIC_HEX` | ML-DSA-44 guardian public key |
| `PAY4ALL_OWNER_PASSKEY_HEX` | Uncompressed P-256 owner passkey that must sign live-write challenges |
| `PAY4ALL_OWNER_EMAIL` | Verified owner email required for live writes on a hosted app |
| `PAY4ALL_OWNER_USER_ID` | Verified owner user id required for live writes on a hosted app |
| `PAY4ALL_STORE` | Use `firestore` for hosted test workspaces. Leave unset for local file storage. |
| `PAY4ALL_STORE_PATH` | Disk path for local test workspaces |
| `PAY4ALL_ORIGIN` | Exact public origin, required for Firestore. Include the scheme and any non-default port. |

Never commit `.env` or any Stellar secret key (`S...`) or ML-DSA private key.

### Optional contract and Testnet commands

```bash
npm run contracts:test      # Run the Soroban unit and integration tests
npm run contracts:build     # Compile release wasm32v1-none contracts
npm run deploy:testnet      # Fund Testnet accounts, deploy contracts, run live proofs, write local .env
npm test                    # Run the Node API and workspace tests
```

`npm run deploy:testnet` needs Rust and the Stellar CLI. After a fresh deploy, `npm run demo` starts the API and the Vite workspace together.

### Firebase Hosting, Cloud Run and Firestore

Firebase Hosting serves the built frontend and forwards `/api/**` to `pay4all-api` in `us-central1`. The API uses Firestore for test workspaces, checkout links, passkey challenges, approvals and sessions. A workspace and its payment history must fit in one Firestore document. Keep this setup for test mode. The API rejects a live signing configuration with this store.

Use `https://pay4all-stellar.web.app` as the single passkey origin for this project. Existing Render passkeys are tied to their original site. Users need to register again on the new hostname. The browser sends the HttpOnly `__session` cookie through Firebase Hosting. Only the API service account needs database access, via `roles/datastore.user`. No service account key files or Stellar signing secrets are needed.

To test persistence locally, run the Firestore emulator on port 8787 with a demo project, then run the full suite in another terminal.

```sh
firebase emulators:start --only firestore --project demo-pay4all
FIRESTORE_EMULATOR_HOST=127.0.0.1:8787 npm test
```

**Billing**. Hosting and the default Firestore database can be set up without billing. Cloud Run requires linked billing, even with zero minimum instances. The commands below assume billing has already been reviewed, the project has been registered with Firebase, and the runtime service account and build permissions are configured. They never link a billing account. Scaling to zero reduces idle costs. It does not cap spending.

```sh
npm ci
npm run build
firebase deploy --project pay4all --only firestore
gcloud run deploy pay4all-api --project pay4all --region us-central1 --source . \
  --service-account pay4all-api@pay4all.iam.gserviceaccount.com \
  --build-service-account projects/pay4all/serviceAccounts/pay4all-build@pay4all.iam.gserviceaccount.com \
  --min 0 --max 2 --cpu 1 --memory 512Mi --allow-unauthenticated \
  --set-env-vars PAY4ALL_STORE=firestore,PAY4ALL_ORIGIN=https://pay4all-stellar.web.app,GOOGLE_CLOUD_PROJECT=pay4all
firebase deploy --project pay4all --only hosting
```

Verify `/api/health` shows test mode, then register a passkey, create an invoice and open its checkout in a separate browser. Sign out and back in to check persistence. The session expiry check runs in the API. Automatic Firestore TTL deletion is off to avoid billed deletes.

### Render

[`render.yaml`](./render.yaml) defines a free Node web service named `pay4all`. Connect the `main` branch on Render and deploy. The service builds with `npm install && npm run build` and starts with `npm start` on Node 22.

---

## Architecture

```
Pay4all/
├── contracts/
│   ├── pay4all_router/      # Protocol 30 Soroban router (MuxedAddress, splits, oracle guard, recurring, ML-DSA-44, secp256r1)
│   └── price_feed/          # SEP-40 compatible price feed contract (deployed x3 as independent feeds)
├── server/
│   ├── stellar.ts           # Shared Protocol 30 SDK helper (W... MuxedContract encoding, Fee-Bump sponsorship, FIPS 204 ML-DSA-44)
│   ├── sandbox.ts           # Test-mode workspace, checkout, vault, refunds, and recovery
│   └── index.ts             # Express API, session binding, and Testnet Fee-Bump sponsor relayer
├── web/                     # Vite + React + TypeScript workspace with Face ID / Passkey sign-in
├── scripts/
│   ├── deploy-testnet.ts    # Friendbot funding, WASM deploy, and live Testnet verification
│   ├── verify-testnet.ts    # Read-only live Testnet RPC state verifier
│   └── demo.sh              # Local API + Vite workspace launcher
├── deployments/
│   └── testnet.json         # Public deployment manifest and verified tx hashes (no secrets)
└── render.yaml              # Free Render Node web service for main
```

---

## Testnet & Test Mode

Pay4All talks to **Stellar Protocol 30 Testnet**. The following behavior is implemented in the deployed Soroban contracts and verified by the transactions above:

- Protocol 30 `MuxedAddress` (`W...`) parsing and validation inside `pay_invoice`.
- Atomic multi-bucket token splits through Stellar's native XLM SAC (`token::Client::transfer`).
- Cross-contract 3-feed SEP-40 `lastprice()` reads, exact median calculation, staleness and outlier checks, and a persistent on-chain circuit breaker.
- On-chain scheduled recurring payouts with interval enforcement and freeze / breaker gating.
- Native Protocol 30 **NIST FIPS 204 ML-DSA-44** signature verification (`env.crypto().ml_dsa_44_verify`) for emergency freeze and owner recovery, with replay-protected nonces.
- Stellar **Fee-Bump Transactions** (`TransactionBuilder.buildFeeBumpTransaction`) that sponsor Testnet network fees.
- On-chain WebAuthn `secp256r1` Passkey public key registration and native `env.crypto().secp256r1_verify`.

If any of `OWNER_SECRET`, `SPONSOR_SECRET`, `PAYER_SECRET` or `PAY4ALL_OWNER_PASSKEY_HEX` are missing, the public app uses **Test mode**. Passkey registration and sign-in use WebAuthn with user verification required. Invoice payments and balances in this mode are simulated.

### Try the merchant flow

1. On HTTPS or localhost, select **Get started with Face ID**. Keep or edit the sample business name and create a passkey. Each new registration creates a separate workspace with three test wallets and a 70/20/10 split.
2. Review the editable draft, create the invoice and open its checkout link. The public checkout works without a merchant account. Approve a test payment and check the receipt, then check the three balances on the dashboard.
3. Sign out, then sign in using the same passkey on the same site. Pay4All looks up the workspace by its registered credential. Clearing browser storage does not delete the server copy.
4. Create a payout schedule, simulate its due date and select **Send now**. Confirm the amount and recipient with your passkey. An approval works once for the reviewed payout and expires after one minute.

**Optional Stellar Testnet wallet.** After signing in, select **Connect wallet** on Home or Wallets & splits. Open the Varial (formerly Freighter) browser extension, select Testnet and approve sharing the public address. Pay4All checks the network passphrase before and after approval and verifies that the selected account is still the same. The address replaces the Business recipient on new test invoices. Existing invoices keep their original recipients. Disconnect to restore the previous Business address.

The passkey remains the sign-in method. Connecting a wallet neither verifies ownership by signature nor requests spending permission. Test payments stay in the simulated ledger and do not move funds in the extension.

The server stores passkey public keys with the test workspaces. Sessions last up to 12 hours. Firestore-backed sessions survive API restarts. With local file storage, sessions expire on restart and the default workspace file under `/tmp` is temporary. Use one server with a persistent `PAY4ALL_STORE_PATH` for durable file-backed accounts. Legacy workspaces created without a passkey cannot use passkey sign-in.

The three Testnet price feeds implement SEP-40 `lastprice()` and remain admin-updatable. Safety can raise Feed #3 by 25% with **Test a bad price**, which trips the real on-chain circuit breaker when live writes are enabled, then restore the feed and resume payments. In test mode the same controls pause and restore checkout with test prices.

Live Testnet writes, when configured, also require the configured app owner. Public checkout cannot authorize a live payment.

---

## Acknowledgments

Pay4All was developed by Prisca Chidimma (@priscaa40) with AI coding assistance from Cursor Agent.
