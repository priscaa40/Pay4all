import { useState } from "react";
import { Equivalent } from "./Currency";
import { Steps } from "./Controls";
import { fmt, newReserve, raw, unitsOf, type Reserve, type State, type Rule, type Entry } from "./payments";
import { Distribution, colors } from "./Splits";
import "./reserves.css";

const modes = {
  stop: "Stop at the target",
  refill: "Refill after spending",
  continue: "Keep saving past the target",
};
const dateLabel = (date: string) =>
  new Date(date + "T12:00:00").toLocaleDateString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
  });
const splitFor = (data: State, id: string) => data.rules.find((r) => r.reserveId === id)?.bps ?? 0;

export function reserveEntries(data: State, id: string) {
  const items: Entry[] = [];
  for (const row of data.history) {
    if (row.reserveId === id) {
      items.push(row);
      continue;
    }
    if (!row.allocations) continue;
    const invoice = data.invoices.find((inv) => inv.id === row.invoice);
    const idx = invoice?.rules.findIndex((r) => r.reserveId === id) ?? -1;
    if (idx >= 0 && BigInt(row.allocations[idx]) > 0n)
      items.push({ ...row, kind: "Save", amount: row.allocations[idx] });
  }
  return items;
}

export function Reserves({
  data,
  create,
  open,
}: {
  data: State;
  create: () => void;
  open: (id: string) => void;
}) {
  const auto = data.rules.filter((r) => r.save).reduce((a, r) => a + r.bps, 0);
  return (
    <section className="reserve-list glass">
      <div className="reserve-top">
        <div>
          <span className="eyebrow">Total set aside</span>
          <strong>{fmt(data.reserve)}</strong>
          <Equivalent amount={data.reserve} primary />
        </div>
        <div className="reserve-setup">
          {auto > 0 && <small>Up to {auto / 100}% of each new payment</small>}
          <button className="btn primary" onClick={create}>
            Create reserve
          </button>
        </div>
      </div>
      {!data.reserves.length && (
        <div className="reserve-empty">
          <h2>What would you like to save for?</h2>
          <p>
            Choose a name and add money when you want. You can also set aside a share of each customer payment
            automatically.
          </p>
        </div>
      )}
      {data.reserves.map((r, i) => {
        const bps = splitFor(data, r.id);
        const target = BigInt(r.target);
        const progress = target > 0n ? Math.min(100, Number((BigInt(r.balance) * 1000n) / target) / 10) : 0;
        const full = target > 0n && BigInt(r.balance) >= target;
        const next = data.schedules
          .filter((s) => s.reserveId === r.id && !s.paused && !s.closed)
          .sort((a, b) => a.due - b.due)[0];
        const status = !bps
          ? "Manual deposits"
          : r.stopped
            ? "Automatic saving stopped"
            : full && r.mode === "refill"
              ? "Refills after spending"
              : bps / 100 + "% of each payment";
        return (
          <button
            key={r.id}
            className="reserve-row"
            onClick={() => open(r.id)}
            style={{ "--tone": colors[1 + (i % (colors.length - 1))] } as React.CSSProperties}
          >
            <span className="reserve-name">
              <i />
              <span>
                <b>{r.name}</b>
                <small>{status}</small>
                {next && <small>Next payment · {new Date(next.due * 1000).toLocaleDateString()}</small>}
              </span>
            </span>
            <span className="reserve-progress">
              {target > 0n ? (
                <>
                  <span>
                    <small>{full ? "Target reached" : "Goal · " + fmt(target)}</small>
                    <small>{progress}%</small>
                  </span>
                  <progress value={progress} max="100" aria-label={r.name + " progress"} />
                </>
              ) : null}
              {r.date && <small>By {dateLabel(r.date)}</small>}
            </span>
            <span className="reserve-value">
              <b>{fmt(r.balance)}</b>
              <Equivalent amount={r.balance} />
            </span>
            <span aria-hidden="true">›</span>
          </button>
        );
      })}
    </section>
  );
}

export function ReserveEditor({
  data,
  existing,
  cancel,
  save,
  busy,
}: {
  data: State;
  existing?: Reserve;
  cancel: () => void;
  save: (funds: Reserve[], rules: Rule[]) => void;
  busy: string;
}) {
  const [fund, setFund] = useState(() => existing ?? newReserve());
  const [goal, setGoal] = useState(existing && existing.target !== "0" ? raw(existing.target) : "");
  const [pct, setPct] = useState(() => String(splitFor(data, fund.id) / 100 || ""));
  const [review, setReview] = useState(false);
  const [error, fail] = useState("");
  const target = unitsOf(goal);
  const bps = Math.round(Number(pct) * 100);
  const current = {
    ...fund,
    name: fund.name.trim(),
    target: String(target),
    mode: target ? fund.mode : ("continue" as const),
  };
  const funds = existing
    ? data.reserves.map((r) => (r.id === current.id ? current : r))
    : [...data.reserves, current];
  const other = data.rules.slice(1).filter((r) => r.reserveId !== fund.id);
  const rest = 10000 - other.reduce((a, b) => a + b.bps, 0) - bps;
  const updated: Rule = {
    label: current.name,
    recipient: data.contract,
    bps,
    save: true,
    reserveId: current.id,
  };
  const rules = [{ ...data.rules[0], bps: rest }, ...other, ...(bps ? [updated] : [])];
  function proceed() {
    if (
      !current.name ||
      ["available", "available balance", "receiving address"].includes(current.name.toLowerCase()) ||
      data.reserves.some((r) => r.id !== current.id && r.name.toLowerCase() === current.name.toLowerCase())
    )
      return fail("Choose a unique name for this reserve.");
    if (goal && !target) return fail("Enter a positive amount with up to 7 decimal places.");
    if (rest <= 0)
      return fail(
        "Leave a share for your receiving address. You can set aside up to " +
          (rest + bps - 1) / 100 +
          "% here.",
      );
    if (rules.length > 8)
      return fail(
        "Your split already has eight destinations. Leave the percentage blank or update the split.",
      );
    fail("");
    setReview(true);
  }
  return (
    <section className="sheet glass compact focused">
      <div className="panel-heading">
        <h2>{review ? "Review reserve" : existing ? "Edit reserve" : "Create reserve"}</h2>
        <button className="plain" onClick={cancel}>
          Cancel
        </button>
      </div>
      <Steps step={review ? (busy ? 2 : 1) : 0} />
      {review ? (
        <>
          <div className="transfer-hero">
            <strong>{current.name}</strong>
            <small>{bps ? bps / 100 + "% of each new payment" : "Manual deposits"}</small>
          </div>
          <dl className="transfer-review">
            {target > 0n && (
              <>
                <div>
                  <dt>Target</dt>
                  <dd>{fmt(target)}</dd>
                </div>
                <div>
                  <dt>Automatic saving</dt>
                  <dd>{modes[current.mode]}</dd>
                </div>
              </>
            )}
            {current.date && (
              <div>
                <dt>Target date</dt>
                <dd>{dateLabel(current.date)}</dd>
              </div>
            )}
          </dl>
          <Distribution rules={rules} />
          <div className="btn-row">
            <button className="btn" onClick={() => setReview(false)}>
              Edit
            </button>
            <button className="btn primary" onClick={() => save(funds, rules)}>
              Authorize with passkey
            </button>
          </div>
        </>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            proceed();
          }}
        >
          <label>
            Reserve name
            <input
              required
              maxLength={32}
              value={fund.name}
              onChange={(e) => setFund({ ...fund, name: e.target.value })}
            />
          </label>
          <div className="input-pair">
            <label>
              Target (XLM, optional)
              <input
                type="number"
                step="0.0000001"
                min="0.0000001"
                max="99999999.9999999"
                value={goal}
                onChange={(e) => {
                  setGoal(e.target.value);
                  if (!goal && (!existing || existing.target === "0")) setFund({ ...fund, mode: "stop" });
                }}
              />
              {target > 0n && <Equivalent amount={target} />}
            </label>
            <label>
              Target date (optional)
              <input
                type="date"
                value={fund.date}
                onChange={(e) => setFund({ ...fund, date: e.target.value })}
              />
            </label>
          </div>
          <label>
            Share of each payment (%)
            <input
              type="number"
              step="0.01"
              min="0"
              max="99.99"
              value={pct}
              onChange={(e) => setPct(e.target.value)}
            />
          </label>
          <small>
            Leave blank to add money manually.{" "}
            {rest > 0 && rest < 10000 ? rest / 100 + "% goes to your receiving address." : ""}
          </small>
          {target > 0n && (
            <>
              <label>
                When you reach the target
                <select
                  value={fund.mode}
                  onChange={(e) => setFund({ ...fund, mode: e.target.value as Reserve["mode"] })}
                >
                  {Object.entries(modes).map(([key, text]) => (
                    <option key={key} value={key}>
                      {text}
                    </option>
                  ))}
                </select>
              </label>
              <small>
                {fund.mode === "refill"
                  ? "Contributions resume whenever the balance drops below your target."
                  : fund.mode === "stop"
                    ? "Contributions stop at the target, even if you spend some later."
                    : "Contributions continue until you change the split."}
              </small>
            </>
          )}
          {error && <p role="alert">{error}</p>}
          <button className="btn primary">Proceed</button>
        </form>
      )}
    </section>
  );
}

export function ReserveDetail({
  data,
  fund,
  open,
  schedule,
}: {
  data: State;
  fund: Reserve;
  open: (panel: string) => void;
  schedule: () => void;
}) {
  const bps = splitFor(data, fund.id);
  return (
    <section className="glass sheet">
      <div className="panel-heading">
        <h2>{fund.name}</h2>
        <button className="plain" onClick={() => open("")}>
          All reserves
        </button>
      </div>
      <div>
        <strong className="big">{fmt(fund.balance)}</strong>
        <Equivalent amount={fund.balance} primary />
      </div>
      <p>
        {bps ? bps / 100 + "% of each new payment" : "Manual deposits"}
        {fund.date ? " · By " + dateLabel(fund.date) : ""}
      </p>
      {fund.target !== "0" && (
        <p>
          Goal · {fmt(fund.target)}
          {bps ? " · " + (fund.stopped ? "Automatic saving stopped" : modes[fund.mode]) : ""}
        </p>
      )}
      <div className="btn-row">
        <button className="btn primary" onClick={() => open("save")}>
          Add money
        </button>
        <button className="btn" onClick={() => open("withdraw")}>
          Withdraw
        </button>
        <button className="btn" onClick={() => open("send")}>
          Send XLM
        </button>
        <button className="btn" onClick={schedule}>
          Schedule payment
        </button>
        <button className="plain" onClick={() => open("editReserve")}>
          Edit reserve
        </button>
      </div>
    </section>
  );
}
