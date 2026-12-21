# AGENTS.md — Pay4All

## Project Overview
Pay4All is a Stellar Protocol 30 ("Bell") Soroban application combining:
- Per-invoice `W...` Muxed Contract Address routing and atomic percentage splits (`contracts/pay4all_router`)
- 3-feed SEP-40 Multi-Oracle Price Guard & on-chain circuit breaker (`contracts/price_feed` x3)
- Scheduled recurring payouts
- Native Protocol 30 NIST FIPS 204 ML-DSA-44 post-quantum emergency freeze & owner recovery
- WebAuthn `secp256r1` Passkey registration and Stellar Fee-Bump sponsored transactions

## Key Commands
- `cargo test` — Run all 8 Soroban contract unit & integration tests (includes real FIPS 204 ML-DSA-44 signing via `fips204`).
- `stellar contract build` — Compile release `wasm32v1-none` contracts into `target/wasm32v1-none/release/`.
- `npm run verify:testnet` — Verify live deployed Testnet contract state via RPC (no secrets required).
- `npm run deploy:testnet` — Deploy fresh contracts to Stellar Testnet, run live E2E proofs, update `deployments/testnet.json` and local `.env`.
- `npm --prefix web run build` — Type-check and build the Vite + React frontend.
- `npm run demo` or `./scripts/demo.sh` — Start the relayer API (:3001) and web dashboard (:5173).

## Security & Repo Rules
- NEVER commit `.env` or any Stellar secret keys (`S...`) or ML-DSA private keys.
- `deployments/testnet.json` must contain ONLY public contract IDs, public addresses (`G...`), public key previews, and public transaction hashes.
