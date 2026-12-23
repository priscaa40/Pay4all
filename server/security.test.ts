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

test("passkey sessions ignore caller chosen workspace ids and stale credentials", async (t) => {
  const port = 3471,
    child = startServer({}, port);
  t.after(() => stopServer(child));
  await waitForHealth(port);
  const root = "http://127.0.0.1:" + port;
  const one = await testPasskey(port)("register");
  const two = await testPasskey(port)("register");
  const request = (headers: Record<string, string>) => fetch(root + "/api/state", { headers });
  assert.match(one.cookie, /^pay4all_session=[0-9a-f]{64}$/);
  assert.equal((await request({ "x-pay4all-session": one.result.credentialIdHex })).status, 401);
  assert.equal(
    (await request({ cookie: two.cookie, "x-pay4all-credential": one.result.credentialIdHex })).status,
    401,
  );
  assert.equal((await request({ cookie: one.cookie })).status, 200);
  const health = await fetch(root + "/api/health", {
    headers: { "x-forwarded-uri": "/api/state", "x-original-url": "/api/state" },
  });
  assert.equal((await health.json()).name, undefined);
});
test("credentials and state-changing requests are restricted to the trusted origin", async (t) => {
  const port = 3472,
    child = startServer({}, port);
  t.after(() => stopServer(child));
  await waitForHealth(port);
  const root = "http://127.0.0.1:" + port;
  const options = (origin: string) =>
    fetch(root + "/api/passkey/options", {
      method: "POST",
      headers: { origin, "content-type": "application/json" },
      body: '{"action":"signin"}',
    });
  assert.equal((await options("https://unrelated.example")).status, 403);
  const header = (await options(root)).headers.get("set-cookie")!;
  assert.match(header, /HttpOnly/);
  assert.match(header, /SameSite=Lax/);
});
