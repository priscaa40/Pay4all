import { Equivalent } from "./Currency";
import { useEffect, useRef, useState } from "react";
import { api, ApiError } from "./api";
import { fmt, post, reason, xlmDigits } from "./payments";
import { Copy, Busy, Hash } from "./Controls";
import { readTestnetWallet } from "./wallet";
import { IconWallet } from "./icons";
import { Wordmark } from "./Welcome";

type Bill = {
  name: string;
  title: string;
  quote?: { currency: string; local: string };
  note: string;
  due: string;
  status: string;
  confirming: boolean;
  amount: string;
  hash?: string;
  paidAt: string;
  id: string;
};
type Source = "external" | "test";
type Preview = {
  address: string;
  amount: string;
  available: string;
  shortfall?: string;
};
type Preparation = {
  source: Source;
  preview: Preview;
  until?: number;
  tx?: string;
  hashToSign?: string;
  id?: string;
};
const base64 = (bytes: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(bytes)));

// One non-exportable, disposable signing key per checkout. Only the public
// key and the signature for the reviewed payment ever leave the browser.
async function newTestWallet(path: string) {
  const key = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, [
    "sign",
    "verify",
  ])) as CryptoKeyPair;
  const publicKey = base64(await crypto.subtle.exportKey("raw", key.publicKey));
  const { walletId, address } = await post(path + "test-wallet", { publicKey });
  return { walletId, address, privateKey: key.privateKey };
}
export function Checkout({ token }: { token: string }) {
  const path = "checkout/" + token + "/";
  const [data, set] = useState<Bill>();
  const [busy, phase] = useState("");
  const [error, fail] = useState("");
  const [order, review] = useState<Preparation>();
  const [expired, expire] = useState(false);
  const [submitted, sent] = useState(false);
  const view = order?.preview;
  const testWallet = useRef<Awaited<ReturnType<typeof newTestWallet>>>();
  const selector = useRef<HTMLDetailsElement>(null);
  useEffect(() => {
    function close(e: Event) {
      const menu = selector.current;
      if (menu?.open && !menu.contains(e.target as Node)) menu.open = false;
    }
    document.addEventListener("pointerdown", close);
    document.addEventListener("focusin", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("focusin", close);
    };
  }, []);
  function changeWallet() {
    review(undefined);
    fail("");
    void load().catch((e) => fail(reason(e)));
  }
  async function load() {
    const receipt = new URLSearchParams(location.search).get("receipt") || "";
    const next: Bill = await api("/api/checkout/" + token + "?receipt=" + encodeURIComponent(receipt));
    set(next);
    sent(next.confirming);
    return next;
  }
  useEffect(() => {
    void load().catch((e) => fail(reason(e)));
  }, [token]);
  useEffect(() => {
    if (!order?.until) return;
    const timer = setTimeout(() => expire(true), Math.max(0, order.until * 1000 - Date.now() - 5000));
    return () => clearTimeout(timer);
  }, [order]);
  async function check() {
    try {
      phase("Checking payment status…");
      fail("");
      await post(path + "sync");
      await load();
    } catch (e) {
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  async function prepare(source: Source, fund = false) {
    if (busy) return;
    phase(
      fund
        ? "Adding test XLM…"
        : source === "test"
          ? "Checking the test wallet balance…"
          : "Connect your Testnet wallet…",
    );
    fail("");
    try {
      if (source === "test" && !testWallet.current) {
        phase("Funding your test wallet…");
        testWallet.current = await newTestWallet(path);
      }
      const wallet =
        source === "external"
          ? await readTestnetWallet(await import("@stellar/varial-sdk"))
          : { walletId: testWallet.current!.walletId };
      if (!fund) phase("Checking your wallet balance…");
      const prepared = await post(path + "prepare", { source, fund, ...wallet });
      review({ ...prepared, source });
      expire(false);
    } catch (e) {
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  async function pay() {
    if (!order?.id || busy || !order.until) return;
    const id = order.id;
    fail("");
    let attempted = false;
    try {
      if (order.until * 1000 <= Date.now() + 5000) {
        expire(true);
        return;
      }
      let approval;
      if (order.source === "external") {
        phase("Review and sign in your wallet…");
        const ext = await import("@stellar/varial-sdk");
        const wallet = await readTestnetWallet(ext, order.preview.address);
        const result = await ext.signTransaction(order.tx!, wallet);
        if (result.error || !result.signedTxXdr) throw Error("Your wallet didn’t sign the transaction.");
        await readTestnetWallet(ext, wallet.address);
        approval = { signed: result.signedTxXdr };
      } else {
        phase("Signing your payment…");
        const wallet = testWallet.current;
        if (!wallet || wallet.address !== order.preview.address || !order.hashToSign)
          throw Error("Choose your test wallet again.");
        const digest = Uint8Array.from(atob(order.hashToSign), (c) => c.charCodeAt(0));
        approval = { signature: base64(await crypto.subtle.sign("Ed25519", wallet.privateKey, digest)) };
      }
      if (order.until * 1000 <= Date.now()) {
        expire(true);
        return;
      }
      phase("Authorizing your payment…");
      await post(path + "authorize", { id, ...approval });
      phase("Confirming your payment on Stellar…");
      history.replaceState({}, "", "?receipt=" + id);
      attempted = true;
      sent(true);
      review(undefined);
      try {
        await post(path + "submit", { id });
      } catch (e) {
        // A definitive rejection needs a new review. Only an uncertain
        // submission should send the customer to payment status.
        if (e instanceof ApiError && [400, 403, 415, 429].includes(e.status)) {
          history.replaceState({}, "", location.pathname);
          sent(false);
        }
        throw e;
      }
      await load();
    } catch (e) {
      if (attempted) {
        const next = await load().catch(() => undefined);
        if (next?.hash) return;
      }
      fail(reason(e));
    } finally {
      phase("");
    }
  }
  const settled = !!data?.hash;
  const confirming = !settled && (submitted || data?.confirming);
  const open = data?.status === "open" && !settled && !confirming;
  const amount = view?.amount || data?.amount;
  const insufficient = view?.shortfall !== undefined;
  return (
    <div className="stage merchant live">
      <div className="ambient" />
      <Busy message={busy || (!data && !error ? "Opening checkout…" : "")} />
      <div className="shell">
        <header className="workspace-header checkout-header">
          <div className="checkout-brand">
            <Wordmark />
            <span className="chip">Testnet</span>
          </div>
          {open && order && view && (
            <details
              ref={selector}
              className="wallet-selector"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.currentTarget.open = false;
                  e.currentTarget.querySelector("summary")?.focus();
                }
              }}
            >
              <summary>
                <IconWallet size={18} />
                <span>{order.source === "test" ? "Test wallet" : "Connected wallet"}</span>
                <b>{fmt(view.available)}</b>
                <span aria-hidden="true">⌄</span>
              </summary>
              <div className="wallet-popover">
                <small>Stellar Testnet · Wallet address</small>
                <code>{view.address}</code>
                <div className="line">
                  <Copy value={view.address} label="Copy address" />
                  <button className="plain" onClick={changeWallet}>
                    Change wallet
                  </button>
                </div>
              </div>
            </details>
          )}
        </header>
        <main className="glass sheet setup-sheet checkout compact">
          {data && (
            <>
              <div className="bill-heading">
                <span className="bill-initial" aria-hidden="true">
                  {data.name[0].toUpperCase()}
                </span>
                <h1>
                  {settled
                    ? "Payment sent"
                    : confirming
                      ? "Payment submitted"
                      : open
                        ? "Pay " + data.name
                        : data.name}
                </h1>
                <small>
                  {(settled || confirming) && data.name + " · "}
                  {data.title === "Invoice" ? "Invoice #" + data.id : data.title}
                </small>
              </div>
              <div className="bill-amount">
                {data.quote && !view && open && <small>Estimated payment</small>}
                <strong>
                  {xlmDigits(BigInt(amount!))} <em>XLM</em>
                </strong>
                {data.quote ? (
                  <span>
                    {Number(data.quote.local).toLocaleString("en", {
                      style: "currency",
                      currency: data.quote.currency,
                      currencyDisplay: "narrowSymbol",
                    })}{" "}
                    {data.quote.currency}
                  </span>
                ) : (
                  open && amount && <Equivalent amount={amount} />
                )}
              </div>
              {data.note && <p>{data.note}</p>}
              {data.due && (
                <div className="line bill-due">
                  <span>Due date</span>
                  <b>
                    {new Date(data.due + "T00:00:00").toLocaleDateString("en-GB", {
                      day: "numeric",
                      month: "short",
                      year: "numeric",
                    })}
                  </b>
                </div>
              )}
              {data.hash ? (
                <>
                  <p>{new Date(data.paidAt).toLocaleString()}</p>
                  <Hash value={data.hash} />
                  <button className="btn" onClick={() => window.print()}>
                    Print receipt
                  </button>
                </>
              ) : confirming ? (
                <>
                  <p>Waiting for confirmation from Stellar. Check the status before trying again.</p>
                  <button className="btn" onClick={check}>
                    Check payment status
                  </button>
                </>
              ) : !open ? (
                <p>This payment is closed.</p>
              ) : order && view ? (
                <>
                  {insufficient ? (
                    <>
                      <p role="alert" className="bill-short">
                        You need {fmt(view.shortfall)} more to pay with this wallet.
                      </p>
                      {order.source === "test" && (
                        <button className="btn primary" onClick={() => prepare("test", true)}>
                          Add test XLM
                        </button>
                      )}
                      <button
                        className={order.source === "external" ? "btn primary" : "plain"}
                        onClick={changeWallet}
                      >
                        Use another wallet
                      </button>
                    </>
                  ) : expired ? (
                    <>
                      <p>Review a fresh amount before approving this payment.</p>
                      <button className="btn primary" onClick={() => prepare(order.source)}>
                        Update amount
                      </button>
                    </>
                  ) : (
                    <>
                      <div className="bill-fee">✓ Payllar covers the network fee</div>
                      <button className="btn primary" onClick={pay}>
                        Pay {fmt(view.amount)} <span aria-hidden="true">→</span>
                      </button>
                    </>
                  )}
                </>
              ) : (
                <>
                  <button className="choice" onClick={() => prepare("external")}>
                    <span>
                      <b>Pay with my wallet</b>
                      <small>Connect your Stellar Testnet wallet to pay.</small>
                    </span>
                    →
                  </button>
                  <button className="choice" onClick={() => prepare("test")}>
                    <span>
                      <b>Pay with a test wallet</b>
                      <small>We’ll provide a wallet with test XLM.</small>
                    </span>
                    →
                  </button>
                  <small>Transactions on Stellar Testnet are public.</small>
                </>
              )}
            </>
          )}
          {error && <p role="alert">{error}</p>}
          {!data && error && (
            <button className="btn" onClick={() => location.reload()}>
              Try again
            </button>
          )}
        </main>
      </div>
    </div>
  );
}
