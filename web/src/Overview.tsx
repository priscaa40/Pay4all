import { useState, type CSSProperties } from "react";
import { IconInvoice, IconRepeat, IconWallet } from "./icons";
import { explorer, fmt, short, xlmDigits, type Entry, type State, type Schedule } from "./payments";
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
        style={{ "--share": share + "%" } as CSSProperties}
      >
        <div>
          <span>Total balance</span>
          <strong style={{ fontSize: "min(2em, " + 125 / Math.max(7, totalText.length) + "cqi)" }}>
            {totalText}
          </strong>
          <span>XLM</span>
        </div>
      </div>
      <div className="balance-legend">
        <button onClick={() => go("wallet")}>
          <span>Business wallet</span>
          <strong>
            {display(business)} <em>XLM</em>
          </strong>
        </button>
        {hasReserve && (
          <button onClick={() => go("reserve")}>
            <span>Reserve</span>
            <strong>
              {display(reserve)} <em>XLM</em>
            </strong>
          </button>
        )}
        <button aria-pressed={exact} onClick={() => setExact(!exact)}>
          {exact ? "Show rounded amounts" : "Show exact amounts"}
        </button>
      </div>
    </section>
  );
}

function direction(x: Entry) {
  if (x.kind === "Payment" || x.kind === "Fund") return "Received";
  if (["Run", "Send", "Transfer"].includes(x.kind)) return "Sent";
  return "";
}
function RecentActivity({ data, labels, go }: Pick<Props, "data" | "labels" | "go">) {
  const [filter, setFilter] = useState("All");
  const [expanded, expand] = useState(false);
  const items = data.history.filter((row) => filter === "All" || direction(row) === filter);
  return (
    <section className="recent">
      <div className="panel-heading">
        <h2>Recent activity</h2>
        <div className="activity-filters" role="group" aria-label="Activity type">
          {["All", "Received", "Sent"].map((f) => (
            <button
              key={f}
              aria-pressed={filter === f}
              onClick={() => {
                setFilter(f);
                expand(false);
              }}
            >
              {f}
            </button>
          ))}
        </div>
      </div>
      <div aria-live="polite">
        {!items.length && (
          <p>
            {filter === "Sent"
              ? "No payments sent yet."
              : filter === "Received"
                ? "No payments received yet."
                : "No activity yet."}
          </p>
        )}
        {(expanded ? items : items.slice(0, 5)).map((row) => {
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
            : row.kind === "Run" || row.kind === "Send"
              ? "From Reserve"
              : row.scheduleLabel || (row.target ? short(row.target) : "");
          const value = issued
            ? invoice.quote
              ? invoice.quote.local + " " + invoice.quote.currency
              : fmt(invoice.amount)
            : row.amount && fmt(row.amount);
          return (
            <a
              className="recent-entry"
              key={row.hash}
              href={explorer(row.hash)}
              target="_blank"
              rel="noreferrer"
              aria-label={[title, detail, value, "View on Stellar"].filter(Boolean).join(", ")}
            >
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
                {value || "View ↗"}
                {issued && <small>{link ? "Link amount" : "Invoice amount"}</small>}
              </span>
            </a>
          );
        })}
      </div>
      {items.length > 5 && (
        <button className="plain" onClick={() => expand(!expanded)}>
          {expanded ? "Show less" : "View all"}
        </button>
      )}
      {filter === "All" && !items.length && (
        <button className="plain" onClick={() => go("wallet")}>
          Open wallet
        </button>
      )}
    </section>
  );
}

export function Overview(props: Props) {
  const { next, data, go, schedule, edit } = props;
  const due = next && new Date(next.due * 1000);
  const gap = next ? BigInt(next.amount) - BigInt(data.reserve) : 0n;
  return (
    <div className="overview">
      <div className="overview-top">
        <Balance {...props} />
        <aside className="overview-side">
          <h2>{next ? "Next payment" : "Scheduled payments"}</h2>
          {next && due ? (
            <>
              <button className="upcoming" onClick={() => go("reserve")}>
                <span className="calendar-day">
                  <b>{due.getDate()}</b>
                  {due.toLocaleDateString("en", { month: "short" })}
                </span>
                <span>
                  <b>{next.label}</b>
                  <small>{next.cadence[0].toUpperCase() + next.cadence.slice(1)} · From Reserve</small>
                </span>
                <b>{fmt(next.amount)}</b>
                <span aria-hidden="true">›</span>
              </button>
              <small>
                {gap > 0n
                  ? "Add " + fmt(gap) + " to Reserve to cover this payment."
                  : due.getTime() <= Date.now()
                    ? "This payment is ready for your approval."
                    : "You’ll need to approve this payment when it’s due."}
              </small>
            </>
          ) : (
            <>
              <p>
                {data.schedules.some((s) => s.paused && !s.closed)
                  ? "All scheduled payments are paused."
                  : "Set up recurring payments and approve each one when it’s due."}
              </p>
              <button className="plain" onClick={schedule}>
                Schedule payment
              </button>
            </>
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
