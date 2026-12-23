#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, token, xdr::ToXdr, Address, Bytes, BytesN, Env, Map,
    MuxedAddress, Symbol, Vec,
};

// One instance per business. The contract is also the passkey wallet. Its
// available balance excludes every named reserve.
#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub key: BytesN<65>,
    pub rp: BytesN<32>,
    pub origin: Bytes,
    pub token: Address,
    pub guardian: Bytes,
    pub nonce: u64,
    pub frozen: bool,
    pub reserve: i128,
    pub funds: Map<u64, Fund>,
    pub limit: i128,
}
#[contracttype]
#[derive(Clone)]
pub struct Rule {
    pub dest: Address,
    pub share: u32,
    pub fund: u64,
}
#[contracttype]
#[derive(Clone)]
pub struct Goal {
    pub id: u64,
    pub target: i128,
    // 0 continues indefinitely, 1 stops once, 2 replenishes after spending.
    pub mode: u32,
}
#[contracttype]
#[derive(Clone)]
pub struct Fund {
    pub amount: i128,
    pub target: i128,
    pub mode: u32,
    pub stopped: bool,
}
#[contracttype]
#[derive(Clone)]
pub struct Bill {
    pub amount: i128,
    pub rules: Vec<Rule>,
    pub reusable: bool,
    pub closed: bool,
    pub denomination: Symbol,
    pub rate_key: BytesN<32>,
}
#[contracttype]
pub struct Settlement {
    pub amount: i128,
    pub until: u64,
    pub signature: BytesN<64>,
}
#[contracttype]
#[derive(Clone)]
pub struct Plan {
    pub fund: u64,
    pub dest: Address,
    pub amount: i128,
    pub due: u64,
    pub cadence: u32,
    pub anchor: u32,
    pub paused: bool,
    pub closed: bool,
}
#[contracttype]
pub enum Key {
    Settings,
    Rules,
    Invoice(u64),
    Paid(u64, u64),
    Schedule(u64),
}
#[contracttype]
#[derive(Clone)]
pub enum Action {
    Split(Vec<Rule>, Vec<Goal>),
    Issue(u64, Bill),
    Void(u64),
    Save(u64, i128),
    Send(u64, Address, i128),
    Withdraw(u64, i128),
    Transfer(Address, i128),
    Schedule(u64, Plan),
    Limit(i128),
    Freeze(bool),
    Backup(Bytes),
}
#[contracttype]
pub struct Proof {
    pub auth: Bytes,
    pub client: Bytes,
    pub sig: BytesN<64>,
}
fn config(e: &Env) -> Config {
    e.storage().instance().get(&Key::Settings).unwrap()
}
fn save(e: &Env, c: &Config) {
    e.storage().instance().set(&Key::Settings, c);
}
fn validate(e: &Env, c: &Config, rules: &Vec<Rule>) {
    assert!(rules.len() > 0 && rules.len() <= 8 && rules.first().unwrap().fund == 0);
    let mut total = 0u32;
    for (i, r) in rules.iter().enumerate() {
        assert!(r.share > 0 && r.share <= 10000);
        if r.fund != 0 {
            assert!(r.dest == e.current_contract_address() && c.funds.contains_key(r.fund))
        }
        for j in 0..i {
            let prev = rules.get(j as u32).unwrap();
            assert!(prev.dest != r.dest || prev.fund != r.fund);
        }
        total += r.share;
    }
    assert!(total == 10000);
}
fn encode(e: &Env, input: BytesN<32>) -> Bytes {
    let chars = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
    let mut out = Bytes::new(e);
    let mut acc = 0u32;
    let mut bits = 0;
    for b in input.to_array() {
        acc = (acc << 8) | b as u32;
        bits += 8;
        while bits >= 6 {
            bits -= 6;
            out.push_back(chars[((acc >> bits) & 63) as usize]);
        }
    }
    out.push_back(chars[((acc << (6 - bits)) & 63) as usize]);
    out
}
// WebAuthn limited verification format. The signed challenge commits to the
// network, wallet, exact typed operation, expiry and single-use owner nonce.
fn verify(e: &Env, c: &Config, action: &Action, until: u64, p: Proof) {
    assert!(until >= e.ledger().timestamp() && until <= e.ledger().timestamp() + 300);
    let msg = (
        e.ledger().network_id(),
        e.current_contract_address(),
        c.nonce,
        until,
        action.clone(),
    )
        .to_xdr(e);
    let mut expected = Bytes::from_slice(e, br#"{"type":"webauthn.get","challenge":""#);
    expected.append(&encode(e, e.crypto().sha256(&msg).to_bytes()));
    expected.append(&Bytes::from_slice(e, br#"","origin":""#));
    expected.append(&c.origin);
    expected.append(&Bytes::from_slice(e, br#"","crossOrigin":false"#));
    assert!(p.client.len() > expected.len() && p.client.slice(..expected.len()) == expected);
    let end = p.client.get(expected.len()).unwrap();
    assert!(end == b'}' || end == b',');
    assert!(p.auth.len() >= 37 && p.auth.slice(..32) == Bytes::from(c.rp.clone()));
    assert!(p.auth.get(32).unwrap() & 5 == 5);
    let mut signed = p.auth;
    signed.append(&e.crypto().sha256(&p.client).to_bytes().into());
    e.crypto()
        .secp256r1_verify(&c.key, &e.crypto().sha256(&signed), &p.sig);
}
fn configure(c: &mut Config, goal: Goal) {
    assert!(
        goal.id > 0 && goal.mode <= 2 && goal.target >= 0 && (goal.mode == 0 || goal.target > 0)
    );
    let old = c.funds.get(goal.id);
    let amount = old.as_ref().map_or(0, |f| f.amount);
    let stopped = goal.mode == 1
        && (amount >= goal.target || old.is_some_and(|f| f.stopped && f.target == goal.target));
    c.funds.set(
        goal.id,
        Fund {
            amount,
            target: goal.target,
            mode: goal.mode,
            stopped,
        },
    );
}
fn credit(c: &mut Config, id: u64, n: i128, automatic: bool) -> i128 {
    let mut f = c.funds.get(id).unwrap();
    let value = if automatic && f.mode != 0 {
        if f.stopped {
            0
        } else {
            n.min((f.target - f.amount).max(0))
        }
    } else {
        n
    };
    f.amount += value;
    if f.mode == 1 && f.amount >= f.target {
        f.stopped = true;
    }
    c.reserve += value;
    c.funds.set(id, f);
    value
}
fn send(e: &Env, c: &mut Config, to: Address, amount: i128, fund: u64) {
    let a = e.current_contract_address();
    let t = token::Client::new(e, &c.token);
    assert!(amount > 0);
    if fund != 0 {
        let mut f = c.funds.get(fund).unwrap();
        assert!(amount <= f.amount && (c.limit == 0 || amount <= c.limit));
        f.amount -= amount;
        c.funds.set(fund, f);
        c.reserve -= amount;
    } else {
        assert!(amount <= t.balance(&a) - c.reserve && to != a);
    }
    if to != a {
        t.transfer(&a, &to, &amount);
    }
}
const DAY: u64 = 86_400;

fn month_days(year: u64, month: u64) -> u64 {
    match month {
        2 if year % 400 == 0 || (year % 4 == 0 && year % 100 != 0) => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        _ => 31,
    }
}

// Keep the original day after a short month (Jan 31, Feb 28, Mar 31).
fn following(due: u64, cadence: u32, anchor: u32, now: u64) -> u64 {
    if cadence < 3 {
        let period = if cadence == 1 { DAY } else { 7 * DAY };
        return due + ((now - due) / period + 1) * period;
    }
    let mut day = now / DAY;
    let mut year = 1970;
    while day >= 337 + month_days(year, 2) {
        day -= 337 + month_days(year, 2);
        year += 1;
    }
    let mut month = 1;
    while day >= month_days(year, month) {
        day -= month_days(year, month);
        month += 1;
    }
    let mut first = now / DAY - day;
    let days = month_days(year, month);
    let at = |start: u64, count: u64| (start + count.min(anchor as u64) - 1) * DAY + due % DAY;
    let candidate = at(first, days);
    if candidate > now && first > due / DAY {
        return candidate;
    }
    first += days;
    if month == 12 {
        month = 1;
        year += 1;
    } else {
        month += 1;
    }
    at(first, month_days(year, month))
}

#[contract]
pub struct Business;
#[contractimpl]
impl Business {
    pub fn __constructor(e: Env, key: BytesN<65>, rp: BytesN<32>, origin: Bytes, token: Address) {
        save(
            &e,
            &Config {
                key,
                rp,
                origin,
                token,
                guardian: Bytes::new(&e),
                frozen: false,
                nonce: 0,
                reserve: 0,
                funds: Map::new(&e),
                limit: 0,
            },
        );
    }
    pub fn balances(e: Env) -> (i128, i128, u64, bool, i128, Vec<(u64, i128, bool)>) {
        let c = config(&e);
        let mut funds = Vec::new(&e);
        for (id, f) in c.funds.iter() {
            funds.push_back((id, f.amount, f.stopped));
        }
        (
            token::Client::new(&e, &c.token).balance(&e.current_contract_address()) - c.reserve,
            c.reserve,
            c.nonce,
            c.frozen,
            c.limit,
            funds,
        )
    }
    pub fn approve(e: Env, action: Action, until: u64, proof: Proof) -> u64 {
        let mut c = config(&e);
        verify(&e, &c, &action, until, proof);
        assert!(!c.frozen || matches!(action, Action::Freeze(false)));
        let db = e.storage().persistent();
        let me = e.current_contract_address();
        match action {
            Action::Split(r, goals) => {
                for g in goals.iter() {
                    configure(&mut c, g);
                }
                validate(&e, &c, &r);
                e.storage().instance().set(&Key::Rules, &r);
            }
            Action::Issue(id, b) => {
                validate(&e, &c, &b.rules);
                assert!(b.amount > 0 && !b.closed && !db.has(&Key::Invoice(id)));
                if b.denomination != Symbol::new(&e, "XLM") {
                    assert!(b.rate_key != BytesN::from_array(&e, &[0u8; 32]));
                }
                db.set(&Key::Invoice(id), &b);
            }
            Action::Void(id) => {
                let k = Key::Invoice(id);
                let mut b: Bill = db.get(&k).unwrap();
                assert!(!b.closed);
                b.closed = true;
                db.set(&k, &b);
            }
            Action::Save(id, n) => {
                assert!(n > 0 && n <= token::Client::new(&e, &c.token).balance(&me) - c.reserve);
                credit(&mut c, id, n, false);
            }
            Action::Send(id, a, n) => {
                assert!(a != me);
                assert!(id != 0);
                send(&e, &mut c, a, n, id);
            }
            Action::Transfer(a, n) => send(&e, &mut c, a, n, 0),
            Action::Withdraw(id, n) => {
                assert!(id != 0);
                let rules: Vec<Rule> = e.storage().instance().get(&Key::Rules).unwrap();
                send(&e, &mut c, rules.first().unwrap().dest, n, id);
            }
            Action::Schedule(id, s) => {
                let key = Key::Schedule(id);
                if let Some(old) = db.get::<_, Plan>(&key) {
                    assert!(!old.closed);
                }
                let rules: Vec<Rule> = e.storage().instance().get(&Key::Rules).unwrap();
                assert!(s.amount > 0 && s.dest != me && s.dest != rules.first().unwrap().dest);
                assert!(s.fund == 0 || c.funds.contains_key(s.fund));
                assert!((1..=3).contains(&s.cadence) && (1..=31).contains(&s.anchor));
                assert!(s.due >= 1577836800 && s.due < 7258118400);
                db.set(&key, &s);
            }
            Action::Limit(n) => {
                assert!(n >= 0);
                c.limit = n;
            }
            Action::Freeze(flag) => c.frozen = flag,
            Action::Backup(key) => {
                assert!(key.len() == 1312);
                c.guardian = key;
            }
        }
        c.nonce += 1;
        save(&e, &c);
        c.nonce
    }
    pub fn recover(e: Env, key: BytesN<65>, sig: BytesN<2420>) -> u64 {
        let mut c = config(&e);
        let msg = (
            e.ledger().network_id(),
            e.current_contract_address(),
            c.nonce,
            key.clone(),
        )
            .to_xdr(&e);
        let guardian: BytesN<1312> = c.guardian.clone().try_into().unwrap();
        e.crypto().ml_dsa_44_verify(
            &guardian,
            &msg,
            &sig,
            &Bytes::from_slice(&e, b"Payllar recovery v1"),
        );
        c.key = key;
        c.nonce += 1;
        c.frozen = false;
        c.guardian = Bytes::new(&e);
        save(&e, &c);
        c.nonce
    }
    // A relayer can wake a due plan. Only a passkey can set its terms.
    // The expected date makes retries for one occurrence idempotent.
    pub fn run_due(e: Env, id: u64, due: u64) -> (u64, bool) {
        let mut c = config(&e);
        let db = e.storage().persistent();
        let key = Key::Schedule(id);
        let mut plan: Plan = db.get(&key).unwrap();
        let now = e.ledger().timestamp();
        assert!(!c.frozen && !plan.closed && !plan.paused && plan.due == due && now >= due);
        let rules: Vec<Rule> = e.storage().instance().get(&Key::Rules).unwrap();
        assert!(
            plan.dest != rules.first().unwrap().dest && plan.dest != e.current_contract_address()
        );
        let paid = if plan.fund == 0 {
            token::Client::new(&e, &c.token).balance(&e.current_contract_address()) - c.reserve
                >= plan.amount
        } else {
            c.funds.get(plan.fund).unwrap().amount >= plan.amount
                && (c.limit == 0 || plan.amount <= c.limit)
        };
        if paid {
            send(&e, &mut c, plan.dest.clone(), plan.amount, plan.fund);
            save(&e, &c);
        }
        plan.due = following(due, plan.cadence, plan.anchor, now);
        db.set(&key, &plan);
        (plan.due, paid)
    }

    pub fn deposit(e: Env, from: Address, amount: i128, fund: u64) -> i128 {
        let mut c = config(&e);
        from.require_auth();
        assert!(!c.frozen && amount > 0 && from != e.current_contract_address());
        token::Client::new(&e, &c.token).transfer(&from, &e.current_contract_address(), &amount);
        if fund != 0 {
            credit(&mut c, fund, amount, false);
            save(&e, &c);
        }
        amount
    }
    pub fn pay(
        e: Env,
        payer: Address,
        target: MuxedAddress,
        reference: u64,
        charge: Settlement,
    ) -> Vec<i128> {
        let mut c = config(&e);
        let me = e.current_contract_address();
        assert!(!c.frozen && target.address() == me && payer != me);
        let id = target.id().unwrap();
        let db = e.storage().persistent();
        let k = Key::Invoice(id);
        let mut b: Bill = db.get(&k).unwrap();
        let receipt = Key::Paid(id, reference);
        assert!(!b.closed && !db.has(&receipt) && charge.amount > 0);
        // XLM bills have a fixed stroop amount. Fiat bills store minor units
        // and bind a single rate attestation key at issue, with no spend authority.
        if b.denomination == Symbol::new(&e, "XLM") {
            assert!(charge.amount == b.amount);
        } else {
            let now = e.ledger().timestamp();
            assert!(charge.until >= now && charge.until <= now + 210);
            let terms = (
                e.ledger().network_id(),
                me,
                id,
                b.denomination.clone(),
                b.amount,
                payer.clone(),
                charge.amount,
                charge.until,
            )
                .to_xdr(&e);
            e.crypto()
                .ed25519_verify(&b.rate_key, &terms, &charge.signature);
        }
        payer.require_auth();
        let t = token::Client::new(&e, &c.token);
        let mut parts = Vec::new(&e);
        let mut remaining = charge.amount;
        for i in (0..b.rules.len()).rev() {
            let r = b.rules.get(i).unwrap();
            let part = if i == 0 {
                remaining
            } else {
                charge.amount * (r.share as i128) / 10000
            };
            assert!(part > 0 && r.dest != payer);
            // The receiving address gets any excess once a goal is full.
            let actual = if r.fund != 0 {
                credit(&mut c, r.fund, part, true)
            } else {
                part
            };
            remaining -= actual;
            parts.push_front(actual);
            if actual > 0 {
                t.transfer(&payer, &r.dest, &actual);
            }
        }
        if !b.reusable {
            b.closed = true;
            db.set(&k, &b);
        }
        db.set(&receipt, &payer);
        save(&e, &c);
        parts
    }
}

#[cfg(test)]
mod calendar_tests {
    use super::*;
    #[test]
    fn daily_and_weekly_pay_once_after_downtime() {
        let due = 1_800_000_000;
        assert_eq!(following(due, 1, 1, due + 2 * DAY), due + 3 * DAY);
        assert_eq!(following(due, 2, 1, due), due + 7 * DAY);
    }
    #[test]
    fn monthly_keeps_calendar_day_and_time() {
        // 2026-01-31, 2026-02-28 and 2026-03-31 at noon UTC.
        let jan = 1769860800;
        let feb = jan + 28 * DAY;
        assert_eq!(following(jan, 3, 31, jan), feb);
        assert_eq!(following(feb, 3, 31, feb), feb + 31 * DAY);
        assert_eq!(following(jan, 3, 31, jan + 35 * DAY), feb + 31 * DAY);
        assert_eq!(month_days(2028, 2), 29);
    }
}
