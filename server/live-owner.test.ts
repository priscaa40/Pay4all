import { testPasskey } from "./test/passkey.js";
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
    env: {
      ...process.env,
      ...env,
      PORT: String(port),
      PAYLLAR_STORE_PATH: `/tmp/payllar-access-${port}.json`,
      HOST: "127.0.0.1",
      VERCEL: "",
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

test("legacy signing keys and owner headers cannot bypass a workspace passkey", async (t) => {
  const port = 3464,
    child = startServer(
      { PAYLLAR_OWNER_PASSKEY_HEX: PASSKEY_HEX, OWNER_SECRET: Keypair.random().secret() },
      port,
    );
  t.after(() => stopServer(child));
  await waitForHealth(port);
  const root = "http://127.0.0.1:" + port;
  for (const path of ["prepare", "approve", "submit", "fund", "deposit", "setup"]) {
    const res = await fetch(root + "/api/" + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: root, "x-payllar-session": "owner" },
      body: "{}",
    });
    assert.equal(res.status, 400);
    assert.match((await res.json()).error, /sign in/);
  }
});
test("unconfigured workspaces cannot authorize a payout or replay a test payment", async (t) => {
  const port = 3465,
    child = startServer({}, port);
  t.after(() => stopServer(child));
  await waitForHealth(port);
  const root = "http://127.0.0.1:" + port;
  const { cookie } = await testPasskey(port)("register");
  for (const path of ["prepare", "approve", "submit", "checkout/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa/submit"]) {
    const res = await fetch(root + "/api/" + path, {
      method: "POST",
      headers: { "content-type": "application/json", origin: root, cookie },
      body: '{"kind":"Run","id":"old"}',
    });
    assert.equal(res.status, 400);
  }
});
