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
    env: {
      ...process.env,
      PORT: String(port),
      HOST: "127.0.0.1",
      VERCEL: "",
      PAYLLAR_STORE: "firestore",
      PAYLLAR_SCHEDULER_EMAIL: "scheduler@example.com",
      PAYLLAR_ORIGIN: origin,
      GOOGLE_CLOUD_PROJECT: "demo-payllar",
      OWNER_SECRET: "",
      PAYER_SECRET: "",
      SPONSOR_SECRET: "",
      PAYLLAR_OWNER_PASSKEY_HEX: "",
      STELLAR_RPC_URL: "http://127.0.0.1:1",
    },
    stdio: ["ignore", "ignore", "inherit"],
  });
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error("API process exited during startup");
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok)
        return async () => {
          const done = once(child, "exit");
          child.kill();
          await done;
        };
    } catch {
      /* Still booting */
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  child.kill();
  throw new Error("API failed to start");
}

test(
  "Firestore preserves passkeys and independent workspaces across instances and restarts",
  { skip: !local },
  async (t) => {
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
        method: body ? "POST" : "GET",
        body: body && JSON.stringify(body),
      });

    const first = await (await api("state", cookie)).json();
    assert.equal(first.name, "Northstar");
    assert.equal(first.business, undefined);
    await stopB();
    stopB = await start(35682);
    const again = await (await api("state", cookie, undefined, 35682)).json();
    assert.deepEqual(again, first);
    const back = await key("signin");
    assert.equal((await (await api("state", back.cookie)).json()).name, "Northstar");
    const other = await testPasskey(35681, 35682)("register");
    assert.notEqual(other.result.credentialIdHex, back.result.credentialIdHex);
    assert.equal((await api("state", "")).status, 401);
  },
);
