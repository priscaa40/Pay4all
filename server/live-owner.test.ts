import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

const PASSKEY_HEX = `04${"11".repeat(64)}`;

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

function startServer(env: NodeJS.ProcessEnv, port: number): ChildProcess {
  return spawn("npx", ["tsx", "server/index.ts"], {
    cwd: process.cwd(),
    env: { ...process.env, ...env, PORT: String(port), HOST: "127.0.0.1", VERCEL: "" },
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

async function post(port: number, path: string) {
  return fetch(`http://127.0.0.1:${port}${path}`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-pay4all-session": "livetestsession01",
    },
    body: JSON.stringify({}),
  });
}

test("sandbox writes stay available when signing secrets are unset", async () => {
  const port = 3461;
  const child = startServer(
    {
      OWNER_SECRET: "",
      SPONSOR_SECRET: "",
      PAYER_SECRET: "",
      PAY4ALL_OWNER_PASSKEY_HEX: "",
    },
    port
  );
  try {
    await waitForHealth(port);
    const boot = await fetch(`http://127.0.0.1:${port}/api/session`);
    const cookie = (boot.headers.getSetCookie?.() || []).find((value) => value.startsWith("pay4all_session="))?.split(";")[0] || "";
    const res = await fetch(`http://127.0.0.1:${port}/api/invoices`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        "x-pay4all-session": "sandboxtestsession",
      },
      body: JSON.stringify({ customer: "Ada", amountXlm: 12, memoNote: "Test" }),
    });
    assert.notEqual(res.status, 403);
  } finally {
    stopServer(child);
  }
});

test("live write routes return 403 for non-owner callers", async () => {
  const port = 3462;
  const child = startServer(
    {
      CURSOR_APP_ID: "test-app",
      OWNER_SECRET: Keypair.random().secret(),
      SPONSOR_SECRET: Keypair.random().secret(),
      PAYER_SECRET: Keypair.random().secret(),
      PAY4ALL_OWNER_PASSKEY_HEX: PASSKEY_HEX,
      PAY4ALL_OWNER_EMAIL: "owner@example.com",
      PAY4ALL_OWNER_USER_ID: "99",
    },
    port
  );
  try {
    await waitForHealth(port);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((res) => res.json());
    assert.equal(health.writeEnabled, true);

    const routes = [
      "/api/splits",
      "/api/workspace",
      "/api/guardian/freeze",
      "/api/guardian/recover",
      "/api/oracles/simulate-bad",
      "/api/invoices/1001/pay",
      "/api/invoices/1001/void",
      "/api/vault/transfer",
      "/api/safety/limit",
      "/api/passkey/verify",
    ];
    for (const route of routes) {
      const res = await post(port, route);
      assert.equal(res.status, 403, `${route} should reject a non-owner`);
    }
  } finally {
    stopServer(child);
  }
});

test("live writes fail closed when owner identity is not configured", async () => {
  const port = 3463;
  const child = startServer(
    {
      CURSOR_APP_ID: "test-app",
      OWNER_SECRET: Keypair.random().secret(),
      SPONSOR_SECRET: Keypair.random().secret(),
      PAYER_SECRET: Keypair.random().secret(),
      PAY4ALL_OWNER_PASSKEY_HEX: PASSKEY_HEX,
      PAY4ALL_OWNER_EMAIL: "",
      PAY4ALL_OWNER_USER_ID: "",
    },
    port
  );
  try {
    await waitForHealth(port);
    const res = await post(port, "/api/splits");
    assert.equal(res.status, 403);
  } finally {
    stopServer(child);
  }
});
