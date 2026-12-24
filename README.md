# Payllar

**Get paid. Manage your money. Pay others.**

[**Launch Payllar ↗**](https://payllar.web.app) · [Stellar Testnet](https://stellar.expert/explorer/testnet) · [View a transaction](https://stellar.expert/explorer/testnet/tx/29307b49a7b1333d6f0b5e68cd37cf51160732e9351672f3223ac7576d2879cf)

Payllar is a business payment platform built on Stellar that helps freelancers, small businesses and teams collect payments, automatically distribute earnings, save towards financial goals and manage outgoing payments.

Business owners can create a wallet, sign in and authorize transactions using Face ID, Touch ID or their device passcode. Payllar also covers Stellar network fees for businesses and their customers.

## Why Payllar?

Getting paid is only one part of running a business.

Every payment received may have several commitments attached to it. A percentage belongs to a business partner, another goes towards operating expenses, and some needs to be saved for future purchases.

Payllar lets businesses decide where their money should go before it arrives.

For example, a business receiving 1,000 XLM could automatically distribute it like this.

| Destination | Allocation | Amount |
|---|---:|---:|
| Available balance | 60% | 600 XLM |
| Business partner | 20% | 200 XLM |
| Equipment reserve | 15% | 150 XLM |
| Emergency reserve | 5% | 50 XLM |

The customer makes one payment. The smart contract handles the entire distribution in a single transaction.

## Features

- **Passkey authentication** — Create a wallet and authorize transactions using your device's existing security features.
- **Invoices and payment links** — Create personalized invoices or reusable payment links with shareable URLs and QR codes.
- **Automatic payment splits** — Distribute incoming payments across multiple recipients and reserves.
- **Reserves and savings goals** — Create named reserves, set targets and automatically save a percentage of incoming payments. Choose whether contributions stop, continue or refill after spending.
- **Scheduled payments** — Authorize recurring payments once and have them execute automatically from your available balance or a selected reserve.
- **Customer management** — Save customer details and reuse them when creating invoices.
- **Sponsored transaction fees** — Payllar covers Stellar network fees for businesses and customers.
- **Account recovery** — Protect access to your wallet with a recovery file and emergency freeze functionality.
- **Transaction history** — Track payments and transfers, verify transactions on Stellar and export records as CSV.

## How to run

### Try the live application

**[https://payllar.web.app](https://payllar.web.app)**

Payllar currently runs on Stellar Testnet. All payments, transfers and scheduled transactions execute on the network using test XLM.

You do not need an existing Stellar wallet to get started.

1. Select **Get started with Face ID** and enter your business name.
2. Create a passkey using your device's preferred authentication method.
3. Choose **Create a Payllar wallet** or provide your existing Stellar Testnet receiving address.
4. Configure your payment split and authorize it with your passkey.
5. Navigate to **Payments** and create an invoice or payment link.
6. Open the checkout link and select **Pay with a test wallet** or connect your own Testnet wallet.
7. Complete the payment and return to your dashboard to see how the funds were distributed.

You can also create reserves, schedule payments and inspect individual transactions through the Stellar explorer.

We recommend using Chrome or another browser with passkey support.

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

Businesses can also receive payments directly into an existing Stellar wallet.

### Payment settlement

Businesses can create invoices and payment links denominated in XLM, USD, EUR, GBP or NGN.

For local currency pricing, Payllar calculates the current XLM equivalent at checkout. The customer reviews the exact amount before authorizing payment.

**All payments settle in native XLM.** Local currencies are used for pricing and displaying equivalent values.

### Automated payments

Business owners approve the recipient, amount, frequency and funding source of a scheduled payment once.

A scheduler triggers the payment when it becomes due. The smart contract enforces the approved instructions and prevents duplicate execution.

If the selected balance is insufficient, the payment is skipped. Funds in other balances remain untouched.

### Transaction fee sponsorship

Payllar uses dedicated sponsorship accounts and Stellar fee-bump transactions to cover network fees. Customer test wallets and fee sponsorship accounts are separate.

### Account security and recovery

Owners can freeze their Payllar account with a passkey to stop payments and scheduled transfers. They can also create a recovery file in the browser and store it offline.

If the owner loses their passkey, the browser uses the recovery file to sign a request to replace it. The contract verifies the ML-DSA-44 signature, registers the new passkey and unfreezes the account. The recovery key works once. Create a fresh recovery file after regaining access.

## Verify on Stellar

The following transactions were executed on Stellar Testnet through Payllar.

| Transaction | Explorer |
|---|---|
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
| Account recovery | ML-DSA-44 |
| Database | Cloud Firestore |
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

Build the application and run the automated tests.

```bash
npm run build
npm test
```

Verify the deployed Stellar Testnet contract and recipient accounts.

```bash
npm run verify:testnet
```

Run the end-to-end business contract checks against Stellar Testnet.

```bash
npm run check:business
```

To verify freezing and recovery independently, run this command from the repository root.

```bash
npm run check:recovery
```

The check deploys a disposable contract on Stellar Testnet and prints the public transaction hashes. It uses temporary signing keys in memory. To try device passkeys, use the [live application](https://payllar.web.app).

Run the Rust contract tests with the Rust toolchain installed.

```bash
cargo test --workspace
```

## Current status

Payllar is functional on Stellar Testnet, including passkey authorization, payment collection, automatic splits, savings goals, scheduled payments and transaction fee sponsorship.

The current deployment uses Testnet assets and depends on Stellar Testnet infrastructure and Friendbot availability. Mainnet deployment and production security auditing remain future work.

## Built for

[Stellar Hacks: Full Orbit](https://dorahacks.io/hackathon/stellar-hacks-full-orbit/detail)

## Author

**Prisca Chidimma** — [@priscaa40](https://github.com/priscaa40)

Developed with AI-assisted coding tools.

## License

Payllar is available under the [MIT License](LICENSE).
