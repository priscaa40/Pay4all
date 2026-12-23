import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import test from "node:test";
import { testPasskey } from "./test/passkey.js";

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const local = Boolean(emulator && /^(127\.0\.0\.1|localhost):\d+$/.test(emulator));
const origin = "http://127.0.0.1:35681";

async function start(port: number) {
  const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
    env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", VERCEL: "",
      PAY4ALL_STORE: "firestore", PAY4ALL_ORIGIN: origin, GOOGLE_CLOUD_PROJECT: "demo-pay4all",
      OWNER_SECRET: "", PAYER_SECRET: "", SPONSOR_SECRET: "", PAY4ALL_OWNER_PASSKEY_HEX: "",
      STELLAR_RPC_URL: "http://127.0.0.1:1" },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("API process exited during startup");
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return async () => {
        const done = once(child, "exit");
        child.kill();
        await done;
      };
    } catch { /* Still booting */ }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error("API failed to start");
}

test("Firestore preserves passkeys and checkouts across instances and restarts", { skip: !local }, async t => {
  const stopA = await start(35681);
  t.after(stopA);
  let stopB = await start(35682);
  t.after(() => stopB());
  const key = testPasskey(35681, 35682);
  const { cookie } = await key("register");
  assert.match(cookie, /^__session=[a-f\d]{64}$/);
  const api = (path: string, session = "", body?: object, port = 35681) =>
    fetch(`http://127.0.0.1:${port}/api/${path}`, {
      headers: { cookie: session, "content-type": "application/json" },
      method: body ? "POST" : "GET", body: body && JSON.stringify(body),
    });

  const invoice = await api("invoices", cookie, { customer: "Ada", localAmount: 20, currency: "USD" });
  assert.equal(invoice.status, 200);
  const { checkoutToken } = await invoice.json();
  assert.ok(checkoutToken);
  await stopB();
  stopB = await start(35682);
  const resume = await api("state", cookie, undefined, 35682);
  assert.equal((await resume.json()).invoices.length, 1);
  const checkoutPath = "checkout/" + checkoutToken;
  assert.equal((await api(checkoutPath, "", undefined, 35682)).status, 200);
  const payments = await Promise.all([api(checkoutPath + "/pay", "", {}), api(checkoutPath + "/pay", "", {}, 35682)]);
  assert.equal(payments.filter(payment => payment.ok).length, 1);
  assert.ok((await (await api(checkoutPath)).json()).paid);
  assert.equal((await api("session/reset", cookie, {})).status, 200);
  assert.equal((await api("state", cookie, undefined, 35682)).status, 401);
  const back = await key("signin");
  assert.equal((await (await api("state", back.cookie)).json()).invoices[0].paid, true);
  const other = await testPasskey(35681, 35682)("register");
  assert.equal((await (await api("state", other.cookie)).json()).invoices.length, 0);
});
