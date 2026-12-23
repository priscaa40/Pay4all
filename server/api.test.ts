import { Keypair, Networks } from "@stellar/stellar-sdk";
import { testPasskey } from "./test/passkey.js";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import test from "node:test";

async function waitForHealth(port: number) {
  for (let i = 0; i < 40; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      /* retry */
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error(`Server on port ${port} did not start`);
}

function startServer(port: number): ChildProcess {
  return spawn("npx", ["tsx", "server/index.ts"], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      VERCEL: "",
      OWNER_SECRET: "",
      SPONSOR_SECRET: "",
      PAYER_SECRET: "",
      PAY4ALL_OWNER_PASSKEY_HEX: "",
      PAY4ALL_STORE_PATH: `/tmp/pay4all-api-${port}.json`,
    },
    stdio: "ignore",
    detached: true,
  });
}

function stopServer(child: ChildProcess) {
  if (!child.pid) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
}

const cookieJars = new Map<string, string>();

function rememberCookie(session: string, res: Response) {
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const match = cookies.find((value) => value.startsWith("pay4all_session="));
  if (match) cookieJars.set(session, match.split(";")[0]);
}

async function api(port: number, path: string, session: string, init: RequestInit = {}) {
  const headers = new Headers(init.headers || {});
  headers.set("x-pay4all-session", session);
  const cookie = cookieJars.get(session);
  if (cookie) headers.set("cookie", cookie);
  if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { ...init, headers });
  rememberCookie(session, res);
  const data = await res.json().catch(() => ({}));
  return { res, data };
}

test("authenticated test workspace APIs cover invoices, vault, refunds, links, recovery, and CSV", async () => {
  const port = 3471;
  const session = `apitest${Date.now()}`;
  const child = startServer(port);
  try {
    await waitForHealth(port);
    const key = testPasskey(port);
    cookieJars.set(session, (await key("register")).cookie);
    const setup = await api(port, "/api/workspace", session, {
      method: "POST",
      body: JSON.stringify({
        businessName: "Northstar",
        wallets: {
          main: "GDTV4UQMXZIF6PZ2G7454A2ADRX4T7RE4DTFRCUHOJUYOMZTJRPKVEVB",
          tax: "GDAPESGGIBQLS3GKFRAHFLHH34LXRA6UBLTPOWKTRF7ZPIMIOAF24MSP",
          partner: "GCNX37NS3AICC6USQBTOSOKXO54GOQUEMWXGZYQAY7DLDAUIMJU7OQ3A",
        },
        shares: { main: 70, tax: 20, partner: 10 },
      }),
    });
    assert.equal(setup.res.status, 200);
    assert.ok(String(setup.data.recoveryKey || "").startsWith("P4A-"));

    const created = await api(port, "/api/invoices", session, {
      method: "POST",
      body: JSON.stringify({ customer: "Ada", localAmount: 20, currency: "USD", memoNote: "Design" }),
    });
    assert.equal(created.res.status, 200);
    assert.ok(created.data.checkoutToken);
    assert.ok(created.data.checkoutPath);

    const checkout = await fetch(`http://127.0.0.1:${port}/api/checkout/${created.data.checkoutToken}`).then((res) => res.json());
    assert.equal(checkout.businessName, "Northstar");
    assert.equal(checkout.splitRules, undefined);
    assert.equal(checkout.wallets, undefined);
    assert.equal(checkout.invoice.allocations, undefined);
    assert.equal(checkout.invoice.splitRules, undefined);

    const paid = await fetch(`http://127.0.0.1:${port}/api/checkout/${created.data.checkoutToken}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(paid.status, 200);

    const refund = await api(port, `/api/invoices/${created.data.invoice.id}/refund`, session, { method: "POST", body: "{}" });
    assert.equal(refund.res.status, 200);

    const second = await api(port, "/api/invoices", session, {
      method: "POST",
      body: JSON.stringify({ customer: "Bea", localAmount: 15, currency: "USD" }),
    });
    const voided = await api(port, `/api/invoices/${second.data.invoice.id}/void`, session, { method: "POST", body: "{}" });
    assert.equal(voided.res.status, 200);

    const link = await api(port, "/api/links", session, {
      method: "POST",
      body: JSON.stringify({ title: "1-Hour Consultation", localAmount: 50, currency: "USD" }),
    });
    assert.equal(link.res.status, 200);
    const linkPay = await fetch(`http://127.0.0.1:${port}/api/checkout/${link.data.checkoutToken}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ customer: "Cara" }),
    });
    const linkBody = await linkPay.json().catch(() => ({}));
    assert.equal(linkPay.status, 200, linkBody.error || "link pay failed");
    assert.equal(linkBody.outcome?.allocations, undefined);
    assert.equal(linkBody.checkout?.invoice?.allocations, undefined);

    const fill = await api(port, "/api/vault/fill", session, { method: "POST", body: "{}" });
    assert.equal(fill.res.status, 200);

    await key("freeze", cookieJars.get(session));
    const freeze = await api(port, "/api/guardian/freeze", session, { method: "POST", body: JSON.stringify({ reason: "LOSTKEY" }) });
    assert.equal(freeze.res.status, 200);
    const badRecover = await api(port, "/api/guardian/recover", session, {
      method: "POST",
      body: JSON.stringify({ recoveryKey: "NOPE" }),
    });
    assert.equal(badRecover.res.status, 400);
    const recover = await api(port, "/api/guardian/recover", session, {
      method: "POST",
      body: JSON.stringify({ recoveryKey: setup.data.recoveryKey }),
    });
    assert.equal(recover.res.status, 200);

    const csv = await fetch(`http://127.0.0.1:${port}/api/export.csv`, {
      headers: { cookie: cookieJars.get(session) || "" },
    });
    assert.equal(csv.status, 200);
    const text = await csv.text();
    assert.match(text, /invoice/);

    const state = await api(port, "/api/state", session);
    assert.ok(Array.isArray(state.data.activity));
    assert.ok(state.data.activity.length > 0);
    assert.equal(state.data.balances.customer !== undefined, true);
    assert.equal(created.data.checkoutPath, `/pay/${created.data.checkoutToken}`);
  } finally {
    stopServer(child);
  }
});

test("workspace split shares must add up to exactly 100%", async () => {
  const port = 3472;
  const session = `splittest${Date.now()}`;
  const child = startServer(port);
  try {
    await waitForHealth(port);
    cookieJars.set(session, (await testPasskey(port)("register")).cookie);
    const rejected = await api(port, "/api/workspace", session, {
      method: "POST",
      body: JSON.stringify({
        businessName: "Northstar",
        wallets: {
          main: "GDTV4UQMXZIF6PZ2G7454A2ADRX4T7RE4DTFRCUHOJUYOMZTJRPKVEVB",
          tax: "GDAPESGGIBQLS3GKFRAHFLHH34LXRA6UBLTPOWKTRF7ZPIMIOAF24MSP",
          partner: "GCNX37NS3AICC6USQBTOSOKXO54GOQUEMWXGZYQAY7DLDAUIMJU7OQ3A",
        },
        shares: { main: 70, tax: 20, partner: 30 },
      }),
    });
    assert.equal(rejected.res.status, 400);
    assert.match(String(rejected.data.error || ""), /100%/);

    const state = await api(port, "/api/state", session);
    assert.equal(state.data.setupComplete, true);
    assert.deepEqual(state.data.splitRules.map((rule: { bps: number }) => rule.bps), [7000, 2000, 1000]);
    assert.notEqual(state.data.splitRules?.[2]?.bps, 3000);
  } finally {
    stopServer(child);
  }
});

test("SPA fallback serves index.html for app routes and static icons", async () => {
  const publicDir = resolve(process.cwd(), "public");
  const indexPath = resolve(publicDir, "index.html");
  const faviconPath = resolve(publicDir, "favicon.png");
  mkdirSync(publicDir, { recursive: true });
  const createdIndex = !existsSync(indexPath);
  const createdFavicon = !existsSync(faviconPath);
  if (createdIndex) writeFileSync(indexPath, "<!doctype html><title>Pay4All</title><div id='root'></div>");
  if (createdFavicon) writeFileSync(faviconPath, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));

  const port = 3473;
  const child = startServer(port);
  try {
    await waitForHealth(port);
    for (const path of ["/", "/invoices", "/home", "/setup", "/pay/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"]) {
      const res = await fetch(`http://127.0.0.1:${port}${path}`);
      assert.equal(res.status, 200, path);
      const text = await res.text();
      assert.match(text, /Pay4All|root/);
    }
    const health = await fetch(`http://127.0.0.1:${port}/api/health`);
    assert.equal(health.status, 200);
    const icon = await fetch(`http://127.0.0.1:${port}/favicon.png`);
    assert.equal(icon.status, 200);
  } finally {
    stopServer(child);
  }
});

test("passkeys recover isolated workspaces and authorize one reviewed payout", async () => {
  const port = 3474;
  const child = startServer(port);
  const first = "first";
  const second = "second";
  const key = testPasskey(port);
  const post = (path: string, body: object = {}) => api(port, path, first, { method: "POST", body: JSON.stringify(body) });
  try {
    await waitForHealth(port);
    assert.equal((await api(port, "/api/state", first)).res.status, 401);
    assert.equal((await post("/api/workspace")).res.status, 401);
    const login = await key("register", cookieJars.get(first));
    cookieJars.set(first, login.cookie);
    const initial = (await api(port, "/api/state", first)).data;
    assert.equal(initial.businessName, "Northstar");
    assert.equal(initial.invoices.length, 0);
    assert.deepEqual(initial.splitRules.map((r: { bps: number }) => r.bps), [7000, 2000, 1000]);
    assert.equal((await post("/api/invoices", { customer: "Ada", localAmount: 120, currency: "USD" })).res.status, 200);
    assert.equal((await post("/api/session/reset")).res.status, 200);
    cookieJars.set(first, login.cookie);
    assert.equal((await api(port, "/api/state", first)).res.status, 401);
    cookieJars.set(second, (await testPasskey(port)("register")).cookie);
    assert.equal((await api(port, "/api/state", second)).data.invoices.length, 0);
    const returned = await key("signin");
    cookieJars.set(first, returned.cookie);
    assert.equal((await api(port, "/api/state", first)).data.invoices[0].customer, "Ada");
    const { schedule } = (await post("/api/recurring", {
      label: "Designer", amountXlm: 10, recipient: initial.practiceWallets.contractorWallet, cadence: "weekly",
    })).data;
    const path = "/api/recurring/" + schedule.id;
    assert.equal((await post(path + "/simulate-due")).res.status, 200);
    assert.equal((await post(path + "/execute")).res.status, 401);
    await key("payout", returned.cookie, { ...schedule, amount: "100" });
    assert.equal((await post(path + "/execute")).res.status, 401);
    await key("payout", returned.cookie, schedule);
    assert.equal((await post(path + "/execute")).res.status, 200);
    assert.equal((await post(path + "/execute")).res.status, 401);
  } finally {
    stopServer(child);
  }
});

test("a Testnet wallet replaces only the Business recipient, persists and restores safely", async () => {
  const port = 3479;
  const session = "wallet-api";
  const child = startServer(port);
  try {
    await waitForHealth(port);
    const key = testPasskey(port);
    const post = (path: string, body: object) => api(port, "/api/" + path, session, {
      method: "POST", body: JSON.stringify(body),
    });
    const read = async () => (await api(port, "/api/state", session)).data;
    const connect = (address: string, networkPassphrase = Networks.TESTNET) =>
      post("wallet", { action: "connect", address, networkPassphrase });
    const account = Keypair.random().publicKey();
    assert.equal((await connect(account)).res.status, 401);
    cookieJars.set(session, (await key("register")).cookie);
    const original = await read();
    assert.equal((await connect(account, Networks.PUBLIC)).res.status, 400);
    assert.equal((await connect("invalid")).res.status, 400);
    assert.equal((await connect(original.accounts.taxWallet)).res.status, 400);
    assert.deepEqual((await read()).accounts, original.accounts);
    await post("invoices", { customer: "Before", localAmount: 10, currency: "USD" });
    assert.equal((await connect(account)).res.status, 200);
    const after = await read();
    assert.equal(after.linkedWallet, account);
    assert.deepEqual(after.accounts, { ...original.accounts, mainWallet: account });
    assert.deepEqual(after.splitRules, original.splitRules.map((r: { label: string }) =>
      r.label === "MAIN" ? { ...r, recipient: account } : r));
    await post("invoices", { customer: "After", localAmount: 10, currency: "USD" });
    await post("session/reset", {});
    cookieJars.set(session, (await key("signin")).cookie);
    assert.equal((await read()).linkedWallet, account);
    assert.equal((await post("wallet", { action: "disconnect" })).res.status, 200);
    const restored = await read();
    assert.equal(restored.linkedWallet, undefined);
    assert.deepEqual(restored.accounts, original.accounts);
    assert.equal(restored.invoices[0].splitRules[0].recipient, original.accounts.mainWallet);
    assert.equal(restored.invoices[1].splitRules[0].recipient, account);
  } finally {
    stopServer(child);
  }
});
