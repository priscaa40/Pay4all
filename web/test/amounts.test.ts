import assert from "node:assert/strict";
import test from "node:test";
import { fmt, xlmDigits, splitValues, unitsOf, sourceFor, type State } from "../src/payments.js";

test("Exact balances and checkout keep all stroops, including on large accounts", () => {
  assert.equal(fmt("1"), "0.0000001 XLM");
  assert.equal(fmt("9223372036854775807"), "922,337,203,685.4775807 XLM");
  assert.equal(xlmDigits(10010000000n), "1,001");
});
test("The dashboard rounds after adding balances and keeps tiny balances visible", () => {
  assert.equal(xlmDigits(0n, false), "0.00");
  assert.equal(xlmDigits(1n, false), "<0.01");
  assert.equal(xlmDigits(9999999n, false), "1.00");
  assert.equal(xlmDigits(10049000n + 10049000n, false), "2.01");
});

test("Goals cap estimates and the receiving address keeps the extra stroops", () => {
  const main = { label: "Receiving address", recipient: "main", bps: 6000, save: false };
  const goal = { reserveId: "1", label: "Funds", recipient: "main", bps: 2000, save: true };
  const r = {
    id: "1",
    name: "Funds",
    date: "",
    mode: "stop" as const,
    stopped: true,
    balance: "2",
    target: "20",
  };
  const rules = [main, goal, { ...goal, reserveId: "2" }];
  const reserves = [r, { ...r, id: "2", mode: "refill" as const, stopped: false, balance: "15" }];
  assert.deepEqual(splitValues("101", rules, reserves), [96n, 0n, 5n]);
  assert.equal(unitsOf("124.0000001"), 1240000001n);
  assert.equal(unitsOf("0.00000001"), 0n);
  const state = { reserves, business: "700" } as State;
  assert.equal(sourceFor(state).balance, "700");
  assert.equal(sourceFor(state, "2").balance, "15");
  assert.throws(() => sourceFor(state, "3"));
});
