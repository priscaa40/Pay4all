import { useEffect, useState } from "react";
import { api, ApiError } from "./api";
import { fmt, post, reason } from "./payments";
import { Address, Busy, Hash, Steps } from "./Controls";
import { readTestnetWallet } from "./wallet";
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
  balance: string;
  available: string;
  fee?: string;
  shortfall?: string;
};
type Preparation = { source: Source; preview: Preview; until?: number; tx?: string; id?: string };
export function Checkout({ token }: { token: string }) {
  const path = "checkout/" + token + "/";
  const [data, set] = useState<Bill>();
  const [busy, phase] = useState("");
  const [error, fail] = useState("");
  const [order, review] = useState<Preparation>();
  const [expired, expire] = useState(false);
  const [submitted, sent] = useState(false);
  const view = order?.preview;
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
      const wallet =
        source === "external" ? await readTestnetWallet(await import("@stellar/varial-sdk")) : undefined;
      if (wallet) phase("Checking your wallet balance…");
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
      let signed;
      if (order.source === "external") {
        phase("Review and sign in your wallet…");
        const ext = await import("@stellar/varial-sdk");
        const wallet = await readTestnetWallet(ext, order.preview.address);
        const result = await ext.signTransaction(order.tx!, wallet);
        if (result.error || !result.signedTxXdr) throw Error("Your wallet didn’t sign the transaction.");
        await readTestnetWallet(ext, wallet.address);
        signed = result.signedTxXdr;
      }
      if (order.until * 1000 <= Date.now()) {
        expire(true);
        return;
      }
      phase("Confirming your payment on Stellar…");
      history.replaceState({}, "", "?receipt=" + id);
      attempted = true;
      sent(true);
      review(undefined);
      try {
        await post(path + "submit", { id, signed });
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
        <header className="workspace-header">
          <Wordmark />
          <span className="chip">Stellar Testnet</span>
        </header>
        <main className="glass sheet setup-sheet checkout compact">
          {data && (
            <>
              <span className="eyebrow">{data.name}</span>
              <h1>{settled ? "Payment received" : confirming ? "Payment submitted" : data.title}</h1>
              {open && <Steps step={view ? 1 : 0} labels={["Wallet", "Review", "Pay"]} />}
              <strong className="big">
                {data.quote ? data.quote.local + " " + data.quote.currency : fmt(amount)}
              </strong>
              {data.quote && (
                <span>
                  {settled ? "Paid " : confirming ? "Submitted " : view ? "You pay " : "Current estimate · "}
                  {fmt(amount)}
                </span>
              )}
              <small>
                #{data.id}
                {data.due ? " · Due " + data.due : ""}
              </small>
              {data.note && <p>{data.note}</p>}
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
                  <section className="payer">
                    <div className="line">
                      <b>{order.source === "test" ? "Test wallet" : "Your wallet"}</b>
                      <Address value={view.address} />
                    </div>
                    <div className="line">
                      <small>Wallet balance</small>
                      <span>{fmt(view.balance)}</span>
                    </div>
                    <div className="line">
                      <small>Available to spend</small>
                      <span>{fmt(view.available)}</span>
                    </div>
                    {view.fee && (
                      <div className="line">
                        <small>Maximum network fee</small>
                        <span>{fmt(view.fee)}</span>
                      </div>
                    )}
                    {!insufficient && view.fee && (
                      <div className="line">
                        <small>Minimum remaining balance</small>
                        <b>{fmt(BigInt(view.available) - BigInt(view.amount) - BigInt(view.fee))}</b>
                      </div>
                    )}
                  </section>
                  {insufficient ? (
                    <>
                      <p role="alert">
                        {view.shortfall === "0"
                          ? "The wallet needs XLM for the network fee."
                          : "This wallet needs " +
                            fmt(view.shortfall) +
                            " more" +
                            (view.fee ? "." : " plus the network fee.")}
                      </p>
                      {order.source === "test" && (
                        <button className="btn primary" onClick={() => prepare("test", true)}>
                          Add test XLM
                        </button>
                      )}
                    </>
                  ) : expired ? (
                    <>
                      <p>Review a fresh amount before approving this payment.</p>
                      <button className="btn primary" onClick={() => prepare(order.source)}>
                        Update amount
                      </button>
                    </>
                  ) : (
                    <button className="btn primary" onClick={pay}>
                      {order.source === "external" ? "Sign in wallet" : "Approve & pay " + fmt(view.amount)}
                    </button>
                  )}
                  <button
                    className="plain"
                    onClick={() => {
                      review(undefined);
                      fail("");
                      void load().catch((e) => fail(reason(e)));
                    }}
                  >
                    Change wallet
                  </button>
                </>
              ) : (
                <>
                  <button className="choice" onClick={() => prepare("external")}>
                    <span>
                      <b>Pay with my wallet</b>
                      <small>Connect a Stellar Testnet wallet and sign the payment there.</small>
                    </span>
                    →
                  </button>
                  <button className="choice" onClick={() => prepare("test")}>
                    <span>
                      <b>Use a funded test wallet</b>
                      <small>Review the wallet balance and pay with test XLM.</small>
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
