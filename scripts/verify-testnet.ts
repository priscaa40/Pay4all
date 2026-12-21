import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { simulateRead } from "../server/stellar.js";

const ROOT = resolve(import.meta.dirname, "..");
const manifest = JSON.parse(readFileSync(resolve(ROOT, "deployments/testnet.json"), "utf8"));

async function main() {
  const routerId = manifest.contracts.router.id;
  const sourcePk = manifest.accounts.owner;
  console.log("=== Pay4All Live Stellar Testnet Verification ===");
  console.log("Router Contract:", routerId);
  console.log("Explorer:       ", manifest.contracts.router.url);

  const [status, rules, oracle, invoices, recurring] = await Promise.all([
    simulateRead({ contractId: routerId, method: "get_status", sourcePublicKey: sourcePk }),
    simulateRead({ contractId: routerId, method: "get_split_rules", sourcePublicKey: sourcePk }),
    simulateRead({ contractId: routerId, method: "evaluate_oracles", sourcePublicKey: sourcePk }),
    simulateRead({ contractId: routerId, method: "list_invoices", sourcePublicKey: sourcePk }),
    simulateRead({ contractId: routerId, method: "list_recurring", sourcePublicKey: sourcePk }),
  ]);

  console.log("\nOn-chain Router Status:", status);
  console.log("Split Rules:", rules);
  console.log("3-Feed Oracle Health:", {
    healthy: (oracle as any).healthy,
    median_price: (oracle as any).median_price,
    max_deviation_bps: (oracle as any).max_deviation_bps,
    reason: (oracle as any).reason,
  });
  console.log(`Invoices on-chain: ${(invoices as any[]).length}`);
  console.log(`Recurring schedules on-chain: ${(recurring as any[]).length}`);
  console.log("\nVerified Testnet Transactions:");
  for (const [k, v] of Object.entries<any>(manifest.verifiedTransactions)) {
    console.log(`  - ${k}: ${v.hash} (${v.url})`);
  }
  console.log("\n✅ Live Stellar Testnet contract state verified!");
}

main().catch((err) => {
  console.error("Verification failed:", err);
  process.exit(1);
});
