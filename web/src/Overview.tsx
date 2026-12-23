import { CurrencyPicker, Equivalent } from "./Currency";
import { useState, type CSSProperties } from "react";
import { IconInvoice, IconRepeat, IconWallet } from "./icons";
import {
  sourceFor,
  explorer,
  fmt,
  short,
  xlmDigits,
  type Entry,
  type State,
  type Schedule,
} from "./payments";
import { Distribution } from "./Splits";

type Props = {
  data: State;
  next?: Schedule;
  hasReserve: boolean;
  go: (view: string) => void;
  schedule: () => void;
  edit: () => void;
  refresh: () => void;
  labels: Record<string, string>;
};

function Balance({ data, hasReserve, go, refresh }: Pick<Props, "data" | "hasReserve" | "go" | "refresh">) {
  const [exact, setExact] = useState(false);
  const business = BigInt(data.business);
  const reserve = BigInt(data.reserve);
  const total = business + reserve;
  const share = total ? (Number(business) / Number(total)) * 100 : 0;
  const display = (n: bigint) => xlmDigits(n, exact);
  const totalText = display(total);
  return (
    <section className={"balance-summary glass" + (exact ? " precise" : "")} aria-label="Balances">
      <button className="balance-refresh" onClick={refresh} title="Refresh balances" aria-label="Refresh">
        <svg
          width="17"
          height="17"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M20 11a8 8 0 1 0-2 6M20 4v7h-7" />
        </svg>
      </button>
      <div
        className={"balance-ring" + (total ? "" : " empty")}
        style={
          {
            "--share": share + "%",
            "--reserve-end": (total ? (Number(business + reserve) / Number(total)) * 100 : 0) + "%",
          } as CSSProperties
        }
      >
        <div>
          <span>{data.external !== undefined ? "Payllar balance" : "Total balance"}</span>
          <strong style={{ fontSize: "min(2em, " + 125 / Math.max(7, totalText.length) + "cqi)" }}>
            {totalText}
          </strong>
          <span>XLM</span>
          <Equivalent amount={total} primary />
        </div>
      </div>
      <div className="balance-legend">
        <button onClick={() => go("transfers")}>
          <span>Available</span>
          <strong>
            {display(business)} <em>XLM</em>
          </strong>
          <Equivalent amount={business} />
        </button>
        {hasReserve && (
          <button onClick={() => go("reserves")}>
            <span>Reserves</span>
            <strong>
              {display(reserve)} <em>XLM</em>
            </strong>
            <Equivalent amount={reserve} />
          </button>
        )}
        <div className="amount-controls">
          <CurrencyPicker />
          <button aria-pressed={exact} onClick={() => setExact(!exact)}>
            {exact ? "Show rounded amounts" : "Show exact amounts"}
          </button>
        </div>
      </div>
    </section>
  );
}

function direction(x: Entry) {
  if (["Payment", "Fund", "TopUp", "Deposit"].includes(x.kind)) return "Received";
  if (["Run", "Send", "Transfer"].includes(x.kind)) return "Sent";
  return "";
}
export function RecentActivity({
  data,
  labels,
  go,
  full = false,
}: Pick<Props, "data" | "labels" | "go"> & { full?: boolean }) {
  const [filter, setFilter] = useState("All");
  const [query, search] = useState("");
  const term = query.trim().toLowerCase();
  const items = data.history.filter((row) => {
    if (!term) return filter === "All" || direction(row) === filter;
    const invoice = data.invoices.find((i) => i.id === row.invoice);
    const reserve = data.reserves.find((r) => r.id === row.reserveId);
    return (
      (filter === "All" || direction(row) === filter) &&
      [
        row.hash,
        row.target,
        row.scheduleLabel,
        invoice?.customer,
        invoice?.id,
        labels[row.kind],
        reserve?.name,
      ].some((v) => v?.toLowerCase().includes(term))
    );
  });
  return (
    <section className="recent">
      <div className="panel-heading">
        {full ? (
          <input
            type="search"
            className="history-search"
            aria-label="Search activity"
            placeholder="Search by name, address or hash"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
        ) : (
          <h2>Recent activity</h2>
        )}
        <div className="activity-filters" role="group" aria-label="Activity type">
          {["All", "Received", "Sent"].map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
              }}
            >
              {f}
            </button>
          ))}
        </div>
      </div>
      {items.length > 0 && (
        <div className="recent-heading" aria-hidden="true">
          <span>Activity</span>
          <span>Date</span>
          <span>Amount</span>
          <span>Transaction hash</span>
        </div>
      )}
      <div aria-live="polite">
        {!items.length && (
          <p>
            {query
              ? "No matching transactions."
              : filter === "Sent"
                ? "No payments sent yet."
                : filter === "Received"
                  ? "No payments received yet."
                  : "No activity yet."}
          </p>
        )}
        {(full ? items : items.slice(0, 5)).map((row) => {
          const invoice = data.invoices.find((i) => i.id === row.invoice);
          const incoming = direction(row) === "Received";
          const outgoing = direction(row) === "Sent";
          const link = invoice?.reusable;
          const issued = row.kind === "Issue" && invoice;
          const title =
            row.kind === "Payment"
              ? link
                ? "Payment link paid"
                : "Invoice paid"
              : link && issued
                ? "Payment link created"
                : link && row.kind === "Void"
                  ? "Payment link closed"
                  : row.kind === "Run" && row.scheduleLabel
                    ? "Payment to " + row.scheduleLabel
                    : labels[row.kind] || row.kind;
          const detail = invoice
            ? invoice.customer +
              (invoice.quote && !issued ? " · " + invoice.quote.local + " " + invoice.quote.currency : "")
            : row.kind === "Run"
              ? "From " + sourceFor(data, row.reserveId).name
              : row.kind === "Skipped"
                ? row.scheduleLabel + " · Check the balance or transfer limit"
                : row.kind === "Send"
                  ? "From " + sourceFor(data, row.reserveId).name
                  : row.scheduleLabel ||
                    (row.reserveId
                      ? sourceFor(data, row.reserveId).name
                      : row.target
                        ? short(row.target)
                        : "");
          const value = issued
            ? invoice.quote
              ? invoice.quote.local + " " + invoice.quote.currency
              : fmt(invoice.amount)
            : row.amount && fmt(row.amount);
          return (
            <div className="recent-entry" key={row.hash}>
              <span className={"entry-icon" + (incoming ? " credit" : "")} aria-hidden="true">
                {incoming ? (
                  "↙"
                ) : outgoing ? (
                  "↗"
                ) : invoice ? (
                  <IconInvoice size={17} />
                ) : row.kind === "Split" || row.scheduleLabel ? (
                  <IconRepeat size={17} />
                ) : (
                  <IconWallet size={17} />
                )}
              </span>
              <span>
                <b>{title}</b>
                {detail && <small>{detail}</small>}
              </span>
              <time dateTime={row.at}>
                {new Date(row.at).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}
              </time>
              <span className={"entry-amount" + (incoming ? " credit" : "")}>
                {incoming ? "+" : outgoing ? "−" : ""}
                {value || "—"}
                {row.amount && !invoice?.quote && row.kind !== "Skipped" && (
                  <Equivalent amount={row.amount} />
                )}
                {issued && <small>{link ? "Link amount" : "Invoice amount"}</small>}
              </span>
              <a
                className="tx-link"
                href={explorer(row.hash)}
                target="_blank"
                rel="noreferrer"
                title={row.hash}
                aria-label={"View transaction " + short(row.hash) + " on Stellar"}
              >
                {short(row.hash)} ↗
              </a>
            </div>
          );
        })}
      </div>
      {!full && items.length > 5 && (
        <button className="plain" onClick={() => go("activity")}>
          View all activity →
        </button>
      )}
    </section>
  );
}

export function Overview(props: Props) {
  const { next, data, go, schedule, edit } = props;
  const due = next && new Date(next.due * 1000);
  const source = sourceFor(data, next?.reserveId);
  const gap = next ? BigInt(next.amount) - BigInt(source.balance) : 0n;
  return (
    <div className="overview">
      <div className="overview-top">
        <Balance {...props} />
        <aside className="overview-side">
          <h2>{next ? "Next payment" : "Scheduled payments"}</h2>
          {next && due ? (
            <>
              <button className="upcoming" onClick={() => go("transfers")}>
                <span className="calendar-day">
                  <b>{due.getDate()}</b>
                  {due.toLocaleDateString("en", { month: "short" })}
                </span>
                <span>
                  <b>{next.label}</b>
                  <small>{next.cadence[0].toUpperCase() + next.cadence.slice(1)} · Automatic</small>
                </span>
                <span>
                  <b>{fmt(next.amount)}</b>
                  <Equivalent amount={next.amount} />
                </span>
                <span aria-hidden="true">›</span>
              </button>
              <small>
                {gap > 0n
                  ? "Add " + fmt(gap) + " to " + source.name + " to cover this payment."
                  : due.getTime() <= Date.now()
                    ? "This payment is due. Check activity for confirmation."
                    : "Automatic payment from " + source.name + "."}
              </small>
            </>
          ) : (
            <>
              <p>
                {data.schedules.some((s) => s.paused && !s.closed)
                  ? "All scheduled payments are paused."
                  : "Approve once and Payllar will send each payment when it’s due."}
              </p>
              <button className="plain" onClick={schedule}>
                Schedule payment
              </button>
            </>
          )}
          {!data.reserves.length && (
            <button className="plain" onClick={() => go("reserves")}>
              Start a reserve →
            </button>
          )}
          <details className="overview-split">
            <summary>
              Payment split <span>{data.rules.map((x) => x.bps / 100 + "%").join(" / ")}</span>
              <b aria-hidden="true">⌄</b>
            </summary>
            <Distribution rules={data.rules} />
            <button className="plain" onClick={edit}>
              Edit split
            </button>
          </details>
        </aside>
      </div>
      <RecentActivity {...props} />
    </div>
  );
}
