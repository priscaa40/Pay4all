import assert from "node:assert/strict";
import test from "node:test";
import { fmt, xlmDigits } from "../src/payments.js";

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
