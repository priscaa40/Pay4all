import assert from "node:assert/strict";
import test from "node:test";
import {
  applySandbox,
  createSandboxSession,
  sandboxCreateInvoice,
  sandboxPayInvoice,
  sandboxSaveWorkspace,
  splitAmount,
  type LiveState,
} from "./sandbox.js";

const MAIN = "GDTV4UQMXZIF6PZ2G7454A2ADRX4T7RE4DTFRCUHOJUYOMZTJRPKVEVB";
const TAX = "GDAPESGGIBQLS3GKFRAHFLHH34LXRA6UBLTPOWKTRF7ZPIMIOAF24MSP";
const PARTNER = "GCNX37NS3AICC6USQBTOSOKXO54GOQUEMWXGZYQAY7DLDAUIMJU7OQ3A";

function liveFixture(): LiveState {
  return {
    writeEnabled: false,
    mode: "sandbox",
    network: "Stellar Testnet",
    routerId: "CDMGQRUTM6CE3QHVPW5KONE3CVQFNJVPKWRMVUGNBYQ27D32KFAZYMYP",
    tokenId: "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC",
    feeds: {},
    accounts: {
      mainWallet: MAIN,
      taxWallet: TAX,
      partnerWallet: PARTNER,
      contractorWallet: "GBL3MEKPD37ZARZCEFU7BDMB7N6CJLDYBK7AYDVCXTWFNIYOTKZ4HGPS",
    },
    balances: {
      main: "100000000000",
      tax: "100000000000",
      partner: "100000000000",
      contractor: "0",
      payer: "0",
      routerReserve: "0",
    },
    status: {
      owner: "",
      frozen: false,
      freeze_reason: "NONE",
      circuit_broken: false,
      breaker_reason: "NONE",
      pq_nonce: "0",
      total_settled_volume: "1500000000",
      total_invoices_paid: "2",
      has_passkey: false,
    },
    splitRules: [
      { label: "MAIN", recipient: MAIN, bps: 7000 },
      { label: "TAX", recipient: TAX, bps: 2000 },
      { label: "PARTNER", recipient: PARTNER, bps: 1000 },
    ],
    oracleHealth: {
      healthy: true,
      median_price: "100000000000000",
      max_deviation_bps: 0,
      reason: "OK",
      readings: [],
    },
    invoices: [
      {
        id: "1001",
        customer: "Demo",
        memo_note: "Demo",
        amount: "1000000000",
        paid: true,
        muxedAddress: "WDEMO",
        settled_median_price: "0",
      },
    ],
    recurring: [
      {
        id: "1",
        label: "PAYROLL",
        recipient: MAIN,
        amount: "250000000",
        interval_secs: "60",
        next_due_at: "0",
        executions: 1,
        active: true,
      },
    ],
    passkey: null,
    verifiedTransactions: {
      createInvoice1001: { hash: "abc", url: "https://example.com", feeSponsored: true, detail: "demo" },
    },
    liveOnline: true,
  };
}

test("new sandbox workspaces start empty", () => {
  const session = createSandboxSession();
  const view = applySandbox(liveFixture(), session);
  assert.equal(view.invoices.length, 0);
  assert.equal(view.recurring.length, 0);
  assert.equal(view.balances.main, "0");
  assert.equal(view.status.total_settled_volume, "0");
  assert.deepEqual(view.verifiedTransactions, {});
});

test("receipts use the workspace percentages and wallets", () => {
  const live = liveFixture();
  const session = createSandboxSession();
  sandboxSaveWorkspace(live, session, {
    businessName: "Northstar",
    wallets: { main: MAIN, tax: TAX, partner: PARTNER },
    rules: [
      { label: "MAIN", recipient: MAIN, bps: 6000 },
      { label: "TAX", recipient: TAX, bps: 2500 },
      { label: "PARTNER", recipient: PARTNER, bps: 1500 },
    ],
  });
  const invoice = sandboxCreateInvoice(live, session, { customer: "Ada", amountXlm: 100, memoNote: "Design" });
  const outcome = sandboxPayInvoice(live, session, invoice.id);
  assert.equal(outcome.settled, true);
  const parts = splitAmount(1_000_000_000n, session.splitRules || []);
  assert.equal(parts.main, 600_000_000n);
  assert.equal(parts.tax, 250_000_000n);
  assert.equal(parts.partner, 150_000_000n);
  const view = applySandbox(live, session);
  assert.equal(view.splitRules[0].bps, 6000);
  assert.equal(view.accounts.mainWallet, MAIN);
});
