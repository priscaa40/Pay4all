import test from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import {
  addCustomer,
  amount,
  apply,
  advance,
  divide,
  normalizeRules,
  normalizeReserves,
  type Business,
  type Attempt,
} from "./business.js";
import { action, challenge } from "./network.js";
import { scI128 } from "./stellar.js";
import { median } from "./rates.js";
const wallet = StrKey.encodeContract(Buffer.alloc(32, 1));
const second = StrKey.encodeContract(Buffer.alloc(32, 2));
const external = Keypair.random().publicKey();
const main = { label: "Receiving address", recipient: external, bps: 10000, save: false };
const reserve = { reserveId: "1", label: "Reserve", recipient: wallet, bps: 1000, save: true };
test("Business alone receives everything. No undisclosed destinations", () => {
  assert.deepEqual(normalizeRules(wallet, [main]), [main]);
  assert.throws(() => normalizeRules(wallet, []));
  assert.throws(() => normalizeRules(wallet, [{ ...main, recipient: "" }]));
  assert.throws(() => normalizeRules(wallet, [main, reserve]));
});
test("Reserve always points to this business. An external recipient cannot be silently replaced", () => {
  const a = normalizeRules(wallet, [
    { ...main, bps: 9000 },
    { ...reserve, recipient: second },
  ]);
  assert.equal(a[1].recipient, wallet);
  assert.deepEqual(divide("12345679", a), ["11111112", "1234567"]);
  assert.throws(() =>
    normalizeRules(wallet, [
      { ...main, bps: 9000 },
      { ...main, bps: 1000 },
    ]),
  );
  assert.throws(() =>
    normalizeRules(wallet, [
      { ...main, bps: 9000 },
      { ...reserve, save: false },
    ]),
  );
  assert.throws(() => normalizeRules(wallet, [{ ...main, bps: 8000 }, reserve, reserve]));
});
test("Stroops preserve exact totals and reject overprecision", () => {
  assert.equal(amount("0.0000001"), "1");
  assert.throws(() => amount("0.00000001"));
  assert.throws(() => amount("-1"));
  assert.throws(() => amount("1e3"));
  assert.throws(() => amount("NaN"));
});
test("Approvals cannot be reused with another account, nonce, amount or expiry", () => {
  const op = action("Save", scI128(1));
  const a = challenge(wallet, "0", 400, op);
  for (const b of [
    challenge(second, "0", 400, op),
    challenge(wallet, "1", 400, op),
    challenge(wallet, "0", 401, op),
    challenge(wallet, "0", 400, action("Save", scI128(2))),
  ])
    assert.notEqual(a, b);
});
test("Settlements use the issued split after defaults change, and one hash is recorded once", () => {
  const rules = normalizeRules(wallet, [{ ...main, bps: 9000 }, reserve]);
  const b: Business = {
    contract: wallet,
    rules: [main],
    history: [],
    pending: {},
    customers: [],
    rateKeys: { "1": "test-authority" },
    schedules: [],
    reserves: [],
    invoices: [
      {
        status: "open",
        rules,
        amount: "87",
        quote: { currency: "USD", local: "500" },
        id: "1",
        customer: "Ada",
        reusable: false,
        created: "",
        due: "",
        hash: "",
        token: "",
        note: "",
      },
    ],
  };
  const a: Attempt = { id: "one", until: 1, change: { kind: "Payment", amount: "100", voidId: "1" } };
  apply(b, a, "hash", ["90", "10"]);
  apply(b, a, "hash", ["90", "10"]);
  assert.equal(b.history.length, 1);
  assert.equal(b.invoices[0].status, "paid");
  assert.equal(b.invoices[0].amount, "100");
  assert.deepEqual(b.invoices[0].quote, { currency: "USD", local: "500" });
  assert.deepEqual(b.rateKeys, {});
  assert.deepEqual(b.history[0].allocations, ["90", "10"]);
});
test("Price conversion fails closed for stale, duplicate or outlying readings", () => {
  const points = ["a", "b", "c"].map((source, i) => ({ source, usd: 1 + i * 0.01, time: 1000 }));
  assert.equal(median(points, 1010), 1.01);
  assert.throws(() => median(points, 1400));
  assert.throws(() => median([points[0], points[1], points[1]], 1100));
  assert.throws(() => median([...points.slice(0, 2), { ...points[2], usd: 2 }], 1100));
});
test("Monthly schedules respect short months and skip missed dates", () => {
  const first = Date.UTC(2026, 0, 31, 12) / 1000;
  const february = advance(first, "monthly", first);
  assert.equal(february, Date.UTC(2026, 1, 28, 12) / 1000);
  assert.equal(advance(february, "monthly", february, 31), Date.UTC(2026, 2, 31, 12) / 1000);
  assert.equal(advance(first, "daily", first + 2 * 86400), first + 3 * 86400);
});
test("Customers can be saved before invoicing and selected by stable ID", () => {
  const directory: Pick<Business, "customers"> = { customers: [] };
  const first = addCustomer(directory, { name: "  Ada ", email: "ada@example.com", phone: "+234 555 0101" });
  assert.equal(first.name, "Ada");
  const second = addCustomer(directory, { name: "Ada", email: "other@example.com" });
  assert.notEqual(first.id, second.id);
  assert.throws(() => addCustomer(directory, { name: "Another", email: "ADA@example.com" }), /already saved/);
  assert.throws(() => addCustomer(directory, { name: "", phone: "123" }), /name/);
  assert.throws(() => addCustomer(directory, { name: "Ari", email: "bad" }), /email/);
  assert.equal(directory.customers.length, 2);
});
test("Another Payllar contract can be a recipient but cannot appear twice", () => {
  const other = { label: "Recipient", recipient: second, bps: 1000, save: false };
  const business = { ...main, bps: 8000 };
  assert.deepEqual(normalizeRules(wallet, [business, reserve, other]), [business, reserve, other]);
  assert.throws(() => normalizeRules(wallet, [business, other, other]), /different/);
});

test("Named reserves can share the contract but retain unique identities and valid savings policies", () => {
  const r = { id: "1", name: "Stock", target: "50000", date: "2027-02-28", mode: "refill" as const };
  const b = { ...r, id: "2", name: "Equipment" };
  assert.deepEqual(normalizeReserves([r, b], [r]), [r, b]);
  assert.throws(() => normalizeReserves([b], [r]));
  assert.throws(() => normalizeReserves([r, { ...b, name: "stock" }], []));
  assert.throws(() => normalizeReserves([{ ...b, target: "0" }], []));
  assert.throws(() => normalizeReserves([{ ...b, date: "2027-02-31" }], []));
  assert.equal(
    normalizeRules(wallet, [{ ...main, bps: 8000 }, reserve, { ...reserve, reserveId: "2" }]).length,
    3,
  );
});
