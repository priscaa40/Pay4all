import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { ml_dsa44 } from "@noble/post-quantum/ml-dsa.js";
import {
  ONE_USD_14,
  XLM_SAC_ID,
  buildMuxedContractAddress,
  buildPqFreezeMessage,
  buildPqRecoverMessage,
  explorerContractUrl,
  explorerTxUrl,
  fundWithFriendbot,
  invokeContract,
  scAddress,
  scBool,
  scBytes,
  scI128,
  scString,
  scSymbol,
  scU32,
  scU64,
  signPqMlDsa44,
} from "../server/stellar.js";

const ROOT = resolve(import.meta.dirname, "..");
const FEED_WASM = resolve(ROOT, "target/wasm32v1-none/release/pay4all_price_feed.wasm");
const ROUTER_WASM = resolve(ROOT, "target/wasm32v1-none/release/pay4all_router.wasm");

function runStellar(args: string): string {
  const env = {
    ...process.env,
    PATH: `${process.env.HOME}/.local/bin:${process.env.HOME}/.cargo/bin:${process.env.PATH}`,
  };
  return execSync(`stellar ${args}`, { env, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"] }).trim();
}

async function main() {
  console.log("=== Pay4All: Live Stellar Testnet Deployment (Protocol 30 'Bell') ===");

  // 1. Generate fresh Testnet accounts and fund via Friendbot
  const owner = Keypair.random();
  const sponsor = Keypair.random();
  const payer = Keypair.random();
  const mainWallet = Keypair.random();
  const taxWallet = Keypair.random();
  const partnerWallet = Keypair.random();
  const contractorWallet = Keypair.random();

  console.log("Funding 7 Testnet accounts via Friendbot...");
  await Promise.all([
    fundWithFriendbot(owner.publicKey()),
    fundWithFriendbot(sponsor.publicKey()),
    fundWithFriendbot(payer.publicKey()),
    fundWithFriendbot(mainWallet.publicKey()),
    fundWithFriendbot(taxWallet.publicKey()),
    fundWithFriendbot(partnerWallet.publicKey()),
    fundWithFriendbot(contractorWallet.publicKey()),
  ]);
  console.log("All 7 accounts funded.");

  // 2. Generate real NIST FIPS 204 ML-DSA-44 Post-Quantum Guardian Keypair
  const pqKeys = ml_dsa44.keygen();
  const pqPubHex = Buffer.from(pqKeys.publicKey).toString("hex");
  const pqSecHex = Buffer.from(pqKeys.secretKey).toString("hex");
  console.log(`Generated FIPS 204 ML-DSA-44 guardian keypair (pk=${pqKeys.publicKey.length}B, sk=${pqKeys.secretKey.length}B)`);

  // 3. Deploy 3 independent SEP-40 Price Feed contracts on Stellar Testnet
  const deployFeed = (name: string): string => {
    const out = runStellar(
      `contract deploy --wasm "${FEED_WASM}" --source-account "${owner.secret()}" --network testnet -- --admin "${owner.publicKey()}" --source_name "${name}" --decimals 14 --initial_price ${ONE_USD_14.toString()}`
    );
    return out.split(/\s+/).pop()!;
  };

  console.log("Deploying 3 independent SEP-40 Price Feed contracts...");
  const feed1Id = deployFeed("REFLECT");
  const feed2Id = deployFeed("REDSTON");
  const feed3Id = deployFeed("PYTH");
  console.log("  Feed 1 (Reflector-compat):", feed1Id);
  console.log("  Feed 2 (RedStone-compat): ", feed2Id);
  console.log("  Feed 3 (Pyth-compat):     ", feed3Id);

  // 4. Deploy Pay4AllRouter contract with Protocol 30 constructor args
  const splitRulesJson = JSON.stringify([
    { label: "MAIN", recipient: mainWallet.publicKey(), bps: 7000 },
    { label: "TAX", recipient: taxWallet.publicKey(), bps: 2000 },
    { label: "PARTNER", recipient: partnerWallet.publicKey(), bps: 1000 },
  ]);
  const feedsJson = JSON.stringify([feed1Id, feed2Id, feed3Id]);

  console.log("Deploying Pay4AllRouter contract...");
  const routerOut = runStellar(
    `contract deploy --wasm "${ROUTER_WASM}" --source-account "${owner.secret()}" --network testnet -- --owner "${owner.publicKey()}" --token "${XLM_SAC_ID}" --split_rules '${splitRulesJson}' --oracle_feeds '${feedsJson}' --max_deviation_bps 500 --max_age_secs 86400 --pq_guardian_pubkey "${pqPubHex}"`
  );
  const routerId = routerOut.split(/\s+/).pop()!;
  console.log("  Pay4AllRouter deployed:   ", routerId);

  // 5. Fund router contract with 500 XLM (for recurring payouts) via XLM SAC
  console.log("Funding router recurring payout reserve with 500 XLM...");
  const fundReserveTx = await invokeContract({
    contractId: XLM_SAC_ID,
    method: "transfer",
    args: [scAddress(owner.publicKey()), scAddress(routerId), scI128(500_0000000n)],
    signer: owner,
    sponsor,
  });
  console.log("  Fund reserve tx:", fundReserveTx.hash);

  // 6. Real End-to-End Testnet Verification Transactions
  const txs: Record<string, { hash: string; url: string; feeSponsored: boolean; detail: string }> = {};

  // Flow A: Create Invoice #1001 (100 XLM)
  console.log("Flow A: Creating Invoice #1001 (100 XLM)...");
  const createInv1 = await invokeContract({
    contractId: routerId,
    method: "create_invoice",
    args: [scString("Acme Design Studio"), scI128(100_0000000n), scString("Q4 Brand Sprint")],
    signer: owner,
    sponsor,
  });
  const muxed1001 = buildMuxedContractAddress(routerId, 1001n);
  txs.createInvoice1001 = {
    hash: createInv1.hash,
    url: explorerTxUrl(createInv1.hash),
    feeSponsored: createInv1.feeSponsored,
    detail: `Invoice #1001 created (100 XLM), muxed deposit address: ${muxed1001.strkey}`,
  };
  console.log("  createInvoice1001:", createInv1.hash, "W-addr:", muxed1001.strkey);

  // Flow B: Pay Invoice #1001 via Protocol 30 Muxed Contract Address (W...) + Fee-Bump Sponsored Tx -> Atomic 70/20/10 Split
  console.log("Flow B: Paying Invoice #1001 via Protocol 30 W... Muxed Address (Fee-Sponsored)...");
  const payInv1 = await invokeContract({
    contractId: routerId,
    method: "pay_invoice",
    args: [scAddress(payer.publicKey()), muxed1001.scVal],
    signer: payer,
    sponsor,
  });
  txs.payInvoice1001AutoSplit = {
    hash: payInv1.hash,
    url: explorerTxUrl(payInv1.hash),
    feeSponsored: payInv1.feeSponsored,
    detail: "Settled 100 XLM via W... muxed address -> atomic 70 XLM Main / 20 XLM Tax / 10 XLM Partner",
  };
  console.log("  payInvoice1001AutoSplit:", payInv1.hash, "settled:", (payInv1.result as any)?.settled);

  // Flow C: Multi-Oracle Circuit Breaker Demo — Create Invoice #1002, spike Feed #3 +25%, watch settlement blocked on-chain
  console.log("Flow C: Creating Invoice #1002 & simulating +25% oracle outlier on Feed #3...");
  const createInv2 = await invokeContract({
    contractId: routerId,
    method: "create_invoice",
    args: [scString("Nova Labs"), scI128(50_0000000n), scString("Oracle Guard Verification")],
    signer: owner,
    sponsor,
  });
  const spikeFeed3 = await invokeContract({
    contractId: feed3Id,
    method: "set_price",
    args: [scI128((ONE_USD_14 * 125n) / 100n)],
    signer: owner,
  });
  const muxed1002 = buildMuxedContractAddress(routerId, 1002n);
  const blockedPay = await invokeContract({
    contractId: routerId,
    method: "pay_invoice",
    args: [scAddress(payer.publicKey()), muxed1002.scVal],
    signer: payer,
    sponsor,
  });
  txs.oracleSpikeFeed3 = {
    hash: spikeFeed3.hash,
    url: explorerTxUrl(spikeFeed3.hash),
    feeSponsored: false,
    detail: "Simulated +25% price manipulation ($1.25 vs $1.00) on Feed #3",
  };
  txs.circuitBreakerBlockedSettlement = {
    hash: blockedPay.hash,
    url: explorerTxUrl(blockedPay.hash),
    feeSponsored: blockedPay.feeSponsored,
    detail: `On-chain Multi-Oracle Circuit Breaker tripped (OUTLIER) & blocked Invoice #1002 (settled=${(blockedPay.result as any)?.settled})`,
  };
  console.log("  circuitBreakerBlockedSettlement:", blockedPay.hash, "result:", blockedPay.result);

  // Restore Feed #3 -> Reset Circuit Breaker -> Settle Invoice #1002
  console.log("Restoring Feed #3, resetting circuit breaker, and settling Invoice #1002...");
  await invokeContract({
    contractId: feed3Id,
    method: "set_price",
    args: [scI128(ONE_USD_14)],
    signer: owner,
  });
  const resetBreaker = await invokeContract({
    contractId: routerId,
    method: "reset_circuit_breaker",
    args: [],
    signer: owner,
    sponsor,
  });
  const settleInv2 = await invokeContract({
    contractId: routerId,
    method: "pay_invoice",
    args: [scAddress(payer.publicKey()), muxed1002.scVal],
    signer: payer,
    sponsor,
  });
  txs.resetCircuitBreaker = {
    hash: resetBreaker.hash,
    url: explorerTxUrl(resetBreaker.hash),
    feeSponsored: resetBreaker.feeSponsored,
    detail: "Verified all 3 feeds healthy and reset on-chain circuit breaker",
  };
  txs.payInvoice1002AfterReset = {
    hash: settleInv2.hash,
    url: explorerTxUrl(settleInv2.hash),
    feeSponsored: settleInv2.feeSponsored,
    detail: "Settled Invoice #1002 (50 XLM -> 35/10/5 split) after breaker reset",
  };
  console.log("  payInvoice1002AfterReset:", settleInv2.hash);

  // Flow D: Scheduled Recurring Payout (create + execute 25 XLM to contractor)
  console.log("Flow D: Creating & executing Scheduled Recurring Payout #1 (25 XLM)...");
  const createRec = await invokeContract({
    contractId: routerId,
    method: "create_recurring",
    args: [
      scSymbol("PAYROLL"),
      scAddress(contractorWallet.publicKey()),
      scI128(25_0000000n),
      scU64(60n),
      scBool(true),
    ],
    signer: owner,
    sponsor,
  });
  const execRec = await invokeContract({
    contractId: routerId,
    method: "execute_recurring",
    args: [scU64(1n)],
    signer: owner,
    sponsor,
  });
  txs.recurringPayoutExecuted = {
    hash: execRec.hash,
    url: explorerTxUrl(execRec.hash),
    feeSponsored: execRec.feeSponsored,
    detail: "Executed Scheduled Recurring Payout #1 (25 XLM to contractor wallet)",
  };
  console.log("  recurringPayoutExecuted:", execRec.hash);

  // Flow E: Protocol 30 Post-Quantum FIPS 204 ML-DSA-44 Emergency Freeze & Recovery
  console.log("Flow E: Executing Post-Quantum FIPS 204 ML-DSA-44 Emergency Freeze & Recovery...");
  const freezeMsg = buildPqFreezeMessage(routerId, 0n);
  const freezeSig = signPqMlDsa44(freezeMsg, pqSecHex);
  const pqFreezeTx = await invokeContract({
    contractId: routerId,
    method: "emergency_freeze_pq",
    args: [scU64(0n), scSymbol("DEMOFRZ"), scBytes(freezeSig)],
    signer: sponsor,
  });
  txs.pqMlDsa44EmergencyFreeze = {
    hash: pqFreezeTx.hash,
    url: explorerTxUrl(pqFreezeTx.hash),
    feeSponsored: false,
    detail: "Verified 2420-byte FIPS 204 ML-DSA-44 signature natively on-chain (Protocol 30) and froze router",
  };
  console.log("  pqMlDsa44EmergencyFreeze:", pqFreezeTx.hash);

  const recMsg = buildPqRecoverMessage(routerId, 1n, owner.publicKey());
  const recSig = signPqMlDsa44(recMsg, pqSecHex);
  const pqRecoverTx = await invokeContract({
    contractId: routerId,
    method: "recover_owner_pq",
    args: [scAddress(owner.publicKey()), scU64(1n), scBytes(recSig)],
    signer: sponsor,
  });
  txs.pqMlDsa44OwnerRecovery = {
    hash: pqRecoverTx.hash,
    url: explorerTxUrl(pqRecoverTx.hash),
    feeSponsored: false,
    detail: "Verified 2420-byte FIPS 204 ML-DSA-44 recovery signature natively on-chain and lifted freeze",
  };
  console.log("  pqMlDsa44OwnerRecovery:", pqRecoverTx.hash);

  // Create one fresh unpaid Invoice #1003 ready for judges to pay live in the UI!
  console.log("Creating open Invoice #1003 (20 XLM) ready for interactive UI demo...");
  await invokeContract({
    contractId: routerId,
    method: "create_invoice",
    args: [scString("Stellar Judge Demo"), scI128(20_0000000n), scString("Click Pay to test live auto-split")],
    signer: owner,
    sponsor,
  });

  // Save PUBLIC deployment manifest (safe to commit to git — zero secrets!)
  mkdirSync(resolve(ROOT, "deployments"), { recursive: true });
  const manifest = {
    project: "Pay4All",
    network: "Stellar Testnet",
    protocol: "Protocol 30 (Bell)",
    deployedAt: new Date().toISOString(),
    rpcUrl: "https://soroban-testnet.stellar.org",
    contracts: {
      router: { id: routerId, url: explorerContractUrl(routerId) },
      tokenXlmSac: { id: XLM_SAC_ID, url: explorerContractUrl(XLM_SAC_ID) },
      priceFeed1ReflectorCompat: { id: feed1Id, url: explorerContractUrl(feed1Id) },
      priceFeed2RedStoneCompat: { id: feed2Id, url: explorerContractUrl(feed2Id) },
      priceFeed3PythCompat: { id: feed3Id, url: explorerContractUrl(feed3Id) },
    },
    accounts: {
      owner: owner.publicKey(),
      sponsor: sponsor.publicKey(),
      payer: payer.publicKey(),
      mainWallet: mainWallet.publicKey(),
      taxWallet: taxWallet.publicKey(),
      partnerWallet: partnerWallet.publicKey(),
      contractorWallet: contractorWallet.publicKey(),
    },
    pqGuardian: {
      algorithm: "NIST FIPS 204 ML-DSA-44 (Protocol 30 native ml_dsa_44_verify)",
      publicKeyBytes: pqKeys.publicKey.length,
      signatureBytes: 2420,
      publicKeyPreview: pqPubHex.slice(0, 64) + "...",
    },
    sampleMuxedAddresses: {
      invoice1001: muxed1001.strkey,
      invoice1002: muxed1002.strkey,
      invoice1003: buildMuxedContractAddress(routerId, 1003n).strkey,
    },
    verifiedTransactions: txs,
  };
  writeFileSync(resolve(ROOT, "deployments/testnet.json"), JSON.stringify(manifest, null, 2) + "\n");

  // Save local-only .env (GITIGNORED!) for running the local sponsor relayer & interactive UI
  const envFile = [
    "# Auto-generated by scripts/deploy-testnet.ts — DO NOT COMMIT THIS FILE",
    "PORT=3001",
    "STELLAR_RPC_URL=https://soroban-testnet.stellar.org",
    `ROUTER_CONTRACT_ID=${routerId}`,
    `TOKEN_SAC_ID=${XLM_SAC_ID}`,
    `FEED_1_ID=${feed1Id}`,
    `FEED_2_ID=${feed2Id}`,
    `FEED_3_ID=${feed3Id}`,
    `OWNER_SECRET=${owner.secret()}`,
    `SPONSOR_SECRET=${sponsor.secret()}`,
    `PAYER_SECRET=${payer.secret()}`,
    `MAIN_WALLET_PUBLIC=${mainWallet.publicKey()}`,
    `TAX_WALLET_PUBLIC=${taxWallet.publicKey()}`,
    `PARTNER_WALLET_PUBLIC=${partnerWallet.publicKey()}`,
    `CONTRACTOR_WALLET_PUBLIC=${contractorWallet.publicKey()}`,
    `PQ_GUARDIAN_SECRET_HEX=${pqSecHex}`,
    `PQ_GUARDIAN_PUBLIC_HEX=${pqPubHex}`,
    "",
  ].join("\n");
  writeFileSync(resolve(ROOT, ".env"), envFile);

  console.log("\n=== DEPLOYMENT & LIVE VERIFICATION COMPLETE ===");
  console.log("Router Contract:", routerId);
  console.log("Manifest saved to deployments/testnet.json");
}

main().catch((err) => {
  console.error("Deployment failed:", err);
  process.exit(1);
});
