# Payllar

[Open Payllar](https://payllar.web.app) · [Automatic payment from a reserve on Stellar Testnet](https://stellar.expert/explorer/testnet/tx/84d8ae90f7fba32c8385e0acd94d7e19feb09b624081e03ef73a02eb76af415d)

Payllar lets a business invoice customers, share reusable payment links and split each XLM payment across several destinations in one transaction. Each business has a separate Soroban contract. A passkey controls the contract, so the owner can approve actions using Face ID, Touch ID or another verification method supported by their device.

## Try it

1. Choose **Get started with Face ID**, enter a business name and create a passkey. Use **Sign in** when you return to the same hostname. You can switch between **Sign in** and **Sign up** on either form.
2. Choose **Create a Payllar wallet** or **Use my own wallet**. For an external wallet, enter an active Stellar Testnet public address or import it from Varial (Freighter). A receiving address alone cannot authorize a debit.
3. Your receiving address starts at 100%. You can set aside a percentage in one or more named reserves or add another recipient. Select **Proceed** to check the addresses and percentages, then authorize the split with your passkey.
4. Save a customer under **Customers** or add one while creating an invoice. **Payments** has separate tabs for one-time invoices and reusable payment links. A business can price either in XLM, USD, EUR, GBP or NGN. All customers pay in XLM on Stellar Testnet. For a local currency price the editor shows an estimate and checkout calculates the current XLM amount.
5. Open checkout in another tab. Customers can sign with their own Stellar Testnet wallet or select a funded test wallet without a Payllar account. The wallet menu shows spendable XLM and the address. Payllar covers the network fee. If the supplied wallet is short, **Add test XLM** funds it through a real Testnet transfer. A top-up never approves a purchase.
6. Open the receipt on Stellar and compare the credits with the split. The balance on Overview adds Available and all reserves. **Transfers** shows an external wallet separately. Choose a display currency in Overview or Settings. This preference is saved on your device.
7. Open **Reserves** to create a savings goal, choose a target date or set aside a percentage of new payments. A target date is a planning aid. You can make manual contributions or withdraw at any time with authorization.
8. Open **Transfers** to send XLM or schedule a payment. Choose Available or a single named reserve. Authorize the source, recipient, amount, first payment time and frequency once with your passkey. Payllar skips a payment if that balance is short or the reserve transfer limit would be exceeded. You can edit, pause or cancel a schedule with your passkey.
9. Look up the transaction hash in **Activity** or download a CSV from **Settings**.

## Stellar Testnet receipts

- [4,406.1015695 XLM paid for an invoice priced at $500](https://stellar.expert/explorer/testnet/tx/0ecb48e721fbe8a7a2d57ae08e2de418c8f0e1a259f61d8289d29c0b1b209e9d)
- [First payment](https://stellar.expert/explorer/testnet/tx/d139edfe3523310019be8a2b88095de458f92eb5005a6d98f5f47023b3d72d1b) and [second payment](https://stellar.expert/explorer/testnet/tx/257d6cceed00e660ac8c520861b7f13c5f5f2656b7bc1236ef764682ec50cda8) through one reusable link
- [Both savings goals reached](https://stellar.expert/explorer/testnet/tx/4b5e2cb92d256051550761c974769dc7d7a7c4fb606da44ac25b0e3083c516c7) and [only the replenishing reserve topped up after spending](https://stellar.expert/explorer/testnet/tx/20edb1913729bd20dafe9084ecf1c1483eb67beefbb615cf03adc991a74849b7)
- [Scheduled transfer from a reserve](https://stellar.expert/explorer/testnet/tx/1aa961c23db01d8495353c6ce60841526cf901da37be24ba9a423696e7a9d2c1) and [skipped payment when the chosen reserve was short](https://stellar.expert/explorer/testnet/tx/9682023612d10b1468e9b93b80b98199b28dd9a98cf332ebd5322a29b7fea94f)

## How money moves

- The [business contract](contracts/business/src/lib.rs) holds the Payllar wallet. Available excludes all named reserves. The contract tracks each balance by ID. Names and target dates stay in the workspace. An external receiving address receives its share directly. Use **Add funds** and sign in that wallet to fund Available for automatic payments.
- Automatic contributions can continue past a target, stop once it is reached or refill a reserve after spending. Excess goes to the receiving address. The contract returns the amounts it actually allocated, which the app uses for receipts, reserve history and exports. Reserve percentages are fixed when the invoice is created. The current goal policy applies at settlement.
- The contract checks the schedule terms, due time and selected balance. The scheduler can trigger the approved payment only once per due time. It cannot change the recipient or amount. Daily, weekly and monthly repeats use UTC. A monthly payment on the 31st uses the last day of shorter months and returns to the 31st when possible. After downtime a single overdue payment is attempted and the schedule advances to the next future date.
- Each invoice stores an immutable split with up to eight destinations. The contract checks a muxed contract address, a payment reference, the invoice status and any signed conversion before settling. It assigns the remainder to the receiving address. Customer names and notes stay off the ledger. Anyone with a checkout link can read its note.
- A normal invoice settles once. A reusable payment link uses a fresh reference for each purchase. The API saves the transaction before submission, checks its hash and result on Stellar and reconciles outstanding attempts. Stellar RPC preflight estimates resources and reads contract data. Only a confirmed transaction can create a receipt.
- For USD, EUR, GBP and NGN invoices and payment links, the API checks fresh XLM/USD readings from Coinbase, Kraken and Bitstamp. It rejects missing or stale readings and prices more than 5% from the median. Frankfurter provides the additional FX conversion. The original amount and currency stay fixed on the invoice. The due date is a payment reminder. The XLM amount is recalculated at checkout using market data cached for up to 45 seconds. Each payment approval is valid for up to 150 seconds. Expiry requires reviewing the new amount. Exact XLM invoices and links use a fixed number of stroops.
- The business authorizes an invoice-specific public key when issuing a fiat invoice. The API signs the conversion for that invoice, network, contract, payer, amount and expiry. The contract verifies the signature and the payer's authorization. This trusts the API for the rate. The signing key has no wallet permissions. It stays in the server-side workspace record until a one-time invoice is paid or the invoice or link is closed. The API excludes it and pending approvals from browser responses.
- A passkey approval binds the action to the business contract, Testnet, nonce and expiry. A recovery file contains a private ML-DSA-44 key generated by the browser. Keep it offline. Recovery replaces the old passkey and consumes the enrolled recovery key. Set up a new backup afterward. Freezing a business blocks contract payments and transfers. An external wallet remains under its owner's control.

## Run locally

Use Node.js 22 or later. The app connects to Stellar Testnet and requires internet access.

```sh
npm ci
npm ci --prefix web
npm run dev
```

Open [localhost:5173](http://localhost:5173). The development server forwards API requests to port 3000. For a single process, run `npm run build` and `npm start` and open [localhost:3000](http://localhost:3000). Keep the same origin for a workspace.

The local API saves workspace data in `/tmp/payllar-workspaces.json` by default. Set `PAYLLAR_STORE_PATH` to a private persistent path to retain it across cleanups. Hosted storage uses `PAYLLAR_STORE=firestore` and an explicit `PAYLLAR_ORIGIN`. A storage, faucet or network failure stops the affected operation.

## Verify and deploy

```sh
npm run build
npm test
npm run verify:testnet
npm run check:business
```

The verification command reads the deployed WASM and optional recipient accounts. The business check creates a new contract and submits Testnet transactions, checks balances, and checks duplicate payment and approval rejection. The Firestore integration test runs when a local emulator is configured with `FIRESTORE_EMULATOR_HOST=127.0.0.1:8787`.

To publish changed contract code, install the Stellar CLI and the Rust target `wasm32v1-none`, run `npm run contracts:business` and then `npm run prepare:business`. This uploads the WASM, writes only the public hash and upload transaction to [deployments/business.json](deployments/business.json), and keeps local Testnet keys in the ignored `.env.testnet` file. Newly created businesses use that hash. This release starts a new ledger for each passkey. Returning testers set up a receiving wallet again. Previous invoices and schedules are outside the new ledger.

The local server checks for due payments every 15 seconds. On Cloud Run, set `PAYLLAR_SCHEDULER_EMAIL` to a dedicated Google service account and configure one Cloud Scheduler job to POST to the Cloud Run service at `/internal/schedules` every minute. Set its OIDC audience to `$PAYLLAR_ORIGIN/internal/schedules`. The API verifies the Google token, audience and sender. The worker saves a signed transaction before broadcasting and checks its hash on retry.

Firebase Hosting serves the built frontend and routes API requests to Cloud Run in us-central1. The service uses Firestore through its service identity. Each workspace and its history currently share one Firestore document. This is a Testnet deployment with a document size limit, temporary Testnet accounts and reliance on Friendbot. Testnet sponsorship, scheduled transactions and starter funding use separate ephemeral keys. Business approvals use independent transaction sources to avoid sharing a sequence with another business. Each checkout that uses a test wallet creates a fresh non-exportable browser key and funds the public address through Friendbot. The key lasts for that page only. Its funding authorization is scoped to the payment link and expires after an hour.

Payllar covers the network fee for passkey actions, checkout, scheduled payments and deposits. For wallet payments, the payer signs the prepared transaction. The API wraps that transaction in a Stellar fee bump signed by a separate sponsor, saves the signed envelope and submits it. Receipt links and confirmation checks use the outer transaction hash. The payer still needs to maintain the Stellar account minimum.

## Acknowledgments

Payllar was developed by Prisca Chidimma (@priscaa40) with AI coding assistance from Cursor Agent.
