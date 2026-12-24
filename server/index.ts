import { installScheduler } from "./scheduler.js";
import { quote, displayRates } from "./rates.js";
import { config } from "dotenv";
import express, { type Request, type Response } from "express";
import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { randomBytes } from "node:crypto";
import { Contract, StrKey } from "@stellar/stellar-sdk";
import {
  findCredential,
  workspace,
  sessionExists,
  persistSessions,
  initWorkspaces,
  type Workspace,
} from "./workspaces.js";
import { beginPasskey, finishPasskey, signIn, signOut, signedInWorkspace } from "./passkeys.js";
import { state } from "./request-state.js";
import {
  apply,
  addCustomer,
  need,
  ownerAction,
  prepareOwner,
  preparePayment,
  uid,
  type Attempt,
  type Business,
} from "./business.js";
import {
  checkAccount,
  balances,
  broadcast,
  activateTestWallet,
  sponsorTransaction,
  submission,
  confirmed,
  decode,
  deploy,
  relay,
  InputError,
  network,
  publicKey,
  read,
  token,
  build,
  sha,
  vector,
} from "./network.js";
import { scAddress, scBytes, scI128, scU64 } from "./stellar.js";
config({ path: [".env.testnet", ".env"], quiet: true });
const manifest = JSON.parse(readFileSync("deployments/business.json", "utf8"));
const app = express();
if (process.env.PAYLLAR_STORE && process.env.PAYLLAR_STORE !== "firestore")
  throw Error("Invalid PAYLLAR_STORE.");
const hosted = process.env.PAYLLAR_STORE === "firestore";
const cookieName = hosted ? "__session" : "payllar_session";
if (hosted && !process.env.PAYLLAR_ORIGIN) throw Error("Set PAYLLAR_ORIGIN");
function cookie(req: Request) {
  const raw = String(req.headers.cookie || "")
    .split(";")
    .map((x) => x.trim())
    .find((x) => x.startsWith(cookieName + "="))
    ?.slice(cookieName.length + 1);
  return raw && /^[a-f0-9]{64}$/.test(raw) ? raw : "";
}
const random = () => randomBytes(32).toString("hex");
function origin(req: Request) {
  const host = req.get("host") || "";
  return new URL(
    process.env.PAYLLAR_ORIGIN ||
      (/^(localhost|127\.0\.0\.1)(:\d+)?$/.test(host) ? "http" : "https") + "://" + host,
  ).origin;
}
function setCookie(res: Response, value: string) {
  res.cookie(cookieName, value, {
    httpOnly: true,
    secure: origin(res.req).startsWith("https:"),
    sameSite: "lax",
    path: "/",
  });
}
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
const hits = new Map<string, { count: number; expiry: number }>();
app.use("/api", (req, res, next) => {
  res.set("Cache-Control", "private, no-store");
  if (req.method === "POST" && req.headers.origin !== origin(req))
    return res.status(403).json({ error: "Open Payllar directly and try again." });
  if (req.method === "POST" && !req.is("application/json"))
    return res.status(415).json({ error: "Expected JSON." });
  const id = cookie(req) || req.ip || "anon";
  const now = Date.now();
  if (hits.size > 1000) for (const [k, v] of hits) if (v.expiry < now) hits.delete(k);
  const h = hits.get(id);
  if (!h || h.expiry < now) hits.set(id, { count: 1, expiry: now + 60000 });
  else if (++h.count > 160) return res.status(429).json({ error: "Please wait a minute." });
  next();
});
if (hosted) {
  const { firestoreStore } = await import("./cloud-store.js");
  const { Firestore } = await import("@google-cloud/firestore");
  const db = new Firestore();
  installScheduler(app, db);
  app.use(firestoreStore(cookie, db));
} else if (!process.env.VERCEL) installScheduler(app);
type Handler = (req: Request, res: Response) => Promise<unknown> | unknown;
function api(method: "post" | "get", path: string, fn: Handler) {
  app[method]("/api/" + path, async (req: Request, res: Response) => {
    try {
      const result = await fn(req, res);
      if (!res.headersSent && result !== undefined) res.json(result);
    } catch (err) {
      if (err instanceof InputError) {
        res.status(400).json({ error: err.message });
        return;
      }
      console.error("Payllar request", path, err instanceof Error ? err.name : "Error");
      res.status(503).json({
        error: "Couldn’t confirm this with Stellar Testnet. Refresh to check the status before trying again.",
      });
    }
  });
}
function session(req: Request) {
  const id = signedInWorkspace(cookie(req));
  const s = id && sessionExists(id) ? workspace(id) : null;
  const key = req.get("x-payllar-credential");
  if (
    !s ||
    !s.passkey ||
    state().logins.get(cookie(req))?.credential !== s.passkey.credentialIdHex ||
    (key && s.passkey.credentialIdHex !== key)
  )
    throw new InputError("Please sign in again.");
  return s;
}
function business(req: Request) {
  const b = session(req).ledger;
  need(b, "Set up a wallet first.");
  return b;
}
function summary(s: Workspace) {
  return {
    businessName: s.businessName,
    credentialIdHex: s.passkey?.credentialIdHex,
    setupComplete: !!s.ledger?.rules.length,
  };
}
api("get", "health", () => ({ ok: true, network: "Stellar Testnet", mode: "testnet", writeEnabled: true }));
api("post", "session/reset", (req, res) => {
  signOut(cookie(req));
  setCookie(res, random());
  return { ok: true };
});
api("post", "passkey/options", async (req, res) => {
  need(["register", "signin"].includes(req.body.action), "Choose sign in or registration.");
  const c = cookie(req) || random();
  setCookie(res, c);
  return beginPasskey(c, origin(req), req.body);
});
api("post", "passkey/finish", async (req, res) => {
  const c = cookie(req);
  const verified = await finishPasskey(c, origin(req), req.body.response).catch(() => {
    throw new InputError("Couldn’t verify this passkey. Try again or use Chrome.");
  });
  const id = verified.action === "register" ? random() : verified.record!.id;
  const s = workspace(id);
  if (verified.action === "register") {
    s.businessName = verified.name;
    s.passkey = verified.passkey;
    persistSessions();
  }
  setCookie(res, signIn(c, id));
  return summary(s);
});
function recoverable(req: Request) {
  const fresh = session(req),
    previous = findCredential(String(req.body.credential));
  need(
    !fresh.ledger &&
      fresh.passkey &&
      previous &&
      previous.session.ledger?.backup &&
      previous.session.ledger.contract === req.body.contract,
    "Create a new passkey first and choose the current recovery file for this business.",
  );
  return { fresh, previous, key: publicKey(fresh.passkey), contract: previous.session.ledger.contract };
}
api("post", "recovery/message", async (req) => {
  const { fresh, key, contract } = recoverable(req);
  if (fresh.recoveryTx?.contract === contract) {
    const { tx, until } = fresh.recoveryTx;
    if ((await confirmed(decode(tx))) || until > Date.now()) return { pending: true };
  }
  const { nonce } = await balances(contract);
  const msg = vector(scBytes(sha(network)), scAddress(contract), scU64(nonce), scBytes(key));
  return { message: Buffer.from(msg.toXDR()).toString("base64url") };
});
api("post", "recovery/prepare", async (req) => {
  const { fresh, key, contract } = recoverable(req);
  const signature = Buffer.from(req.body.signature, "base64url");
  need(signature.length === 2420, "Invalid recovery file.");
  const sponsor = await relay("SPONSOR", contract);
  const tx = await build(
    sponsor.publicKey(),
    new Contract(contract).call("recover", scBytes(key), scBytes(signature)),
  );
  tx.sign(sponsor);
  fresh.recoveryTx = { contract, tx: tx.toXDR(), until: Date.now() + 145000 };
  persistSessions();
  return { ok: true };
});
api("post", "recovery/finish", async (req, res) => {
  const { fresh, previous, contract } = recoverable(req);
  need(fresh.recoveryTx?.contract === contract, "Start recovery again.");
  const { hash } = await broadcast(decode(fresh.recoveryTx.tx));
  const s = previous.session;
  s.passkey = fresh.passkey;
  s.ledger!.backup = false;
  s.schedulesFrozen = false;
  s.ledger!.history.unshift({ id: uid(), kind: "Recover", at: new Date().toISOString(), hash });
  fresh.passkey = null;
  delete fresh.recoveryTx;
  setCookie(res, signIn(cookie(req), previous.id));
  persistSessions();
  return { ...summary(s), hash };
});
api("post", "setup", async (req) => {
  const s = session(req);
  if (!s.ledger) {
    const { contract, hash } = await deploy(publicKey(s.passkey!), origin(req), manifest.wasmHash);
    s.ledger = {
      contract,
      rules: [],
      invoices: [],
      schedules: [],
      reserves: [],
      customers: [],
      rateKeys: {},
      pending: {},
      history: [{ id: uid(), kind: "Created", hash, at: new Date().toISOString() }],
    };
    persistSessions();
  }
  return { contract: s.ledger.contract };
});
function checkout(req: Request) {
  const key = String(req.params.token);
  need(/^[a-f0-9]{32}$/.test(key), "Invalid link.");
  initWorkspaces();
  const ref = state().checkoutIndex.get(key);
  const s = ref && state().sessions.get(ref.sessionId);
  const b = s?.ledger;
  const inv = b?.invoices.find((i) => i.token === key);
  need(s && b && inv, "This link is unavailable. Ask for a new invoice.");
  return { b, inv, s };
}
function attempt(b: Business, id: string, token?: string) {
  const a = b.pending[id];
  need(a && a.id === id && a.token === token, "This approval expired. Refresh and try again.");
  return a;
}
// A wallet preview is not a submission. Persist the sponsored envelope before
// broadcasting so a retry on another instance can look up the same outer hash.
function envelope(a: Attempt) {
  return a.signer === "test" || a.signer === "external" ? a.sponsored : a.tx;
}
function store(b: Business, a: Attempt) {
  const now = Date.now() / 1000;
  for (const [id, item] of Object.entries(b.pending))
    if (item.until < now - 86400 || (!envelope(item) && item.until < now)) delete b.pending[id];
  need(
    b.pending[a.id] || Object.keys(b.pending).length < 40,
    "There are too many pending requests. Try later.",
  );
  b.pending[a.id] = a;
  persistSessions();
  return {
    id: a.id,
    challenge: a.challenge,
    tx: a.signer === "external" ? a.tx : undefined,
    hashToSign: a.signer === "test" ? Buffer.from(decode(a.tx!).hash()).toString("base64") : undefined,
  };
}
function finish(s: Workspace, a: Attempt, result: { hash: string; result: any }) {
  const b = s.ledger!;
  const allocations =
    a.change.kind === "Payment" && Array.isArray(result.result) ? result.result.map(String) : undefined;
  if (a.nonce) need(String(result.result) === String(BigInt(a.nonce) + 1n), "Check the approval status.");
  apply(b, a, result.hash, allocations);
  if (a.change.kind === "Freeze" || a.change.kind === "Unfreeze")
    s.schedulesFrozen = a.change.kind === "Freeze";
  if (a.change.name) s.businessName = a.change.name;
  if (a.change.invoice) {
    const i = a.change.invoice;
    const sessionId = [...state().sessions].find(([, v]) => v === s)![0];
    state().checkoutIndex.set(i.token, { sessionId, targetId: i.id, kind: i.reusable ? "link" : "invoice" });
  }
  persistSessions();
  return { hash: result.hash };
}
async function submit(s: Workspace, body: any, token?: string) {
  const b = s.ledger;
  need(b, "Finish wallet setup first.");
  const previous = b.history.find((r) => r.id === body.id);
  if (previous && (!token || b.invoices.some((i) => i.id === previous.invoice && i.token === token)))
    return { hash: previous.hash };
  const a = attempt(b, body.id, token);
  const xdr = envelope(a);
  need(xdr, "Approve this action first.");
  need(a.until * 1000 > Date.now(), "This request expired. Try again.");
  return finish(s, a, await broadcast(submission(xdr)));
}
async function authorizePayment(b: Business, body: any, token?: string) {
  const a = attempt(b, body.id, token);
  need(a.tx && (a.signer === "external" || a.signer === "test"), "Choose a wallet first.");
  need(a.until * 1000 > Date.now(), "This request expired. Review the amount again.");
  if (a.sponsored) return { id: a.id };
  const expected = decode(a.tx);
  let signed = expected;
  try {
    if (a.signer === "test") {
      expected.addSignature(expected.source, body.signature);
    } else {
      signed = decode(body.signed);
      need(
        signed.signatures.length && Buffer.from(expected.hash()).equals(Buffer.from(signed.hash())),
        "Wallet transaction changed.",
      );
    }
  } catch {
    throw new InputError("Your wallet didn’t sign this payment. Review the amount and try again.");
  }
  a.sponsored = (await sponsorTransaction(signed)).toXDR();
  persistSessions();
  return { id: a.id };
}
api("post", "customers", (req) => {
  const customer = addCustomer(business(req), req.body);
  persistSessions();
  return customer;
});
api("get", "rates", displayRates);
api("post", "quote", async (req) => {
  business(req);
  const { amount, price, local, currency } = await quote(String(req.body.currency), String(req.body.local));
  return { amount, price, local, currency };
});
const addresses: string[] = JSON.parse(readFileSync("deployments/recipients.json", "utf8"));
api("post", "example", async (req) => {
  session(req);
  const address = addresses[Number(req.body.index) - 1];
  need(address, "Enter a receiving address for this recipient.");
  await checkAccount(address);
  return { address };
});
api("post", "fund", async (req) => {
  const b = business(req);
  need(
    b.rules[0]?.recipient === b.contract && !b.funded,
    "Starter funds are only available once for a Payllar wallet.",
  );
  need(
    !Object.values(b.pending).some((a) => a.change.kind === "Fund"),
    "Check the existing funding request first.",
  );
  const payer = await relay("PAYER", b.contract);
  const tx = await build(
    payer.publicKey(),
    new Contract(token).call(
      "transfer",
      scAddress(payer.publicKey()),
      scAddress(b.contract),
      scI128(250000000),
    ),
  );
  tx.sign(payer);
  return store(b, {
    id: uid(),
    signer: "PAYER",
    until: Math.floor(Date.now() / 1000) + 145,
    tx: (await sponsorTransaction(tx)).toXDR(),
    change: { kind: "Fund", amount: "250000000" },
  });
});
api("post", "prepare", async (req) => {
  const b = business(req);
  const a = await ownerAction(b, req.body);
  return {
    ...store(b, a),
    credential: Buffer.from(session(req).passkey!.credentialIdHex, "hex").toString("base64url"),
  };
});
api("post", "approve", async (req) => {
  const b = business(req);
  const a = attempt(b, req.body.id);
  need(!a.tx, "This action is already prepared.");
  await prepareOwner(b, a, req.body.response);
  return store(b, a);
});
api("post", "submit", (req) => submit(session(req), req.body));
api("post", "deposit", async (req) => {
  const b = business(req);
  return store(b, await preparePayment(b, req.body));
});
api("post", "deposit/authorize", (req) => authorizePayment(business(req), req.body));
api("post", "checkout/:token/test-wallet", async (req) => {
  const { s, inv } = checkout(req);
  need(inv.status === "open", "This payment is closed.");
  const key = req.body.publicKey;
  need(typeof key === "string" && /^[A-Za-z0-9+/]{43}=$/.test(key), "Invalid Testnet public key.");
  const address = StrKey.encodeEd25519PublicKey(Buffer.from(key, "base64"));
  const wallets = (s.checkoutWallets ??= {});
  for (const [id, wallet] of Object.entries(wallets)) if (wallet.expires <= Date.now()) delete wallets[id];
  need(Object.keys(wallets).length < 250, "Test wallets are busy. Try again later.");
  await activateTestWallet(address);
  const walletId = uid();
  wallets[walletId] = { token: inv.token, address, expires: Date.now() + 3600000 };
  persistSessions();
  return { walletId, address };
});
api("post", "checkout/:token/prepare", async (req) => {
  const { b, inv, s } = checkout(req);
  need(["external", "test"].includes(req.body.source), "Select a wallet.");
  const input = { ...req.body };
  if (input.source === "test") {
    const wallet = s.checkoutWallets?.[input.walletId];
    need(
      wallet && wallet.token === inv.token && wallet.expires > Date.now(),
      "This test wallet expired. Reload checkout to get a new one.",
    );
    input.address = wallet.address;
  }
  const a = await preparePayment(b, input, inv);
  if (a.preview?.shortfall) return { preview: a.preview };
  return { ...store(b, a), preview: a.preview, until: a.until };
});
api("post", "checkout/:token/authorize", (req) => {
  const { b, inv } = checkout(req);
  return authorizePayment(b, req.body, inv.token);
});
api("post", "checkout/:token/submit", (req) => {
  const { s, inv } = checkout(req);
  return submit(s, req.body, inv.token);
});
async function sync(s: Workspace, token?: string) {
  const b = s.ledger;
  if (!b) return;
  const pending = Object.values(b.pending).filter((a) => envelope(a) && (!token || a.token === token));
  for (const a of pending.slice(0, 8)) {
    const got = await confirmed(submission(envelope(a)!));
    if (got) finish(s, a, got);
    else if (a.until * 1000 < Date.now() - 60000) {
      delete b.pending[a.id];
      persistSessions();
    }
  }
}
api("post", "sync", async (req) => {
  await sync(session(req));
  return { ok: true };
});
api("post", "checkout/:token/sync", async (req) => {
  const { s, inv } = checkout(req);
  await sync(s, inv.token);
  return { ok: true };
});
api("get", "checkout/:token", async (req) => {
  const { s, b, inv } = checkout(req);
  const receipt = typeof req.query.receipt === "string" ? req.query.receipt : "";
  const pending = b.pending[receipt];
  const entry = b.history.find(
    (r) => r.kind === "Payment" && r.invoice === inv.id && (!inv.reusable || r.id === req.query.receipt),
  );
  const fresh =
    inv.quote && !entry && inv.status === "open" && !pending
      ? await quote(inv.quote.currency, inv.quote.local)
      : undefined;
  return {
    name: s.businessName,
    quote: inv.quote,
    amount:
      entry?.amount ??
      (pending?.token === inv.token ? pending.change.amount : undefined) ??
      fresh?.amount ??
      inv.amount,
    note: inv.note,
    title: inv.reusable ? inv.customer : "Invoice",
    id: inv.id,
    due: inv.due,
    status: inv.status,
    confirming: !!(pending && envelope(pending) && pending.token === inv.token && !entry),
    hash: entry?.hash,
    paidAt: entry?.at,
    contract: b.contract,
  };
});
api("get", "state", async (req, res) => {
  let s: Workspace;
  try {
    s = session(req);
  } catch {
    res.status(401).json({ error: "Please sign in." });
    return;
  }
  const b = s.ledger;
  if (!b) return { name: s.businessName };
  const { pending, rateKeys, ...details } = b;
  const { funds, ...values } = await balances(b.contract);
  need(
    b.reserves.every((f) => funds[f.id]) && b.reserves.length === Object.keys(funds).length,
    "Refresh to sync your reserve balances.",
  );
  const external =
    b.rules.length && b.rules[0].recipient !== b.contract
      ? String(await read(token, "balance", scAddress(b.rules[0].recipient)))
      : undefined;
  const examplesInUse = b.rules.filter((r) => addresses.includes(r.recipient)).map((r) => r.recipient);
  return {
    ...details,
    ...values,
    reserves: b.reserves.map((f) => ({ ...f, ...funds[f.id] })),
    external,
    name: s.businessName,
    examplesInUse,
    needsSync: Object.values(pending).some(envelope),
  };
});
api("get", "export.csv", (req, res) => {
  const b = business(req);
  const rows = [["Date", "Action", "Invoice", "XLM", "Recipient or source", "Transaction", "Reserve"]];
  for (const h of b.history) {
    rows.push([
      h.at,
      h.kind,
      h.invoice || "",
      h.amount ? (Number(h.amount) / 1e7).toFixed(7) : "",
      h.target || "",
      h.hash,
      b.reserves
        .find((f) => f.id === h.reserveId)
        ?.name.replace(/[^a-zA-Z0-9 ._-]/g, "")
        .trim() || "",
    ]);
    const invoice = b.invoices.find((i) => i.id === h.invoice);
    if (invoice && h.allocations)
      for (const [index, n] of h.allocations.entries()) {
        const rule = invoice.rules[index];
        const label = rule.label.replace(/[^a-zA-Z0-9 ._-]/g, "");
        rows.push([
          h.at,
          "Allocated to " + label,
          invoice.id,
          (Number(n) / 1e7).toFixed(7),
          rule.recipient,
          h.hash,
          rule.save ? label : "",
        ]);
      }
  }
  res
    .type("text/csv")
    .attachment("payllar.csv")
    .send(rows.map((r) => r.join(",")).join("\r\n"));
});
app.use("/api", (_, res) => res.status(404).json({ error: "Not found" }));
const dir = resolve("public");
if (existsSync(resolve(dir, "index.html"))) {
  app.use(express.static(dir));
  app.get("*", (_, res) => res.sendFile(resolve(dir, "index.html")));
}
export default app;
if (!process.env.VERCEL) app.listen(Number(process.env.PORT || 3000), process.env.HOST || "0.0.0.0");
