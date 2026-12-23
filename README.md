# Pay4All

[Open Pay4All](https://pay4all-stellar.web.app) · [Stellar Testnet payment](https://stellar.expert/explorer/testnet/tx/a5c90da2313c2c78a9ccfae1c29cadc2c22eae49ec6213fa8738e5c1c9e1e5b6)

Pay4All lets a business invoice customers, share reusable payment links and split each XLM payment across several destinations in one transaction. Each business has a separate Soroban contract. A passkey controls the contract, so the owner can approve actions using Face ID, Touch ID or another verification method supported by their device.

## Try it

1. Enter a business name and create a passkey. Sign in on the same hostname when you return.
2. Choose **Create a Pay4All wallet** or **Use my own wallet**. For an external wallet, enter an active Stellar Testnet public address or import it from Varial (Freighter). A receiving address alone cannot authorize a debit.
3. Start with 100% going to your **Business wallet**. Turn on **Set aside money in Reserve** or **Pay another recipient** to change the split. Choose **Proceed** to check all addresses and percentages, then authorize with your passkey. With a Pay4All wallet you can explicitly select a public Testnet recipient that you do not control.
4. Save a customer under **Customers** or add one while creating an invoice. **Payments** has separate tabs for one-time invoices and reusable XLM payment links. Invoices show an automatic XLM estimate when you enter a local currency amount.
5. Open checkout in another tab. Customers can sign with their own Stellar Testnet wallet or select a funded test wallet without a Pay4All account. Review the address, available XLM, amount and network fee before paying. If the supplied wallet is short, **Add test XLM** funds it through a real Testnet transfer. A top-up never approves a purchase.
6. Open the receipt on Stellar and compare the credits with the split. **Balances** shows only the business's own money. **Customer payments** shows the gross amount received before splits and excludes test funding. Recipient addresses appear in **Payment split**.
7. Open **Reserve** to transfer between balances, pay another recipient or schedule a payment. Each due payment requires approval. The business cannot schedule a payment to its own address.

The Testnet release checks include a [USD 500 invoice](https://stellar.expert/explorer/testnet/tx/431d1504638a610db1452b21125542aa21f4fd5095b6e5c9f3cf7c60e73d49fb), a [scheduled payment to another account](https://stellar.expert/explorer/testnet/tx/7a8a2988ad48befdee26c46ee2e6deb0eb349242d13fcd49a16ac52cf9c47b03), an [externally signed NGN checkout](https://stellar.expert/explorer/testnet/tx/3a8ce862a96602a63164ba0b6130eebf39b57d3b8472f18da9cfa15e40566287) and a [deposit from an external account](https://stellar.expert/explorer/testnet/tx/8780386d674eba68a9138185a0adbe13d298ffb910ac8aee1372147ed1398404).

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

Firebase Hosting serves the built frontend and routes API requests to Cloud Run in us-central1. The service uses Firestore through its service identity. Each workspace and its history currently share one Firestore document. This is a Testnet deployment with a document size limit, temporary Testnet accounts and reliance on Friendbot. Hosted sponsor and test payer keys exist only in process memory. The sponsor covers fees for business contract actions. Personal wallets show their transaction fees before signing.

## Acknowledgments

Pay4All was developed by Prisca Chidimma (@priscaa40) with AI coding assistance from Cursor Agent.
