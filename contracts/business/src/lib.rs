#![no_std]
use soroban_sdk::{
    contract, contractimpl, contracttype, token, xdr::ToXdr, Address, Bytes, BytesN, Env,
    MuxedAddress, Symbol, Vec,
};

// One instance per business. The contract is also the passkey wallet. Its
// spendable Business balance excludes all XLM earmarked for the Reserve.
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
    pub limit: i128,
}
#[contracttype]
#[derive(Clone)]
pub struct Rule {
    pub dest: Address,
    pub share: u32,
    pub save: bool,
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
    pub dest: Address,
    pub amount: i128,
    pub due: u64,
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
    Split(Vec<Rule>),
    Issue(u64, Bill),
    Void(u64),
    Save(i128),
    Send(Address, i128),
    Withdraw(i128),
    Transfer(Address, i128),
    Schedule(u64, Plan),
    Run(u64, u64, Address, i128),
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
fn validate(e: &Env, rules: &Vec<Rule>) {
    assert!(rules.len() > 0 && rules.len() <= 8 && !rules.first().unwrap().save);
    let mut total = 0u32;
    for (i, r) in rules.iter().enumerate() {
        assert!(r.share > 0 && r.share <= 10000);
        if r.save {
            assert!(r.dest == e.current_contract_address())
        }
        for j in 0..i {
            let prev = rules.get(j as u32).unwrap();
            assert!(prev.dest != r.dest || prev.save != r.save);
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
fn send(e: &Env, c: &mut Config, to: Address, amount: i128, reserve: bool) {
    let a = e.current_contract_address();
    let t = token::Client::new(e, &c.token);
    assert!(amount > 0);
    if reserve {
        assert!(amount <= c.reserve && (c.limit == 0 || amount <= c.limit));
        c.reserve -= amount;
    } else {
        assert!(amount <= t.balance(&a) - c.reserve && to != a);
    }
    if to != a {
        t.transfer(&a, &to, &amount);
    }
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
                limit: 0,
            },
        );
    }
    pub fn balances(e: Env) -> (i128, i128, u64, bool, i128) {
        let c = config(&e);
        (
            token::Client::new(&e, &c.token).balance(&e.current_contract_address()) - c.reserve,
            c.reserve,
            c.nonce,
            c.frozen,
            c.limit,
        )
    }
    pub fn approve(e: Env, action: Action, until: u64, proof: Proof) -> u64 {
        let mut c = config(&e);
        verify(&e, &c, &action, until, proof);
        assert!(!c.frozen || matches!(action, Action::Freeze(false)));
        let db = e.storage().persistent();
        let me = e.current_contract_address();
        match action {
            Action::Split(r) => {
                validate(&e, &r);
                e.storage().instance().set(&Key::Rules, &r);
            }
            Action::Issue(id, b) => {
                validate(&e, &b.rules);
                assert!(b.amount > 0 && !b.closed && !db.has(&Key::Invoice(id)));
                if b.denomination != Symbol::new(&e, "XLM") {
                    assert!(!b.reusable && b.rate_key != BytesN::from_array(&e, &[0u8; 32]));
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
            Action::Save(n) => {
                assert!(n > 0 && n <= token::Client::new(&e, &c.token).balance(&me) - c.reserve);
                c.reserve += n;
            }
            Action::Send(a, n) => {
                assert!(a != me);
                send(&e, &mut c, a, n, true);
            }
            Action::Transfer(a, n) => send(&e, &mut c, a, n, false),
            Action::Withdraw(n) => {
                let rules: Vec<Rule> = e.storage().instance().get(&Key::Rules).unwrap();
                send(&e, &mut c, rules.first().unwrap().dest, n, true);
            }
            Action::Schedule(id, s) => {
                let key = Key::Schedule(id);
                if let Some(old) = db.get::<_, Plan>(&key) {
                    assert!(!old.closed);
                }
                let rules: Vec<Rule> = e.storage().instance().get(&Key::Rules).unwrap();
                assert!(s.amount > 0 && s.dest != me && s.dest != rules.first().unwrap().dest);
                db.set(&key, &s);
            }
            Action::Run(id, next, dest, amount) => {
                let k = Key::Schedule(id);
                let mut s: Plan = db.get(&k).unwrap();
                assert!(
                    !s.closed
                        && !s.paused
                        && s.due <= e.ledger().timestamp()
                        && next > e.ledger().timestamp()
                );
                let rules: Vec<Rule> = e.storage().instance().get(&Key::Rules).unwrap();
                assert!(
                    s.amount == amount && s.dest == dest && dest != rules.first().unwrap().dest
                );
                send(&e, &mut c, s.dest.clone(), s.amount, true);
                s.due = next;
                db.set(&k, &s);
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
            &Bytes::from_slice(&e, b"Pay4All recovery v1"),
        );
        c.key = key;
        c.nonce += 1;
        c.frozen = false;
        c.guardian = Bytes::new(&e);
        save(&e, &c);
        c.nonce
    }
    pub fn deposit(e: Env, from: Address, amount: i128) -> i128 {
        let mut c = config(&e);
        from.require_auth();
        assert!(!c.frozen && amount > 0 && from != e.current_contract_address());
        token::Client::new(&e, &c.token).transfer(&from, &e.current_contract_address(), &amount);
        c.reserve += amount;
        save(&e, &c);
        c.reserve
    }
    pub fn pay(
        e: Env,
        payer: Address,
        target: MuxedAddress,
        reference: u64,
        charge: Settlement,
    ) -> i128 {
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
        let mut remaining = charge.amount;
        for i in (0..b.rules.len()).rev() {
            let r = b.rules.get(i).unwrap();
            let part = if i == 0 {
                remaining
            } else {
                charge.amount * (r.share as i128) / 10000
            };
            remaining -= part;
            assert!(part > 0 && r.dest != payer);
            t.transfer(&payer, &r.dest, &part);
            if r.save {
                c.reserve += part;
            }
        }
        if !b.reusable {
            b.closed = true;
            db.set(&k, &b);
        }
        db.set(&receipt, &payer);
        save(&e, &c);
        charge.amount
    }
}
