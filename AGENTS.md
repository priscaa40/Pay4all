# Pay4All

Pay4All runs on Stellar Testnet. Each business uses the Soroban contract in `contracts/business` for passkey approvals, invoice splits, Reserve, schedules and ML-DSA-44 recovery. The API and web app use the same Testnet workflow in development and on Firebase.

- Use real network transactions. Do not add simulated data, old compatibility routes or substitute results when integrations fail.
- Never commit .env files, Stellar secret keys or ML-DSA private keys. Deployment manifests must contain public data only.
- Keep the branch separate from main and use a descriptive branch name without a tool prefix.
- Run `npm run build` before `npm test` to include the built SPA in the HTTP checks.
- `npm run dev` runs the API on port 3000 and the web app on port 5173.
- `npm run verify:testnet` reads the business WASM and recipient accounts. `npm run check:business` creates and exercises a disposable Testnet business.
- `npm run contracts:business` builds the current contract. `npm run prepare:business` uploads that code to Stellar Testnet and updates deployments/business.json.
- `cargo test` also covers the independent router and price feed contract tests. These are separate from the hosted business payment flow.
