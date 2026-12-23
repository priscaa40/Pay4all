import { testPasskey } from "./test/passkey.js";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import test from "node:test";
import { Keypair } from "@stellar/stellar-sdk";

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
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      HOST: "127.0.0.1",
      VERCEL: "",
      PAY4ALL_STORE_PATH: `/tmp/pay4all-security-${port}.json`,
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

function cookieFrom(res: Response): string {
  const cookies = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  const match = cookies.find((value) => value.startsWith("pay4all_session="));
  return match ? match.split(";")[0] : "";
}

test("public checkout pay stays in practice mode and live checkout pay returns 403", async () => {
  const port = 3481;
  const child = startServer(
    {
      CURSOR_APP_ID: "test-app",
      OWNER_SECRET: Keypair.random().secret(),
      SPONSOR_SECRET: Keypair.random().secret(),
      PAYER_SECRET: Keypair.random().secret(),
      PAY4ALL_OWNER_PASSKEY_HEX: `04${"11".repeat(64)}`,
      PAY4ALL_OWNER_EMAIL: "owner@example.com",
      PAY4ALL_OWNER_USER_ID: "99",
    },
    port
  );
  try {
    await waitForHealth(port);
    const health = await fetch(`http://127.0.0.1:${port}/api/health`).then((res) => res.json());
    assert.equal(health.writeEnabled, true);
    const pay = await fetch(`http://127.0.0.1:${port}/api/checkout/${"ab".repeat(16)}/pay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(pay.status, 403);
  } finally {
    stopServer(child);
  }
});

test("public sessions ignore client-chosen ids and mint an HttpOnly cookie", async () => {
  const port = 3482;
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
    const first = await fetch(`http://127.0.0.1:${port}/api/session`, {
      headers: { "x-pay4all-session": "attackerchosenid01" },
    });
    const setCookie = (first.headers.getSetCookie?.() || []).join("; ");
    assert.match(setCookie, /pay4all_session=[0-9a-f]{64}/);
    assert.match(setCookie, /HttpOnly/i);
    assert.match(setCookie, /SameSite=Lax/i);
    const unsigned = cookieFrom(first);
    const register = testPasskey(port);
    const { cookie } = await register("register", unsigned);
    assert.notEqual(cookie, unsigned);

    const setup = await fetch(`http://127.0.0.1:${port}/api/workspace`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie,
        "x-pay4all-session": "attackerchosenid01",
      },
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
    assert.equal(setup.status, 200);

    const stolen = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { "x-pay4all-session": "attackerchosenid01" },
    });
    assert.equal(stolen.status, 401);
    const stolenState = await stolen.json();
    assert.notEqual(stolenState.businessName, "Northstar");

    const own = await fetch(`http://127.0.0.1:${port}/api/state`, {
      headers: { cookie },
    });
    const ownState = await own.json();
    assert.equal(ownState.businessName, "Northstar");
  } finally {
    stopServer(child);
  }
});

test("forwarded path headers do not rewrite the request path", async () => {
  const port = 3483;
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
    const res = await fetch(`http://127.0.0.1:${port}/api/health`, {
      headers: {
        "x-forwarded-uri": "/api/state",
        "x-original-url": "/api/state",
        "x-invoke-path": "/api/state",
      },
    });
    const data = await res.json();
    assert.equal(data.ok, true);
    assert.equal(data.invoices, undefined);
  } finally {
    stopServer(child);
  }
});
