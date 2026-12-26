# Payllar

**Your business has a plan. Now your payments do too.**

[**Launch Payllar**](https://payllar.web.app) · [Watch the demo](https://priscaa40.github.io/Payllar/Payllar-Demo.mp4) · [Verify a payment](https://stellar.expert/explorer/testnet/tx/4edf4cf1acae6164c47d754724ae5ac7ed430bf3bc7bea6ddb6d5e5041419d43) · [How to run](#how-to-run)

Payllar helps freelancers, small businesses and teams collect payments, share revenue, save towards financial goals and automate recurring expenses.

You decide how to split each sale and which funds can cover upcoming bills. When a customer pays, your business’s Soroban smart contract distributes the money in a single transaction. It also checks each scheduled payment against the terms you approved.

Use an existing Stellar wallet or create a Payllar wallet. Customers can pay without a Payllar account, and Payllar covers network fees for both sides.

Payllar runs on **[Stellar Testnet](https://stellar.expert/explorer/testnet)**. All payments settle in test XLM.

## Why Payllar?

Businesses that accept XLM still need to quote prices in familiar currencies, issue receipts and pay partners and suppliers on time.

When invoices, wallet transfers and expenses live in different places, the owner has to match payments to sales, calculate each share and keep track of upcoming bills. The business needs a way to keep paying people when the owner is offline and to recover access if they lose a device.

### What happens when a payment fills a savings goal?

In the Testnet demo, Honeycrumb Bakery set aside 10% of each sale for a new oven and paid its decorator 20%. An [earlier sale of 940 XLM](https://stellar.expert/explorer/testnet/tx/3088584ea2cfe0951df136f993851a6203689f48f76c399c5eed9da69ac52542) had already put 94 XLM towards the 100 XLM goal.

When the next customer [paid 100 XLM](https://stellar.expert/explorer/testnet/tx/4edf4cf1acae6164c47d754724ae5ac7ed430bf3bc7bea6ddb6d5e5041419d43), the contract checked how much the bakery still needed.

| Destination | Approved share | Amount received |
|---|---|---:|
| Oven reserve | 10%, capped at the goal | 6 XLM |
| Decorator | 20% | 20 XLM |
| Bakery | 70% plus the unused 4 XLM | 74 XLM |

The contract [capped the contribution at the amount still needed](contracts/business/src/lib.rs#L186-L204) and [sent the excess to the bakery](contracts/business/src/lib.rs#L477-L496). The owner didn’t have to adjust the split for this sale.

The bakery also approved a weekly delivery payment. The [15 XLM payout](https://stellar.expert/explorer/testnet/tx/5a7d694969d5bd825d8d80c040fda8faae7020927c501ba23160cd95bb160181) ran as a separate scheduled transaction.

## Features

- **Passkey authentication** — Sign in and approve instructions with Face ID, a fingerprint or your device PIN.
- **Invoices and payment links** — Invoice a specific customer or share a reusable link or QR code for repeat sales. Quote in XLM, USD, GBP, EUR or NGN.
- **Automatic payment splits** — Set a default split and adjust the percentages for a specific invoice or link when needed.
- **Reserves and savings goals** — Create named reserves, set targets and automatically save a percentage of incoming payments. Choose whether contributions stop, continue or refill after spending.
- **Transfers and scheduled payments** — Pay someone now or approve daily, weekly or monthly payments from your available Payllar balance or a named reserve. See any shortfall before the next payment is due.
- **Customer management** — Save contact details and see each customer's paid and outstanding invoices.
- **Sponsored transaction fees** — Payllar covers Stellar network fees for businesses and customers.
- **Account recovery** — Freeze your Payllar account in an emergency or use a previously saved recovery file to replace a lost passkey.
- **Transaction history** — Track payments and transfers, verify transactions on Stellar and export records as CSV.

## How to run

### Try the live application

[Open Payllar](https://payllar.web.app) in a browser that supports passkeys. You can try both sides of a sale using test XLM, even if you don't have a Stellar wallet.

1. **Set up your business.** Select **Get started with Face ID**, enter your business name and choose **Create passkey**. You can also use a fingerprint or device PIN.
2. **Choose a receiving wallet.** Select **Use my own wallet** and enter your Stellar Testnet address, or select **Create a Payllar wallet**.
3. **Set aside 20%.** Turn on **Save a share of each payment**, name the reserve and set its share to **20%**. Leave **80%** for your wallet. Review the split and approve it with your passkey.
4. **Issue an invoice.** Select **New invoice**, add or select a customer and enter **10 XLM**. Select **Proceed**, review the details and choose **Authorize with passkey**.
5. **Pay as the customer.** Select **Open checkout**. In the new tab, choose **Pay with a test wallet** and confirm **Pay 10 XLM**. Once the payment is confirmed, select **Print receipt** to keep a copy.
6. **Check the result.** Return to the business tab and open the paid invoice under **Payments**. You should see **2 XLM** in the reserve and **8 XLM** in your chosen wallet. Select **Paid 10 XLM** to verify the transaction on Stellar.

### Run locally

#### Prerequisites

- Node.js 22 or later
- npm
- Git
- An internet connection
- A browser that supports WebAuthn passkeys

#### Installation

```bash
git clone https://github.com/priscaa40/Payllar.git
cd Payllar
```

Install the backend and frontend dependencies.

```bash
npm ci
npm ci --prefix web
```

Start the application.

```bash
npm run dev
```

Open [http://localhost:5173](http://localhost:5173).

The frontend runs on port `5173` and the API runs on port `3000`.

#### Environment variables

No environment variables, API keys or private wallet credentials are required to run the application locally.

The application connects directly to Stellar Testnet and uses the deployed business contract code. Test accounts are funded through Stellar Friendbot.

Optional configuration is available in `.env.example`.

| Variable | Purpose | Default |
|---|---|---|
| `PORT` | Backend server port | `3000` |
| `PAYLLAR_STORE_PATH` | Local workspace storage | `/tmp/payllar-workspaces.json` |

Create a new passkey when running locally. Passkeys registered on the hosted application are associated with its domain.

## How Payllar uses Stellar

### Smart contract wallets

Each business has its own Soroban smart contract. The contract manages payment instructions, balances, reserves, scheduled payments and recovery.

Business owners authorize sensitive operations using WebAuthn passkeys. The contract verifies their P-256 signatures on-chain.

With either wallet option, the contract manages the business's reserves. If you receive your share in an external wallet, you can move funds into Payllar in two ways.

- To top up your available balance, open **Transfers** and select **Add funds**.
- To fund a reserve directly, open it under **Reserves**, select **Add money** and choose **External wallet**.

You approve either transfer in your external wallet.

### Payment settlement

Businesses can create invoices and payment links denominated in XLM, USD, EUR, GBP or NGN.

For local currency pricing, Payllar calculates the XLM equivalent at checkout. The customer reviews the original price and the exact XLM amount before authorizing payment.

Each checkout uses a Stellar muxed address that identifies the invoice or payment link. Once Stellar confirms the transaction, Payllar marks the invoice as paid or records a new purchase against the reusable link.

**All payments settle in native XLM.** Local currencies are used for pricing and displaying equivalent values.

### Automated payments

Business owners approve the recipient, amount, frequency and funding source of a scheduled payment once.

Cloud Scheduler triggers the hosted payment service. During local development, the API checks for due payments while it is running. The smart contract enforces the approved instructions and prevents duplicate execution.

Scheduled payments draw only from the approved Payllar balance or reserve. If that source is short or a reserve payment exceeds the business's transfer limit, the contract skips that payment. It never pulls funds from another balance or an external wallet.

### Transaction fee sponsorship

Payllar uses dedicated sponsorship accounts and Stellar fee-bump transactions to cover network fees. Customer test wallets and fee sponsorship accounts are separate.

### Account security and recovery

Owners can freeze their Payllar account with a passkey to pause checkout, transfers and scheduled payments. External wallets remain under their owners' control.

**Create a recovery file while you still have access and store it securely offline.** Anyone with the file can replace your passkey.

If the owner loses their passkey, the browser uses the recovery file to sign a request to replace it. The contract verifies the ML-DSA-44 signature, registers the new passkey and unfreezes the account. The recovery key works once. Create a fresh recovery file after regaining access.

## Verify on Stellar

The following transactions were executed on Stellar Testnet through Payllar. To reproduce the checks with a new business, see [Testing](#testing).

| Transaction | Explorer |
|---|---|
| 940 XLM sale that put 94 XLM towards the oven | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/3088584ea2cfe0951df136f993851a6203689f48f76c399c5eed9da69ac52542) |
| 100 XLM sale split into 6, 20 and 74 XLM | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/4edf4cf1acae6164c47d754724ae5ac7ed430bf3bc7bea6ddb6d5e5041419d43) |
| Scheduled 15 XLM delivery payment | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/5a7d694969d5bd825d8d80c040fda8faae7020927c501ba23160cd95bb160181) |
| Invoice priced at $500 and settled in 4,398.6979854 XLM | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/29307b49a7b1333d6f0b5e68cd37cf51160732e9351672f3223ac7576d2879cf) |
| First payment through a reusable payment link | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/d139edfe3523310019be8a2b88095de458f92eb5005a6d98f5f47023b3d72d1b) |
| Second payment through the same payment link | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/257d6cceed00e660ac8c520861b7f13c5f5f2656b7bc1236ef764682ec50cda8) |
| Automatic scheduled payment from a reserve | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/84d8ae90f7fba32c8385e0acd94d7e19feb09b624081e03ef73a02eb76af415d) |
| Automatic replenishment of a savings goal | [View transaction ↗](https://stellar.expert/explorer/testnet/tx/20edb1913729bd20dafe9084ecf1c1483eb67beefbb615cf03adc991a74849b7) |

### Freeze and recovery

The [recovery check](scripts/check-recovery.ts) used a [separate Testnet business](https://stellar.expert/explorer/testnet/contract/CATH7PG5LVYNTGKNYWUMQPMAH5RXZOVDF46HMZ4X6PAZMOMPZJJYEKVF) running the same contract code.

| Check | Stellar Testnet evidence |
|---|---|
| Set up the account | [Deploy the business contract](https://stellar.expert/explorer/testnet/tx/839e000a97f160c32ebe1ff524eeb8d05364e67460bbe504fa08629685a1dfe9) · [Register the recovery public key](https://stellar.expert/explorer/testnet/tx/db49fb88b41989c202bfc85b4a59905a5d9a0d4cfed5641d4e445b761703373f) |
| Freeze the account | [Approve the emergency freeze](https://stellar.expert/explorer/testnet/tx/133d8db9f33676cc1a1a3174bf7b9a6de598df7475dc4ab75d178ace9750dfed) |
| Replace the owner key | [Recover with ML-DSA-44](https://stellar.expert/explorer/testnet/tx/c095d28e253466fdba353429afe3f334809af035f735e0c8bb90142b4b3c5426) |
| Confirm access | [Set a 1 XLM reserve transfer limit with the replacement key](https://stellar.expert/explorer/testnet/tx/80d9800b49e920df27c97e2fe8686f3524c1c2e5729692a001880cb67c418a6b) |

The contract rejected the same limit change while frozen and again when signed by the old key after recovery. These checks stopped at Stellar preflight, so they have no transaction hashes.

### Deployment

Each business receives a separate contract address during onboarding. The [deployment manifest](deployments/business.json) identifies the shared [business contract](contracts/business/src/lib.rs) by its WASM hash and upload transaction.

**Business contract WASM hash**

```text
eb5d1bd2f8039613ad0c351cfed862ce29ef491b462ab802d55d11fe2f012784
```

## Technology stack

| Component | Technology |
|---|---|
| Frontend | React, TypeScript, Vite |
| Backend | Node.js, Express, TypeScript |
| Smart contracts | Rust, Soroban |
| Blockchain | Stellar Testnet |
| Authentication | WebAuthn, SimpleWebAuthn |
| Wallet integration | Stellar SDK, Varial |
| Exchange rates | Coinbase, Kraken, Bitstamp and Frankfurter |
| Account recovery | ML-DSA-44 |
| Workspace storage | Cloud Firestore when hosted, a local JSON file during development |
| Hosting | Firebase Hosting, Google Cloud Run |
| Scheduled execution | Google Cloud Scheduler |

## Project structure

```text
Payllar/
├── contracts/
│   ├── business/          Business wallet and payment logic
│   ├── payllar_router/    Independent payment routing contract
│   └── price_feed/        Price feed contract
├── deployments/           Public Testnet deployment information
├── scripts/               Deployment and verification scripts
├── server/                API, authentication and transaction services
├── web/                   Frontend application
├── firebase.json          Firebase Hosting configuration
└── package.json           Project scripts and dependencies
```

The live application uses the business contract for its payment workflows.

## Testing

After [installing the dependencies](#installation), run the build before the tests so the HTTP checks can serve the compiled web app.

| Command | What it checks | Submits Testnet transactions |
|---|---|---|
| `npm run build` | Builds the web app and compiles the API | No |
| `npm test` | Runs the server and frontend tests, including HTTP checks | No |
| `npm run verify:testnet` | Reads the deployed business contract code and recipient accounts | No |
| `npm run check:business` | Exercises payments, reserves and schedules | Yes |
| `npm run check:recovery` | Exercises emergency freeze and passkey recovery | Yes |

The Firestore integration test runs when `FIRESTORE_EMULATOR_HOST` points to a running local emulator, such as `127.0.0.1:8787`. Otherwise, the suite skips that test.

The two checks that submit transactions each deploy a disposable business contract on Stellar Testnet. They use temporary signing keys and print public transaction hashes.

Run the Rust contract tests with the Rust toolchain installed.

```bash
cargo test --workspace
```

## Current status

Payllar is functional on Stellar Testnet, including passkey authorization, payment collection, automatic splits, savings goals, scheduled payments and transaction fee sponsorship.

The current deployment uses Testnet assets and depends on Stellar Testnet infrastructure and Friendbot availability. Mainnet deployment and production security auditing remain future work.

## Built for

[Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)

## License

Payllar is available under the [MIT License](LICENSE).
