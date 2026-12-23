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

test("a new business has a real passkey but no preselected wallet or synthetic balance", async (t) => {
  const port = 3474,
    child = startServer(port);
  t.after(() => stopServer(child));
  await waitForHealth(port);
  const key = testPasskey(port);
  const { result, cookie } = await key("register");
  assert.equal(result.setupComplete, false);
  assert.equal(result.wallets, undefined);
  const root = "http://127.0.0.1:" + port;
  const before = await fetch(root + "/api/state", { headers: { cookie } });
  assert.deepEqual(await before.json(), { name: "Northstar" });
  const reentry = await key("signin");
  assert.equal(reentry.result.credentialIdHex, result.credentialIdHex);
  const signout = await fetch(root + "/api/session/reset", {
    method: "POST",
    headers: { cookie, origin: root, "content-type": "application/json" },
    body: "{}",
  });
  assert.equal(signout.status, 200);
  assert.equal((await fetch(root + "/api/state", { headers: { cookie } })).status, 401);
});

test("the published API exposes neither the legacy payment endpoint nor simulated funds", async (t) => {
  const port = 3475,
    child = startServer(port);
  t.after(() => stopServer(child));
  await waitForHealth(port);
  const root = "http://127.0.0.1:" + port;
  const health = await (await fetch(root + "/api/health")).json();
  assert.equal(health.mode, "testnet");
  const { cookie } = await testPasskey(port)("register");
  for (const path of [
    "checkout/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/pay",
    "vault/fill",
    "oracles/simulate-bad",
    "recurring/1/simulate-due",
    "invoices/1/refund",
  ]) {
    const r = await fetch(root + "/api/" + path, {
      method: "POST",
      headers: { cookie, origin: root, "content-type": "application/json" },
      body: "{}",
    });
    assert.equal(r.status, 404);
  }
});
