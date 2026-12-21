#![no_std]

mod guardian;
mod oracle;
mod types;

use soroban_sdk::{
    contract, contractimpl, symbol_short, token, Address, Bytes, BytesN, Env,
    MuxedAddress, String, Symbol, Vec,
};

pub use crate::types::{
    DataKey, FeedReading, Invoice, OracleConfig, OracleHealth, PasskeyRecord, Pay4AllError,
    RecurringPayout, RouterStatus, SettlementOutcome, SplitAllocation, SplitRule, BPS_DENOMINATOR,
    MAX_SPLIT_RULES, PQ_CONTEXT,
};

#[contract]
pub struct Pay4AllRouter;

#[contractimpl]
impl Pay4AllRouter {
    /// Initialize Pay4AllRouter with owner, settlement token (e.g. XLM/USDC SAC),
    /// initial atomic split rules, 3-feed oracle config, and FIPS 204 ML-DSA-44 post-quantum guardian key.
    pub fn __constructor(
        env: Env,
        owner: Address,
        token: Address,
        split_rules: Vec<SplitRule>,
        oracle_feeds: Vec<Address>,
        max_deviation_bps: u32,
        max_age_secs: u64,
        pq_guardian_pubkey: BytesN<1312>,
    ) -> Result<(), Pay4AllError> {
        validate_split_rules(&split_rules)?;
        if oracle_feeds.len() != 3 || max_deviation_bps == 0 || max_age_secs == 0 {
            return Err(Pay4AllError::InvalidOracleConfig);
        }

        let oracle_cfg = OracleConfig {
            feeds: oracle_feeds,
            max_deviation_bps,
            max_age_secs,
        };

        let store = env.storage().instance();
        store.set(&DataKey::Owner, &owner);
        store.set(&DataKey::Token, &token);
        store.set(&DataKey::SplitRules, &split_rules);
        store.set(&DataKey::OracleConfig, &oracle_cfg);
        store.set(&DataKey::PqGuardianPubKey, &pq_guardian_pubkey);
        store.set(&DataKey::PqNonce, &0u64);
        store.set(&DataKey::Frozen, &false);
        store.set(&DataKey::FreezeReason, &symbol_short!("NONE"));
        store.set(&DataKey::CircuitBroken, &false);
        store.set(&DataKey::BreakerReason, &symbol_short!("NONE"));
        store.set(&DataKey::NextInvoiceId, &1001u64);
        store.set(&DataKey::NextRecurringId, &1u64);
        store.set(&DataKey::TotalVolume, &0i128);
        store.set(&DataKey::TotalPaidCount, &0u64);
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Split Rules
    // -------------------------------------------------------------------------

    /// Update atomic split rules (must total exactly 10,000 bps = 100%).
    pub fn set_split_rules(env: Env, rules: Vec<SplitRule>) -> Result<(), Pay4AllError> {
        require_owner(&env)?;
        validate_split_rules(&rules)?;
        env.storage().instance().set(&DataKey::SplitRules, &rules);
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("splits"), symbol_short!("updated")),
            rules.len(),
        );
        Ok(())
    }

    pub fn get_split_rules(env: Env) -> Result<Vec<SplitRule>, Pay4AllError> {
        env.storage()
            .instance()
            .get(&DataKey::SplitRules)
            .ok_or(Pay4AllError::NotInitialized)
    }

    // -------------------------------------------------------------------------
    // Invoices & Protocol 30 MuxedAddress Auto-Split Settlement
    // -------------------------------------------------------------------------

    /// Create an invoice. Its sequential numeric ID is encoded into a Protocol 30
    /// Muxed Contract Address (W...) off-chain so each invoice has a unique deposit address
    /// pointing to this single router contract.
    pub fn create_invoice(
        env: Env,
        customer: String,
        amount: i128,
        memo_note: String,
    ) -> Result<Invoice, Pay4AllError> {
        require_owner(&env)?;
        if amount <= 0 {
            return Err(Pay4AllError::InvalidAmount);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextInvoiceId)
            .unwrap_or(1001);
        env.storage()
            .instance()
            .set(&DataKey::NextInvoiceId, &(id + 1));

        let invoice = Invoice {
            id,
            customer,
            memo_note,
            amount,
            paid: false,
            payer: None,
            created_at: env.ledger().timestamp(),
            paid_at: 0,
            settled_median_price: 0,
        };

        env.storage()
            .persistent()
            .set(&DataKey::Invoice(id), &invoice);
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("invoice"), symbol_short!("created")),
            (id, amount),
        );
        Ok(invoice)
    }

    /// Pay an invoice using a Protocol 30 MuxedAddress (W... muxed contract address
    /// encoding (router_contract_id, invoice_id)).
    ///
    /// 1. Extracts invoice_id from destination.id() and verifies destination.address() == this contract.
    /// 2. Rejects if Emergency Freeze is active.
    /// 3. Evaluates all 3 independent price feeds; if manipulated or stale, persists the on-chain
    ///    circuit breaker and returns SettlementOutcome { settled: false } with zero funds moved.
    /// 4. Atomically splits the payment across all configured split buckets in a single transaction.
    pub fn pay_invoice(
        env: Env,
        payer: Address,
        destination: MuxedAddress,
    ) -> Result<SettlementOutcome, Pay4AllError> {
        payer.require_auth();

        if is_frozen(&env) {
            return Err(Pay4AllError::ContractFrozen);
        }

        if destination.address() != env.current_contract_address() {
            return Err(Pay4AllError::WrongDestinationContract);
        }

        let invoice_id = destination
            .id()
            .ok_or(Pay4AllError::MissingMuxedInvoiceId)?;

        let mut invoice: Invoice = env
            .storage()
            .persistent()
            .get(&DataKey::Invoice(invoice_id))
            .ok_or(Pay4AllError::InvoiceNotFound)?;

        if invoice.paid {
            return Err(Pay4AllError::InvoiceAlreadyPaid);
        }

        // Check existing circuit breaker or evaluate live 3-feed multi-oracle price guard.
        if is_circuit_broken(&env) {
            let reason: Symbol = env
                .storage()
                .instance()
                .get(&DataKey::BreakerReason)
                .unwrap_or(symbol_short!("BREAKER"));
            #[allow(deprecated)]
        env.events().publish(
                (symbol_short!("invoice"), symbol_short!("blocked")),
                (invoice_id, reason.clone()),
            );
            return Ok(SettlementOutcome {
                settled: false,
                invoice_id,
                reason,
                median_price: 0,
                allocations: Vec::new(&env),
            });
        }

        let health = oracle::evaluate_and_guard(&env, true)?;
        if !health.healthy {
            #[allow(deprecated)]
        env.events().publish(
                (symbol_short!("invoice"), symbol_short!("blocked")),
                (invoice_id, health.reason.clone()),
            );
            return Ok(SettlementOutcome {
                settled: false,
                invoice_id,
                reason: health.reason,
                median_price: health.median_price,
                allocations: Vec::new(&env),
            });
        }

        // Execute atomic split across all buckets using the configured Stellar token SAC.
        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Pay4AllError::NotInitialized)?;
        let rules: Vec<SplitRule> = env
            .storage()
            .instance()
            .get(&DataKey::SplitRules)
            .ok_or(Pay4AllError::NotInitialized)?;

        let token_client = token::Client::new(&env, &token_addr);
        let mut allocations: Vec<SplitAllocation> = Vec::new(&env);
        let mut allocated_total: i128 = 0;

        // Calculate amounts; assign any 1-stroop rounding remainder to bucket 0 so sum == invoice.amount.
        let rule_count = rules.len();
        let mut raw_amounts: Vec<i128> = Vec::new(&env);
        for i in 0..rule_count {
            let rule = rules.get(i).unwrap();
            let part = (invoice.amount * (rule.bps as i128)) / (BPS_DENOMINATOR as i128);
            raw_amounts.push_back(part);
            allocated_total += part;
        }
        let remainder = invoice.amount - allocated_total;

        for i in 0..rule_count {
            let rule = rules.get(i).unwrap();
            let mut amt = raw_amounts.get(i).unwrap();
            if i == 0 {
                amt += remainder;
            }
            if amt > 0 {
                token_client.transfer(&payer, &rule.recipient, &amt);
            }
            allocations.push_back(SplitAllocation {
                label: rule.label,
                recipient: rule.recipient,
                amount: amt,
            });
        }

        invoice.paid = true;
        invoice.payer = Some(payer);
        invoice.paid_at = env.ledger().timestamp();
        invoice.settled_median_price = health.median_price;
        env.storage()
            .persistent()
            .set(&DataKey::Invoice(invoice_id), &invoice);

        let prev_vol: i128 = env
            .storage()
            .instance()
            .get(&DataKey::TotalVolume)
            .unwrap_or(0);
        let prev_cnt: u64 = env
            .storage()
            .instance()
            .get(&DataKey::TotalPaidCount)
            .unwrap_or(0);
        env.storage()
            .instance()
            .set(&DataKey::TotalVolume, &(prev_vol + invoice.amount));
        env.storage()
            .instance()
            .set(&DataKey::TotalPaidCount, &(prev_cnt + 1));

        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("invoice"), symbol_short!("settled")),
            (invoice_id, invoice.amount, health.median_price),
        );

        Ok(SettlementOutcome {
            settled: true,
            invoice_id,
            reason: symbol_short!("OK"),
            median_price: health.median_price,
            allocations,
        })
    }

    pub fn get_invoice(env: Env, id: u64) -> Result<Invoice, Pay4AllError> {
        env.storage()
            .persistent()
            .get(&DataKey::Invoice(id))
            .ok_or(Pay4AllError::InvoiceNotFound)
    }

    pub fn list_invoices(env: Env) -> Vec<Invoice> {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextInvoiceId)
            .unwrap_or(1001);
        let mut out = Vec::new(&env);
        for id in 1001..next_id {
            if let Some(inv) = env.storage().persistent().get(&DataKey::Invoice(id)) {
                out.push_back(inv);
            }
        }
        out
    }

    // -------------------------------------------------------------------------
    // Scheduled Recurring Payouts
    // -------------------------------------------------------------------------

    /// Schedule a recurring payout (e.g., contractor pay, family support, subscription).
    /// Set start_immediately = true to make the first payout immediately executable.
    pub fn create_recurring(
        env: Env,
        label: Symbol,
        recipient: Address,
        amount: i128,
        interval_secs: u64,
        start_immediately: bool,
    ) -> Result<RecurringPayout, Pay4AllError> {
        require_owner(&env)?;
        if amount <= 0 || interval_secs == 0 {
            return Err(Pay4AllError::InvalidAmount);
        }

        let id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextRecurringId)
            .unwrap_or(1);
        env.storage()
            .instance()
            .set(&DataKey::NextRecurringId, &(id + 1));

        let now = env.ledger().timestamp();
        let next_due_at = if start_immediately {
            now
        } else {
            now + interval_secs
        };

        let schedule = RecurringPayout {
            id,
            label,
            recipient,
            amount,
            interval_secs,
            next_due_at,
            executions: 0,
            active: true,
        };
        env.storage()
            .persistent()
            .set(&DataKey::Recurring(id), &schedule);
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("recurr"), symbol_short!("created")),
            (id, amount, interval_secs),
        );
        Ok(schedule)
    }

    /// Execute a due recurring payout from the router's funded payout reserve.
    /// Blocked if Emergency Freeze or Oracle Circuit Breaker is active.
    pub fn execute_recurring(env: Env, schedule_id: u64) -> Result<RecurringPayout, Pay4AllError> {
        if is_frozen(&env) {
            return Err(Pay4AllError::ContractFrozen);
        }
        if is_circuit_broken(&env) {
            return Err(Pay4AllError::CircuitBreakerActive);
        }

        let health = oracle::evaluate_and_guard(&env, true)?;
        if !health.healthy {
            return Err(Pay4AllError::CircuitBreakerActive);
        }

        let mut schedule: RecurringPayout = env
            .storage()
            .persistent()
            .get(&DataKey::Recurring(schedule_id))
            .ok_or(Pay4AllError::RecurringNotFound)?;

        if !schedule.active {
            return Err(Pay4AllError::RecurringInactive);
        }

        let now = env.ledger().timestamp();
        if now < schedule.next_due_at {
            return Err(Pay4AllError::RecurringNotDue);
        }

        let token_addr: Address = env
            .storage()
            .instance()
            .get(&DataKey::Token)
            .ok_or(Pay4AllError::NotInitialized)?;
        let token_client = token::Client::new(&env, &token_addr);
        token_client.transfer(
            &env.current_contract_address(),
            &schedule.recipient,
            &schedule.amount,
        );

        schedule.executions += 1;
        schedule.next_due_at = now + schedule.interval_secs;
        env.storage()
            .persistent()
            .set(&DataKey::Recurring(schedule_id), &schedule);

        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("recurr"), symbol_short!("paid")),
            (schedule_id, schedule.amount, schedule.executions),
        );
        Ok(schedule)
    }

    pub fn cancel_recurring(env: Env, schedule_id: u64) -> Result<(), Pay4AllError> {
        require_owner(&env)?;
        let mut schedule: RecurringPayout = env
            .storage()
            .persistent()
            .get(&DataKey::Recurring(schedule_id))
            .ok_or(Pay4AllError::RecurringNotFound)?;
        schedule.active = false;
        env.storage()
            .persistent()
            .set(&DataKey::Recurring(schedule_id), &schedule);
        Ok(())
    }

    pub fn list_recurring(env: Env) -> Vec<RecurringPayout> {
        let next_id: u64 = env
            .storage()
            .instance()
            .get(&DataKey::NextRecurringId)
            .unwrap_or(1);
        let mut out = Vec::new(&env);
        for id in 1..next_id {
            if let Some(s) = env.storage().persistent().get(&DataKey::Recurring(id)) {
                out.push_back(s);
            }
        }
        out
    }

    // -------------------------------------------------------------------------
    // Multi-Oracle Price Guard & Circuit Breaker
    // -------------------------------------------------------------------------

    /// Read-only or state-updating evaluation of all 3 independent price feeds.
    pub fn evaluate_oracles(env: Env) -> Result<OracleHealth, Pay4AllError> {
        oracle::evaluate_and_guard(&env, false)
    }

    /// Reset the circuit breaker (owner only), requiring all 3 oracle feeds to be healthy again.
    pub fn reset_circuit_breaker(env: Env) -> Result<OracleHealth, Pay4AllError> {
        require_owner(&env)?;
        let health = oracle::evaluate_and_guard(&env, false)?;
        if !health.healthy {
            return Err(Pay4AllError::OracleFeedsHealthyRequired);
        }
        env.storage()
            .instance()
            .set(&DataKey::CircuitBroken, &false);
        env.storage()
            .instance()
            .set(&DataKey::BreakerReason, &symbol_short!("NONE"));
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("breaker"), symbol_short!("reset")),
            health.median_price,
        );
        Ok(health)
    }

    pub fn get_oracle_config(env: Env) -> Result<OracleConfig, Pay4AllError> {
        env.storage()
            .instance()
            .get(&DataKey::OracleConfig)
            .ok_or(Pay4AllError::NotInitialized)
    }

    // -------------------------------------------------------------------------
    // Protocol 30 Post-Quantum ML-DSA-44 Emergency Freeze & Recovery Lock
    // -------------------------------------------------------------------------

    /// Freeze all outgoing settlements and recurring payouts using a backup guardian's
    /// NIST FIPS 204 ML-DSA-44 post-quantum signature verified natively on-chain.
    pub fn emergency_freeze_pq(
        env: Env,
        nonce: u64,
        reason: Symbol,
        signature: BytesN<2420>,
    ) -> Result<(), Pay4AllError> {
        let msg = guardian::build_freeze_message(&env, nonce);
        guardian::verify_pq_guardian(&env, nonce, &msg, &signature)?;

        env.storage().instance().set(&DataKey::Frozen, &true);
        env.storage()
            .instance()
            .set(&DataKey::FreezeReason, &reason);
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("guardian"), symbol_short!("frozen")),
            (nonce, reason),
        );
        Ok(())
    }

    /// Rotate account owner and lift the emergency freeze using a backup guardian's
    /// NIST FIPS 204 ML-DSA-44 post-quantum signature verified natively on-chain.
    pub fn recover_owner_pq(
        env: Env,
        new_owner: Address,
        nonce: u64,
        signature: BytesN<2420>,
    ) -> Result<(), Pay4AllError> {
        let msg = guardian::build_recover_message(&env, nonce, &new_owner);
        guardian::verify_pq_guardian(&env, nonce, &msg, &signature)?;

        env.storage().instance().set(&DataKey::Owner, &new_owner);
        env.storage().instance().set(&DataKey::Frozen, &false);
        env.storage()
            .instance()
            .set(&DataKey::FreezeReason, &symbol_short!("NONE"));
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("guardian"), symbol_short!("recover")),
            (nonce, new_owner),
        );
        Ok(())
    }

    // -------------------------------------------------------------------------
    // Passkey (WebAuthn secp256r1 / P-256) Registration & Verification
    // -------------------------------------------------------------------------

    /// Register a WebAuthn Passkey (uncompressed 65-byte SEC-1 secp256r1 public key) on-chain.
    pub fn register_passkey(
        env: Env,
        credential_id: Bytes,
        public_key: BytesN<65>,
    ) -> Result<PasskeyRecord, Pay4AllError> {
        require_owner(&env)?;
        let record = PasskeyRecord {
            credential_id,
            public_key,
            registered_at: env.ledger().timestamp(),
        };
        env.storage().instance().set(&DataKey::Passkey, &record);
        #[allow(deprecated)]
        env.events().publish(
            (symbol_short!("passkey"), symbol_short!("bound")),
            record.registered_at,
        );
        Ok(record)
    }

    /// Verify a secp256r1 Passkey signature on-chain using native Soroban crypto.
    pub fn verify_passkey_assertion(
        env: Env,
        message: Bytes,
        signature: BytesN<64>,
    ) -> Result<bool, Pay4AllError> {
        let record: PasskeyRecord = env
            .storage()
            .instance()
            .get(&DataKey::Passkey)
            .ok_or(Pay4AllError::PasskeyNotRegistered)?;
        guardian::verify_passkey(&env, &record.public_key, &message, &signature);
        Ok(true)
    }

    pub fn get_passkey(env: Env) -> Option<PasskeyRecord> {
        env.storage().instance().get(&DataKey::Passkey)
    }

    // -------------------------------------------------------------------------
    // Status Getter
    // -------------------------------------------------------------------------

    pub fn get_status(env: Env) -> Result<RouterStatus, Pay4AllError> {
        let store = env.storage().instance();
        let owner: Address = store
            .get(&DataKey::Owner)
            .ok_or(Pay4AllError::NotInitialized)?;
        let token: Address = store
            .get(&DataKey::Token)
            .ok_or(Pay4AllError::NotInitialized)?;
        Ok(RouterStatus {
            owner,
            token,
            frozen: store.get(&DataKey::Frozen).unwrap_or(false),
            freeze_reason: store
                .get(&DataKey::FreezeReason)
                .unwrap_or(symbol_short!("NONE")),
            circuit_broken: store.get(&DataKey::CircuitBroken).unwrap_or(false),
            breaker_reason: store
                .get(&DataKey::BreakerReason)
                .unwrap_or(symbol_short!("NONE")),
            pq_nonce: store.get(&DataKey::PqNonce).unwrap_or(0),
            next_invoice_id: store.get(&DataKey::NextInvoiceId).unwrap_or(1001),
            next_recurring_id: store.get(&DataKey::NextRecurringId).unwrap_or(1),
            total_settled_volume: store.get(&DataKey::TotalVolume).unwrap_or(0),
            total_invoices_paid: store.get(&DataKey::TotalPaidCount).unwrap_or(0),
            has_passkey: store.has(&DataKey::Passkey),
        })
    }
}

fn require_owner(env: &Env) -> Result<Address, Pay4AllError> {
    let owner: Address = env
        .storage()
        .instance()
        .get(&DataKey::Owner)
        .ok_or(Pay4AllError::NotInitialized)?;
    owner.require_auth();
    Ok(owner)
}

fn is_frozen(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::Frozen)
        .unwrap_or(false)
}

fn is_circuit_broken(env: &Env) -> bool {
    env.storage()
        .instance()
        .get(&DataKey::CircuitBroken)
        .unwrap_or(false)
}

fn validate_split_rules(rules: &Vec<SplitRule>) -> Result<(), Pay4AllError> {
    if rules.is_empty() || rules.len() > MAX_SPLIT_RULES {
        return Err(Pay4AllError::InvalidSplitRules);
    }
    let mut total_bps: u32 = 0;
    for i in 0..rules.len() {
        let r = rules.get(i).unwrap();
        if r.bps == 0 {
            return Err(Pay4AllError::InvalidSplitRules);
        }
        total_bps = total_bps
            .checked_add(r.bps)
            .ok_or(Pay4AllError::InvalidSplitRules)?;
    }
    if total_bps != BPS_DENOMINATOR {
        return Err(Pay4AllError::InvalidSplitRules);
    }
    Ok(())
}

#[cfg(test)]
mod test;
