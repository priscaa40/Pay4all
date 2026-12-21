import assert from "node:assert/strict";
import test from "node:test";
import {
  applySandbox,
  checkoutPayload,
  createSandboxSession,
  csvReport,
  sandboxCancelRecurring,
  sandboxCreateInvoice,
  sandboxCreateLink,
  sandboxCreateRecurring,
  sandboxExecuteRecurring,
  sandboxFillVault,
  sandboxFreeze,
  sandboxPayInvoice,
  sandboxPayLink,
  sandboxRecover,
  sandboxRefundInvoice,
  sandboxSaveWorkspace,
  sandboxSetSpendingLimit,
  sandboxSimulateDue,
  sandboxTopUpCustomer,
  sandboxTransferToVault,
  sandboxVoidInvoice,
  splitAmount,
  type LiveState,
} from "./sandbox.js";
import { isStellarAddress } from "./validate.js";

process.env.PAY4ALL_STORE_PATH = `/tmp/pay4all-test-${process.pid}.json`;

const MAIN = "GDTV4UQMXZIF6PZ2G7454A2ADRX4T7RE4DTFRCUHOJUYOMZTJRPKVEVB";
const TAX = "GDAPESGGIBQLS3GKFRAHFLHH34LXRA6UBLTPOWKTRF7ZPIMIOAF24MSP";
const PARTNER = "GCNX37NS3AICC6USQBTOSOKXO54GOQUEMWXGZYQAY7DLDAUIMJU7OQ3A";
const CONTRACTOR = "GBL3MEKPD37ZARZCEFU7BDMB7N6CJLDYBK7AYDVCXTWFNIYOTKZ4HGPS";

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
      contractorWallet: CONTRACTOR,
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
    invoices: [],
    recurring: [],
    passkey: null,
    verifiedTransactions: {},
    liveOnline: true,
  };
}

function readySession() {
  const live = liveFixture();
  const session = createSandboxSession();
  sandboxSaveWorkspace(live, session, {
    businessName: "Northstar",
    wallets: { main: MAIN, tax: TAX, partner: PARTNER },
    rules: [
      { label: "MAIN", recipient: MAIN, bps: 7000 },
      { label: "TAX", recipient: TAX, bps: 2000 },
      { label: "PARTNER", recipient: PARTNER, bps: 1000 },
    ],
  });
  return { live, session };
}

test("new sandbox workspaces start empty with practice balances", () => {
  const session = createSandboxSession();
  const view = applySandbox(liveFixture(), session);
  assert.equal(view.invoices.length, 0);
  assert.equal(view.recurring.length, 0);
  assert.equal(view.balances.main, "0");
  assert.equal(view.balances.vault, "5000000000");
  assert.equal(view.balances.customer, "100000000000");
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
  assert.ok(session.recoveryKey.startsWith("P4A-"));
});

test("customer checkout payload hides split wallets", () => {
  const { live, session } = readySession();
  const invoice = sandboxCreateInvoice(live, session, { customer: "Ada", amountXlm: 20, memoNote: "Call" });
  const payload = checkoutPayload(live, session, invoice);
  assert.equal("splitRules" in payload, false);
  assert.equal("wallets" in payload, false);
  assert.equal(payload.businessName, "Northstar");
});

test("voided invoices cannot be paid and refunds reverse balances", () => {
  const { live, session } = readySession();
  const open = sandboxCreateInvoice(live, session, { customer: "Ada", amountXlm: 10, memoNote: "Open" });
  sandboxVoidInvoice(session, open.id);
  assert.throws(() => sandboxPayInvoice(live, session, open.id), /cancelled/);

  const paid = sandboxCreateInvoice(live, session, { customer: "Bea", amountXlm: 10, memoNote: "Paid" });
  sandboxPayInvoice(live, session, paid.id);
  const afterPay = session.books.customer;
  sandboxRefundInvoice(session, paid.id);
  assert.equal(paid.status, "refunded");
  assert.equal(session.books.main, 0n);
  assert.ok(session.books.customer > afterPay);
});

test("payouts draw from the vault and refuse when short", () => {
  const { live, session } = readySession();
  const schedule = sandboxCreateRecurring(live, session, {
    label: "Rent",
    amountXlm: 600,
    intervalSecs: 86400,
    recipient: CONTRACTOR,
    cadence: "daily",
  });
  sandboxSimulateDue(session, schedule.id);
  assert.throws(() => sandboxExecuteRecurring(live, session, schedule.id, { confirmOverLimit: true }), /Payout Vault has/);
  sandboxFillVault(session, 500);
  const sent = sandboxExecuteRecurring(live, session, schedule.id, { confirmOverLimit: true });
  assert.equal(sent.executions, 1);
  assert.equal(session.recipientBooks[CONTRACTOR], 6_000_000_000n);
});

test("transfer from business wallet funds the vault", () => {
  const { live, session } = readySession();
  const invoice = sandboxCreateInvoice(live, session, { customer: "Ada", amountXlm: 100, memoNote: "Design" });
  sandboxPayInvoice(live, session, invoice.id);
  const before = session.books.vault;
  sandboxTransferToVault(session, 10);
  assert.equal(session.books.vault, before + 100_000_000n);
});

test("recovery requires the saved key and freeze still allows invoice payment", () => {
  const { live, session } = readySession();
  sandboxFreeze(live, session, "LOSTKEY");
  const invoice = sandboxCreateInvoice(live, session, { customer: "Ada", amountXlm: 12, memoNote: "Keep paying" });
  const paid = sandboxPayInvoice(live, session, invoice.id);
  assert.equal(paid.settled, true);
  assert.throws(() => sandboxRecover(live, session, "WRONG-KEY"), /recovery key/);
  sandboxRecover(live, session, session.recoveryKey);
  assert.equal(session.frozen, false);
});

test("split validation rejects zero shares and duplicate wallets", () => {
  const live = liveFixture();
  const session = createSandboxSession();
  assert.throws(
    () =>
      sandboxSaveWorkspace(live, session, {
        businessName: "Northstar",
        wallets: { main: MAIN, tax: MAIN, partner: PARTNER },
        rules: [
          { label: "MAIN", recipient: MAIN, bps: 7000 },
          { label: "TAX", recipient: MAIN, bps: 2000 },
          { label: "PARTNER", recipient: PARTNER, bps: 1000 },
        ],
      }),
    /different/
  );
  assert.throws(
    () =>
      sandboxSaveWorkspace(live, session, {
        businessName: "Northstar",
        wallets: { main: MAIN, tax: TAX, partner: PARTNER },
        rules: [
          { label: "MAIN", recipient: MAIN, bps: 8000 },
          { label: "TAX", recipient: TAX, bps: 2000 },
          { label: "PARTNER", recipient: PARTNER, bps: 0 },
        ],
      }),
    /greater than 0/
  );
  assert.equal(isStellarAddress(MAIN), true);
  assert.equal(isStellarAddress("GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"), true);
  assert.equal(isStellarAddress("GNOTAVALIDADDRESS"), false);
});

test("reusable links can be paid more than once and CSV export includes invoices", () => {
  const { live, session } = readySession();
  const link = sandboxCreateLink(live, session, { title: "1-Hour Consultation", localAmount: 50, currency: "USD" });
  const first = sandboxPayLink(live, session, link.id, "Ada");
  const second = sandboxPayLink(live, session, link.id, "Bea");
  assert.equal(first.settled, true);
  assert.equal(second.settled, true);
  assert.equal(link.payments, 2);
  const invoice = sandboxCreateInvoice(live, session, {
    customer: "Cara",
    localAmount: 25,
    currency: "USD",
    memoNote: "Design",
  });
  sandboxPayInvoice(live, session, invoice.id);
  const csv = csvReport(session);
  assert.match(csv, /invoice/);
  assert.match(csv, /Cara/);
});

test("payout spending limit requires confirmation and cancelled payouts stay inactive", () => {
  const { live, session } = readySession();
  sandboxSetSpendingLimit(session, 20);
  const schedule = sandboxCreateRecurring(live, session, {
    label: "Bonus",
    amountXlm: 25,
    intervalSecs: 86400,
    recipient: CONTRACTOR,
    cadence: "daily",
  });
  sandboxSimulateDue(session, schedule.id);
  assert.throws(() => sandboxExecuteRecurring(live, session, schedule.id), /single-payout limit/);
  const sent = sandboxExecuteRecurring(live, session, schedule.id, { confirmOverLimit: true });
  assert.equal(sent.executions, 1);
  sandboxCancelRecurring(session, schedule.id);
  assert.equal(schedule.active, false);
});

test("test customer wallet starts at 10,000 XLM and can be topped up", () => {
  const { live, session } = readySession();
  assert.equal(session.books.customer, 100_000_000_000n);
  const first = sandboxCreateInvoice(live, session, { customer: "Ada", amountXlm: 10_000, memoNote: "Drain" });
  sandboxPayInvoice(live, session, first.id);
  const invoice = sandboxCreateInvoice(live, session, { customer: "Bea", amountXlm: 25, memoNote: "Need top up" });
  assert.throws(() => sandboxPayInvoice(live, session, invoice.id), /Test Customer Wallet has/);
  sandboxTopUpCustomer(session);
  assert.equal(session.books.customer, 100_000_000_000n);
  const paid = sandboxPayInvoice(live, session, invoice.id);
  assert.equal(paid.settled, true);
});

test("practice price feeds use a realistic XLM dollar range", () => {
  const view = applySandbox(liveFixture(), createSandboxSession());
  const usd = Number(view.oracleHealth.median_price) / 1e14;
  assert.ok(usd > 0.12 && usd < 0.25);
});
