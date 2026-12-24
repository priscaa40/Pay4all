use soroban_sdk::{contracterror, contracttype, Address, Bytes, BytesN, String, Symbol, Vec};

pub const BPS_DENOMINATOR: u32 = 10_000;
pub const MAX_SPLIT_RULES: u32 = 8;
pub const PQ_CONTEXT: &[u8] = b"payllar:pq-guardian:v1";

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum PayllarError {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    InvalidSplitRules = 3,
    InvalidAmount = 4,
    InvoiceNotFound = 5,
    InvoiceAlreadyPaid = 6,
    MissingMuxedInvoiceId = 7,
    WrongDestinationContract = 8,
    ContractFrozen = 9,
    CircuitBreakerActive = 10,
    OracleFeedsHealthyRequired = 11,
    InvalidOracleConfig = 12,
    RecurringNotFound = 13,
    RecurringNotDue = 14,
    RecurringInactive = 15,
    InvalidNonce = 16,
    PasskeyNotRegistered = 17,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SplitRule {
    pub label: Symbol,
    pub recipient: Address,
    pub bps: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SplitAllocation {
    pub label: Symbol,
    pub recipient: Address,
    pub amount: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Invoice {
    pub id: u64,
    pub customer: String,
    pub memo_note: String,
    pub amount: i128,
    pub paid: bool,
    pub payer: Option<Address>,
    pub created_at: u64,
    pub paid_at: u64,
    pub settled_median_price: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RecurringPayout {
    pub id: u64,
    pub label: Symbol,
    pub recipient: Address,
    pub amount: i128,
    pub interval_secs: u64,
    pub next_due_at: u64,
    pub executions: u32,
    pub active: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleConfig {
    pub feeds: Vec<Address>,
    pub max_deviation_bps: u32,
    pub max_age_secs: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct FeedReading {
    pub feed: Address,
    pub price: i128,
    pub timestamp: u64,
    pub stale: bool,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct OracleHealth {
    pub healthy: bool,
    pub median_price: i128,
    pub max_deviation_bps: u32,
    pub reason: Symbol,
    pub readings: Vec<FeedReading>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct SettlementOutcome {
    pub settled: bool,
    pub invoice_id: u64,
    pub reason: Symbol,
    pub median_price: i128,
    pub allocations: Vec<SplitAllocation>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PasskeyRecord {
    pub credential_id: Bytes,
    pub public_key: BytesN<65>,
    pub registered_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RouterStatus {
    pub owner: Address,
    pub token: Address,
    pub frozen: bool,
    pub freeze_reason: Symbol,
    pub circuit_broken: bool,
    pub breaker_reason: Symbol,
    pub pq_nonce: u64,
    pub next_invoice_id: u64,
    pub next_recurring_id: u64,
    pub total_settled_volume: i128,
    pub total_invoices_paid: u64,
    pub has_passkey: bool,
}

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    Owner,
    Token,
    SplitRules,
    OracleConfig,
    Frozen,
    FreezeReason,
    CircuitBroken,
    BreakerReason,
    PqGuardianPubKey,
    PqNonce,
    Passkey,
    NextInvoiceId,
    NextRecurringId,
    Invoice(u64),
    Recurring(u64),
    TotalVolume,
    TotalPaidCount,
}
