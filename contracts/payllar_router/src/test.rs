#![cfg(test)]

extern crate std;

use fips204::ml_dsa_44;
use fips204::traits::{KeyGen, SerDes, Signer};
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token, vec, Address, BytesN, Env, MuxedAddress, String, TryFromVal,
};

use payllar_price_feed::{PriceFeedContract, PriceFeedContractClient};

use crate::{PayllarError, PayllarRouter, PayllarRouterClient, SplitRule, PQ_CONTEXT};

const ONE_USD: i128 = 100_000_000_000_000; // 14 decimals ($1.00)

#[allow(dead_code)]
struct Fixture<'a> {
    env: Env,
    owner: Address,
    main_wallet: Address,
    tax_wallet: Address,
    partner_wallet: Address,
    payer: Address,
    contractor: Address,
    token_id: Address,
    feed1_id: Address,
    feed2_id: Address,
    feed3_id: Address,
    router_id: Address,
    pq_sk: ml_dsa_44::PrivateKey,
    _phantom: core::marker::PhantomData<&'a ()>,
}

fn setup() -> Fixture<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| {
        l.timestamp = 1_766_000_000;
    });

    let owner = Address::generate(&env);
    let main_wallet = Address::generate(&env);
    let tax_wallet = Address::generate(&env);
    let partner_wallet = Address::generate(&env);
    let payer = Address::generate(&env);
    let contractor = Address::generate(&env);

    let token_admin = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(token_admin.clone());
    let token_id = sac.address();
    let sac_admin = token::StellarAssetClient::new(&env, &token_id);
    sac_admin.mint(&payer, &10_000_0000000); // 10,000 tokens

    let feed1_id = env.register(
        PriceFeedContract,
        (owner.clone(), symbol_short!("REFLECT"), 14u32, ONE_USD),
    );
    let feed2_id = env.register(
        PriceFeedContract,
        (owner.clone(), symbol_short!("REDSTON"), 14u32, ONE_USD),
    );
    let feed3_id = env.register(
        PriceFeedContract,
        (owner.clone(), symbol_short!("PYTH"), 14u32, ONE_USD),
    );

    let (pq_pk, pq_sk) = ml_dsa_44::KG::try_keygen().expect("ml-dsa-44 keygen");
    let pk_bytes: [u8; 1312] = pq_pk.into_bytes();
    let pq_pubkey = BytesN::from_array(&env, &pk_bytes);

    let rules = vec![
        &env,
        SplitRule {
            label: symbol_short!("MAIN"),
            recipient: main_wallet.clone(),
            bps: 7000,
        },
        SplitRule {
            label: symbol_short!("TAX"),
            recipient: tax_wallet.clone(),
            bps: 2000,
        },
        SplitRule {
            label: symbol_short!("PARTNER"),
            recipient: partner_wallet.clone(),
            bps: 1000,
        },
    ];

    let feeds = vec![&env, feed1_id.clone(), feed2_id.clone(), feed3_id.clone()];
    let router_id = env.register(
        PayllarRouter,
        (
            owner.clone(),
            token_id.clone(),
            rules,
            feeds,
            500u32, // 5% max deviation
            300u64, // 5 min max staleness
            pq_pubkey,
        ),
    );

    // Fund router contract for recurring payouts
    sac_admin.mint(&router_id, &5_000_0000000);

    Fixture {
        env,
        owner,
        main_wallet,
        tax_wallet,
        partner_wallet,
        payer,
        contractor,
        token_id,
        feed1_id,
        feed2_id,
        feed3_id,
        router_id,
        pq_sk,
        _phantom: core::marker::PhantomData,
    }
}

fn muxed_contract_for_invoice(env: &Env, contract_id: &Address, invoice_id: u64) -> MuxedAddress {
    use soroban_sdk::xdr::{ContractId, Hash, MuxedContract, ScAddress, ScVal};
    let sc_addr = ScAddress::from(contract_id);
    let cid_bytes = match sc_addr {
        ScAddress::Contract(ContractId(Hash(b))) => b,
        _ => panic!("expected contract address"),
    };
    let muxed_sc = ScVal::Address(ScAddress::MuxedContract(MuxedContract {
        contract_id: ContractId(Hash(cid_bytes)),
        id: invoice_id,
    }));
    MuxedAddress::try_from_val(env, &muxed_sc).unwrap()
}

fn sign_pq(sk: &ml_dsa_44::PrivateKey, msg: &[u8]) -> [u8; 2420] {
    sk.try_sign(msg, PQ_CONTEXT).expect("ml-dsa-44 sign")
}

#[test]
fn test_invoice_muxed_auto_split_happy_path() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    let tok = token::Client::new(&f.env, &f.token_id);

    let inv = router.create_invoice(
        &String::from_str(&f.env, "Acme Corp"),
        &1_000_0000000, // 1,000 tokens
        &String::from_str(&f.env, "Q4 Retainer"),
    );
    assert_eq!(inv.id, 1001);
    assert!(!inv.paid);

    let dest = muxed_contract_for_invoice(&f.env, &f.router_id, inv.id);
    let outcome = router.pay_invoice(&f.payer, &dest);

    assert!(outcome.settled);
    assert_eq!(outcome.invoice_id, 1001);
    assert_eq!(outcome.median_price, ONE_USD);
    assert_eq!(outcome.allocations.len(), 3);

    // Exact 70% / 20% / 10% atomic split
    assert_eq!(tok.balance(&f.main_wallet), 700_0000000);
    assert_eq!(tok.balance(&f.tax_wallet), 200_0000000);
    assert_eq!(tok.balance(&f.partner_wallet), 100_0000000);

    let updated = router.get_invoice(&1001);
    assert!(updated.paid);
    assert_eq!(updated.settled_median_price, ONE_USD);

    // Double-pay rejected
    let dup = router.try_pay_invoice(&f.payer, &dest);
    assert_eq!(dup, Err(Ok(PayllarError::InvoiceAlreadyPaid)));
}

#[test]
fn test_invalid_split_rules_rejected() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    let bad_rules = vec![
        &f.env,
        SplitRule {
            label: symbol_short!("MAIN"),
            recipient: f.main_wallet.clone(),
            bps: 5000,
        },
        SplitRule {
            label: symbol_short!("TAX"),
            recipient: f.tax_wallet.clone(),
            bps: 4000,
        },
    ];
    let res = router.try_set_split_rules(&bad_rules);
    assert_eq!(res, Err(Ok(PayllarError::InvalidSplitRules)));
}

#[test]
fn test_multi_oracle_outlier_trips_circuit_breaker_and_blocks_settlement() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    let feed3 = PriceFeedContractClient::new(&f.env, &f.feed3_id);
    let tok = token::Client::new(&f.env, &f.token_id);

    let inv = router.create_invoice(
        &String::from_str(&f.env, "Beta Ltd"),
        &500_0000000,
        &String::from_str(&f.env, "Design Sprint"),
    );

    // Manipulate feed #3 by +25% ($1.25 vs $1.00 median -> 2500 bps > 500 bps limit)
    feed3.set_price(&(ONE_USD * 125 / 100));

    let dest = muxed_contract_for_invoice(&f.env, &f.router_id, inv.id);
    let outcome = router.pay_invoice(&f.payer, &dest);
    assert!(!outcome.settled);
    assert_eq!(outcome.reason, symbol_short!("OUTLIER"));

    // Zero tokens moved
    assert_eq!(tok.balance(&f.main_wallet), 0);

    // Circuit breaker persisted on-chain
    let status = router.get_status();
    assert!(status.circuit_broken);
    assert_eq!(status.breaker_reason, symbol_short!("OUTLIER"));

    // Reset fails while feed is still manipulated
    assert_eq!(
        router.try_reset_circuit_breaker(),
        Err(Ok(PayllarError::OracleFeedsHealthyRequired))
    );

    // Restore feed #3 and reset circuit breaker -> settlement now succeeds
    feed3.set_price(&ONE_USD);
    let health = router.reset_circuit_breaker();
    assert!(health.healthy);
    assert!(!router.get_status().circuit_broken);

    let outcome2 = router.pay_invoice(&f.payer, &dest);
    assert!(outcome2.settled);
    assert_eq!(tok.balance(&f.main_wallet), 350_0000000);
}

#[test]
fn test_stale_oracle_trips_circuit_breaker() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    let inv = router.create_invoice(
        &String::from_str(&f.env, "Stale Test"),
        &100_0000000,
        &String::from_str(&f.env, "Check staleness"),
    );

    // Advance ledger timestamp by 600s (> 300s max_age_secs)
    f.env.ledger().with_mut(|l| {
        l.timestamp += 600;
    });

    let dest = muxed_contract_for_invoice(&f.env, &f.router_id, inv.id);
    let outcome = router.pay_invoice(&f.payer, &dest);
    assert!(!outcome.settled);
    assert_eq!(outcome.reason, symbol_short!("STALE"));
    assert!(router.get_status().circuit_broken);
}

#[test]
fn test_recurring_payout_schedule_and_timing() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    let tok = token::Client::new(&f.env, &f.token_id);

    let sched = router.create_recurring(
        &symbol_short!("PAYROLL"),
        &f.contractor,
        &250_0000000,
        &60u64, // 60s interval
        &true,  // due immediately
    );
    assert_eq!(sched.id, 1);

    let after1 = router.execute_recurring(&1);
    assert_eq!(after1.executions, 1);
    assert_eq!(tok.balance(&f.contractor), 250_0000000);

    // Immediately re-executing before interval fails
    assert_eq!(
        router.try_execute_recurring(&1),
        Err(Ok(PayllarError::RecurringNotDue))
    );

    // Advance time by 60s & refresh feeds -> second execution succeeds
    f.env.ledger().with_mut(|l| {
        l.timestamp += 60;
    });
    let after2 = router.execute_recurring(&1);
    assert_eq!(after2.executions, 2);
    assert_eq!(tok.balance(&f.contractor), 500_0000000);
}

#[test]
fn test_post_quantum_ml_dsa_44_emergency_freeze_and_owner_recovery() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);

    let inv = router.create_invoice(
        &String::from_str(&f.env, "PQ Freeze Test"),
        &200_0000000,
        &String::from_str(&f.env, "Should be blocked while frozen"),
    );

    // Build exact canonical freeze message for nonce 0 and sign with FIPS 204 ML-DSA-44
    let contract_str = f.router_id.to_string();
    let mut msg_bytes = std::vec::Vec::new();
    msg_bytes.extend_from_slice(b"FREEZE:");
    let mut str_buf = std::vec![0u8; contract_str.len() as usize];
    contract_str.copy_into_slice(&mut str_buf);
    msg_bytes.extend_from_slice(&str_buf);
    msg_bytes.extend_from_slice(b":");
    msg_bytes.extend_from_slice(&0u64.to_be_bytes());

    let sig_arr = sign_pq(&f.pq_sk, &msg_bytes);
    let sig = BytesN::from_array(&f.env, &sig_arr);

    router.emergency_freeze_pq(&0u64, &symbol_short!("LOSTKEY"), &sig);
    let st = router.get_status();
    assert!(st.frozen);
    assert_eq!(st.pq_nonce, 1);

    // Payments are blocked while frozen
    let dest = muxed_contract_for_invoice(&f.env, &f.router_id, inv.id);
    assert_eq!(
        router.try_pay_invoice(&f.payer, &dest),
        Err(Ok(PayllarError::ContractFrozen))
    );

    // Replay of nonce 0 is rejected
    assert_eq!(
        router.try_emergency_freeze_pq(&0u64, &symbol_short!("REPLAY"), &sig),
        Err(Ok(PayllarError::InvalidNonce))
    );

    // Backup guardian signs ML-DSA-44 recovery for new_owner at nonce 1
    let new_owner = Address::generate(&f.env);
    let new_owner_str = new_owner.to_string();
    let mut owner_buf = std::vec![0u8; new_owner_str.len() as usize];
    new_owner_str.copy_into_slice(&mut owner_buf);

    let mut rec_msg = std::vec::Vec::new();
    rec_msg.extend_from_slice(b"RECOVER:");
    rec_msg.extend_from_slice(&str_buf);
    rec_msg.extend_from_slice(b":");
    rec_msg.extend_from_slice(&1u64.to_be_bytes());
    rec_msg.extend_from_slice(b":");
    rec_msg.extend_from_slice(&owner_buf);

    let rec_sig = BytesN::from_array(&f.env, &sign_pq(&f.pq_sk, &rec_msg));
    router.recover_owner_pq(&new_owner, &1u64, &rec_sig);

    let st2 = router.get_status();
    assert!(!st2.frozen);
    assert_eq!(st2.owner, new_owner);
    assert_eq!(st2.pq_nonce, 2);

    // Invoice can now be paid cleanly
    let outcome = router.pay_invoice(&f.payer, &dest);
    assert!(outcome.settled);
}

#[test]
fn test_missing_muxed_id_and_wrong_contract_rejected() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    router.create_invoice(
        &String::from_str(&f.env, "Muxed Validation"),
        &100_0000000,
        &String::from_str(&f.env, "Must carry muxed invoice id"),
    );

    // Regular un-muxed contract address fails with MissingMuxedInvoiceId
    let plain_dest = MuxedAddress::from(&f.router_id);
    assert_eq!(
        router.try_pay_invoice(&f.payer, &plain_dest),
        Err(Ok(PayllarError::MissingMuxedInvoiceId))
    );

    // Muxed address pointing to a different contract fails with WrongDestinationContract
    let wrong_dest = muxed_contract_for_invoice(&f.env, &f.feed1_id, 1001);
    assert_eq!(
        router.try_pay_invoice(&f.payer, &wrong_dest),
        Err(Ok(PayllarError::WrongDestinationContract))
    );
}

#[test]
fn test_freeze_blocks_recurring_payout() {
    let f = setup();
    let router = PayllarRouterClient::new(&f.env, &f.router_id);
    router.create_recurring(
        &symbol_short!("SALARY"),
        &f.contractor,
        &100_0000000,
        &60u64,
        &true,
    );

    let contract_str = f.router_id.to_string();
    let mut str_buf = std::vec![0u8; contract_str.len() as usize];
    contract_str.copy_into_slice(&mut str_buf);
    let mut msg_bytes = std::vec::Vec::new();
    msg_bytes.extend_from_slice(b"FREEZE:");
    msg_bytes.extend_from_slice(&str_buf);
    msg_bytes.extend_from_slice(b":");
    msg_bytes.extend_from_slice(&0u64.to_be_bytes());

    let sig = BytesN::from_array(&f.env, &sign_pq(&f.pq_sk, &msg_bytes));
    router.emergency_freeze_pq(&0u64, &symbol_short!("PANIC"), &sig);

    assert_eq!(
        router.try_execute_recurring(&1),
        Err(Ok(PayllarError::ContractFrozen))
    );
}
