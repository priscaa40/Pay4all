# Pay4All

[Open Pay4All](https://pay4all-stellar.web.app) · [Sponsored 10,001 XLM payment on Stellar Testnet](https://stellar.expert/explorer/testnet/tx/31af0d4af672476959382dee8c1ac8a4a01c71886d8148903e76faaea13cf1a2)

Pay4All lets a business invoice customers, share reusable payment links and split each XLM payment across several destinations in one transaction. Each business has a separate Soroban contract. A passkey controls the contract, so the owner can approve actions using Face ID, Touch ID or another verification method supported by their device.

## Try it

1. Choose **Get started with Face ID**, enter a business name and create a passkey. Use **Sign in** when you return to the same hostname. You can switch between **Sign in** and **Sign up** on either form.
2. Choose **Create a Pay4All wallet** or **Use my own wallet**. For an external wallet, enter an active Stellar Testnet public address or import it from Varial (Freighter). A receiving address alone cannot authorize a debit.
3. Start with 100% going to your **Business wallet**. Turn on **Set aside money in Reserve** or **Pay another recipient** to change the split. Choose **Proceed** to check all addresses and percentages, then authorize with your passkey. With a Pay4All wallet you can explicitly select a public Testnet recipient that you do not control.
4. Save a customer under **Customers** or add one while creating an invoice. **Payments** has separate tabs for one-time invoices and reusable XLM payment links. Invoices show an automatic XLM estimate when you enter a local currency amount.
5. Open checkout in another tab. Customers can sign with their own Stellar Testnet wallet or select a funded test wallet without a Pay4All account. The wallet menu shows spendable XLM and the address. Pay4All covers the network fee. If the supplied wallet is short, **Add test XLM** funds it through a real Testnet transfer. A top-up never approves a purchase.
6. Open the receipt on Stellar and compare the credits with the split. **Total balance** combines the Business wallet and Reserve. Select **Show exact amounts** to see all seven decimal places when needed. **Payments** shows the amount received before splits and the unpaid invoice count. It excludes starter funds. Recipient addresses appear in **Payment split**.
7. Open **Reserve** to transfer between balances, pay another recipient or schedule a payment. Each due payment requires approval. The business cannot schedule a payment to its own address.

The Testnet release checks include a [sponsored USD 500 invoice](https://stellar.expert/explorer/testnet/tx/0b21e44968284698ad1f0258614d01140ea112cf732ab6085e06a7b9d344d07a), a [scheduled payment to another account](https://stellar.expert/explorer/testnet/tx/edd7710eb3bdc4a1ee8e18aae38d6dbb0bcd2ac555edeb6a96ebc6dc45e5d2e0), an [externally signed NGN checkout](https://stellar.expert/explorer/testnet/tx/a8d81525a5b31da9c6a788bc5f913c66fc6ee79a06af139ec32812e90a81ff02) and a [deposit from an external account](https://stellar.expert/explorer/testnet/tx/07a1f0d7af61738deaf22cd9aaa8e766b8241ee03548298d5e3e33a497cbff58).

## How money moves

- The contract in [contracts/business](contracts/business/src/lib.rs) holds the Pay4All wallet and tracks Reserve separately. Reserve is a balance inside the contract. The available Business wallet balance excludes Reserve. An external Business address receives its share directly. Adding funds from that address requires its wallet signature. Outgoing transfers from Reserve require the business passkey.
- Each invoice stores an immutable split with up to eight destinations. The contract checks a muxed contract address, a payment reference, the invoice status and any signed conversion before settling. It assigns the last fractional stroops to Business. Customer names and notes stay off the ledger. Anyone with a checkout link can read its note.
- A normal invoice settles once. A reusable XLM link uses a fresh reference for each purchase. The API saves the transaction before submission, checks its hash and result on Stellar and reconciles outstanding attempts. Stellar RPC preflight estimates resources and reads contract data. Only a confirmed transaction can create a receipt.
- For USD, EUR, GBP and NGN invoices the API checks fresh XLM/USD readings from Coinbase, Kraken and Bitstamp. It rejects missing or stale readings and prices more than 5% from the median. Frankfurter provides the additional FX conversion. The original amount and currency stay fixed on the invoice. The due date is a payment reminder. The XLM amount is recalculated at checkout using market data cached for up to 45 seconds. Each payment approval is valid for up to 150 seconds. Expiry requires reviewing the new amount. Exact XLM invoices and links use a fixed number of stroops.
- The business authorizes an invoice-specific public key when issuing a fiat invoice. The API signs the conversion for that invoice, network, contract, payer, amount and expiry. The contract verifies the signature and the payer's authorization. This trusts the API for the rate. The signing key has no wallet permissions. It stays in the server-side workspace record until the invoice is paid or voided. The API excludes it and pending approvals from browser responses.
- A passkey approval binds the action to the business contract, Testnet, nonce and expiry. A recovery file contains a private ML-DSA-44 key generated by the browser. Keep it offline. Recovery replaces the old passkey and consumes the enrolled recovery key. Set up a new backup afterward. Freezing a business blocks contract payments and transfers. An external wallet remains under its owner's control.

## Run locally

Use Node.js 22 or later. The app connects to Stellar Testnet and requires internet access.

```sh
npm ci
npm ci --prefix web
npm run dev
```

Open [localhost:5173](http://localhost:5173). The development server forwards API requests to port 3000. For a single process, run `npm run build` and `npm start` and open [localhost:3000](http://localhost:3000). Keep the same origin for a workspace.

The local API saves workspace data in `/tmp/pay4all-workspaces.json` by default. Set `PAY4ALL_STORE_PATH` to a private persistent path to retain it across cleanups. Hosted storage uses `PAY4ALL_STORE=firestore` and an explicit `PAY4ALL_ORIGIN`. A storage, faucet or network failure stops the affected operation.

## Verify and deploy

```sh
npm run build
npm test
npm run verify:testnet
npm run check:business
```

The verification command reads the deployed WASM and optional recipient accounts. The business check creates a new contract and submits Testnet transactions, checks balances, and checks duplicate payment and approval rejection. The Firestore integration test runs when a local emulator is configured with `FIRESTORE_EMULATOR_HOST=127.0.0.1:8787`.

To publish changed contract code, install the Stellar CLI and the Rust target `wasm32v1-none`, run `npm run contracts:business` and then `npm run prepare:business`. This uploads the WASM, writes only the public hash and upload transaction to [deployments/business.json](deployments/business.json), and keeps local Testnet keys in the ignored `.env.testnet` file. Newly created businesses use that hash. This release starts a new ledger for each passkey. Returning testers set up a receiving wallet again. Previous invoices and schedules are outside the new ledger.

Firebase Hosting serves the built frontend and routes API requests to Cloud Run in us-central1. The service uses Firestore through its service identity. Each workspace and its history currently share one Firestore document. This is a Testnet deployment with a document size limit, temporary Testnet accounts and reliance on Friendbot. The hosted sponsor and starter funding accounts use separate keys held in process memory. Each checkout that uses a test wallet creates a fresh non-exportable browser key and funds the public address through Friendbot. The key lasts for that page only. Its funding authorization is scoped to the payment link and expires after an hour.

Pay4All covers the network fee for passkey actions, checkout and Reserve deposits. For wallet payments, the payer signs the prepared transaction. The API wraps that transaction in a Stellar fee bump signed by a separate sponsor, saves the signed envelope and submits it. Receipt links and confirmation checks use the outer transaction hash. The payer still needs to maintain the Stellar account minimum.

## Acknowledgments

Pay4All was developed by Prisca Chidimma (@priscaa40) with AI coding assistance from Cursor Agent.
