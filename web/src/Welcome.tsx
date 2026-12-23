import { Busy } from "./Controls";
import { useEffect, useRef, useState } from "react";
import { api, openWorkspace, prepareSignIn } from "./api";
import { IconFace, IconInvoice, IconLock, IconRepeat, IconWallet } from "./icons";
import type { WorkspaceSession } from "./types";
import "./welcome.css";

export function Wordmark() {
  return (
    <span className="pay-logo">
      <svg width="31" height="31" viewBox="0 0 32 32" fill="currentColor" aria-hidden="true">
        <path d="M3 29V11A9 9 0 0 1 12 2h8a10 10 0 0 1 9.6 7.2H13a3 3 0 0 0-3 3V22a7 7 0 0 1-7 7ZM12.6 17v-3A2.6 2.6 0 0 1 15 11.5h15a10.2 10.2 0 0 1-10.1 10.3h-7.3V17ZM12.6 24.2h7.8l-7.8 6.1z" />
      </svg>
      Payllar
    </span>
  );
}

function Planner() {
  const [amount, setAmount] = useState("");
  const [share, setShare] = useState("");
  const valid = Number(amount) > 0 && share !== "" && Number(share) >= 0 && Number(share) < 100;
  const split = (value: number) => (value / 1e7).toLocaleString("en", { maximumFractionDigits: 7 }) + " XLM";
  const total = Math.round(Number(amount) * 1e7);
  const saved = Math.floor((total * Math.round(Number(share) * 100)) / 10000);
  return (
    <div className="pay-planner glass">
      <strong>Calculate your split</strong>
      <label className="pay-line">
        Customer payment
        <span>
          <input
            type="number"
            min="0.0000001"
            step="0.0000001"
            placeholder="Amount"
            value={amount}
            onChange={(e) => setAmount(e.target.value)}
          />{" "}
          XLM
        </span>
      </label>
      <label className="pay-line">
        Reserve
        <span>
          <input
            type="number"
            min="0"
            max="99.99"
            step="0.01"
            placeholder="Share"
            value={share}
            onChange={(e) => setShare(e.target.value)}
          />{" "}
          %
        </span>
      </label>
      <div aria-live="polite">
        {valid && (
          <div
            className="pay-strip"
            style={{ gridTemplateColumns: 100 - Number(share) + "fr " + Number(share) + "fr" }}
          >
            <i />
            <i />
          </div>
        )}
        <div className="pay-line">
          <span>
            <i />
            Business
          </span>
          <b>{valid ? split(total - saved) : "—"}</b>
        </div>
        <div className="pay-line">
          <span>
            <i />
            Reserve
          </span>
          <b>{valid ? split(saved) : "—"}</b>
        </div>
      </div>
    </div>
  );
}

export function Welcome({
  workspace,
  onOpen,
}: {
  workspace: WorkspaceSession | null;
  onOpen: (workspace: WorkspaceSession) => void;
}) {
  const [screen, setScreen] = useState<"home" | "register" | "signin">("home");
  const [name, setName] = useState("");
  const mac = /Mac/.test(navigator.platform) && navigator.maxTouchPoints < 2;
  const prepared = useRef<{ options: Awaited<ReturnType<typeof prepareSignIn>>; expires: number }>();
  const [preparing, setPreparing] = useState(false);
  const [retry, setRetry] = useState(false);
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    api("/api/health")
      .then((data) => {
        if (data.mode !== "testnet" || !data.writeEnabled) throw new Error("Testnet unavailable.");
        if (active) setReady(true);
      })
      .catch(() => {
        if (active) setError("Payllar is unavailable. Refresh to try again.");
      });
    return () => {
      active = false;
    };
  }, []);
  async function warmSignIn() {
    prepared.current = undefined;
    setPreparing(true);
    try {
      const expires = Date.now() + 45_000;
      prepared.current = { options: await prepareSignIn(), expires };
    } catch {
      // The submit button can request a fresh challenge if preloading failed.
    } finally {
      setPreparing(false);
    }
  }
  function change(next: typeof screen) {
    if (busy) return;
    setRetry(false);
    prepared.current = undefined;
    if (next === "signin" && !preparing) void warmSignIn();
    setError("");
    setScreen(next);
    window.scrollTo(0, 0);
  }
  const start = () => (workspace ? onOpen(workspace) : change("register"));
  const register = screen === "register";
  const cta = workspace ? "Open dashboard" : "Get started with Face ID";
  async function submit(e: React.FormEvent, phone = false) {
    e.preventDefault();
    if (busy || preparing) return;
    if (register && !name.trim()) return setError("Enter your business name.");
    setBusy(true);
    setError("");
    try {
      const cached = prepared.current;
      prepared.current = undefined;
      const options = !register && cached && cached.expires > Date.now() ? cached.options : undefined;
      onOpen(await openWorkspace(register ? name.trim() : undefined, { options, phone }));
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sign-in failed. Please try again.");
      setRetry(true);
      if (!register) void warmSignIn();
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="welcome">
      <Busy message={busy ? "Waiting for your passkey…" : ""} />
      <div className="ambient" />
      <header className="pay-header">
        <button disabled={busy} onClick={() => change("home")} aria-label="Payllar homepage">
          <Wordmark />
        </button>
        {screen === "home" ? (
          <>
            <nav aria-label="Product">
              <a href="#how">How it works</a>
              <a href="#splits">Splits &amp; Reserve</a>
              <a href="#security">Security</a>
            </nav>
            <button className="pay-access" onClick={() => (workspace ? onOpen(workspace) : change("signin"))}>
              <IconFace />
              {workspace ? "Dashboard" : "Sign in"}
            </button>
          </>
        ) : (
          <button disabled={busy} onClick={() => change("home")}>
            ← Back
          </button>
        )}
      </header>
      {screen === "home" ? (
        <main>
          <section className="pay-intro">
            <div className="pay-kicker">
              <svg width="20" height="20" viewBox="0 0 28 28" fill="none" aria-hidden="true">
                <path
                  d="M4 15A10 10 0 0 1 21 6M24 13A10 10 0 0 1 7 22M1.5 16.8l24-12.2M2.5 23.3l24-12.2"
                  stroke="currentColor"
                  strokeWidth="2.3"
                  strokeLinecap="round"
                />
              </svg>
              Business payments on Stellar
            </div>
            <h1>
              Your entire payment <span>workflow, in one place.</span>
            </h1>
            <p>
              Create invoices, accept XLM payments, automatically divide your earnings and manage payouts to
              your team. Keep track of it all in one place.
            </p>
            <button className="pay-primary" disabled={!ready && !workspace} onClick={start}>
              <IconFace size={22} />
              {cta} <span aria-hidden="true">→</span>
            </button>
            {!workspace && <small>No password needed. You can also use a fingerprint or device PIN.</small>}
            {error && <p role="alert">{error}</p>}
          </section>
          <section className="pay-steps glass" id="how">
            <h2>Sign in. Send an invoice. Get paid.</h2>
            <div>
              <article>
                <IconFace size={26} />
                <h3>Sign in with Face ID</h3>
                <p>
                  Enter your business name and create a passkey. Use it whenever you return to your dashboard.
                </p>
              </article>
              <article>
                <IconInvoice size={26} />
                <h3>Send an invoice</h3>
                <p>
                  Price your work in XLM, USD, GBP, EUR or NGN. Share a link or QR code with your customer.
                </p>
              </article>
              <article>
                <IconRepeat size={26} />
                <h3>Get paid in XLM</h3>
                <p>
                  Your customer pays once. Payllar records the payment and sends each share to the right
                  wallet.
                </p>
              </article>
              <article>
                <IconWallet size={26} />
                <h3>No transaction fees</h3>
                <p>Payllar covers the Stellar network fee for you and your customers.</p>
              </article>
            </div>
          </section>
          <section className="pay-topic" id="splits">
            <div>
              <div className="pay-kicker">
                <IconRepeat /> Splits &amp; Reserve
              </div>
              <h2>
                Choose your split.
                <br />
                Set money aside.
              </h2>
              <p>
                Choose who gets a share of each payment. Set a savings goal and let Payllar set money aside as
                your customers pay.
              </p>
              <p>
                Schedule payments from your available balance or a reserve. Approve the recipient, amount and
                frequency once with your passkey.
              </p>
            </div>
            <Planner />
          </section>
          <section className="pay-topic" id="security">
            <div>
              <div className="pay-kicker">
                <IconLock />
                Passkey security
              </div>
              <h2>One less password to remember.</h2>
              <p>
                When you sign in with Face ID, your device confirms it’s you. Payllar never sees or stores
                your face.
              </p>
              <button className="pay-link" onClick={start} disabled={!ready}>
                {cta} →
              </button>
            </div>
            <div className="pay-faq">
              <details open>
                <summary>How does my passkey work?</summary>
                <p>
                  Your device unlocks your passkey with Face ID, a fingerprint or your screen lock. Payllar
                  checks the proof from your device each time you sign in.
                </p>
              </details>
              <details>
                <summary>Do I need a wallet?</summary>
                <p>Create a Payllar wallet with your passkey or use a Stellar Testnet receiving address.</p>
              </details>
              <details>
                <summary>Does my customer need an account?</summary>
                <p>
                  No. Your customer opens the payment link, reviews the amount and pays without signing in to
                  a business dashboard.
                </p>
              </details>
            </div>
          </section>
          <footer>
            <Wordmark />
            <a href="#how">How it works ↑</a>
          </footer>
        </main>
      ) : (
        <main className="pay-auth">
          <form onSubmit={submit} className="glass">
            <small>{register ? "Stellar Testnet" : "Passkey sign-in"}</small>
            <div className="pay-face">
              <IconFace size={46} />
            </div>
            <h1>{register ? "Create your workspace" : "Welcome back"}</h1>
            <p>
              {register
                ? "Enter your business name, then save a passkey to open your workspace."
                : mac
                  ? "Choose your saved Payllar passkey. Use Touch ID or your Mac password if prompted."
                  : "Choose your saved Payllar passkey and unlock it on your device."}
            </p>
            {register && (
              <>
                <label>
                  Business name
                  <input
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    maxLength={80}
                    autoComplete="organization"
                    required
                    disabled={busy}
                  />
                </label>
                <small>This name appears on invoices. You can change it later.</small>
              </>
            )}
            {error && <p role="alert">{error}</p>}
            <button className="pay-primary" disabled={busy || preparing} type="submit">
              <IconFace />
              {busy
                ? "Waiting for your device…"
                : preparing
                  ? "Getting ready…"
                  : register
                    ? "Create passkey"
                    : "Sign in with a passkey"}
            </button>
            {register && (
              <small>
                {mac
                  ? "Use Touch ID, a password manager or a nearby phone."
                  : "Use Face ID, your fingerprint or your device PIN."}
              </small>
            )}
            {!register && (mac || retry) && (
              <button
                className="pay-link alternative-device"
                type="button"
                disabled={busy || preparing}
                onClick={(e) => submit(e, true)}
              >
                Use a passkey from another device
              </button>
            )}
            {!register && retry && <small>Use a passkey created for {window.location.hostname}.</small>}
            <div className="account-switch">
              <span>{register ? "Already have an account?" : "New to Payllar?"}</span>
              <button type="button" disabled={busy} onClick={() => change(register ? "signin" : "register")}>
                {register ? "Sign in" : "Sign up"}
              </button>
            </div>
          </form>
        </main>
      )}
    </div>
  );
}
