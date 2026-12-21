#![no_std]

use soroban_sdk::{contract, contractimpl, contracttype, Address, Env, Symbol};

/// SEP-40 compatible price record (14-decimal fixed point, e.g., $1.00 = 100_000_000_000_000).
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    Admin,
    SourceName,
    Decimals,
    LatestPrice,
}

#[contract]
pub struct PriceFeedContract;

#[contractimpl]
impl PriceFeedContract {
    /// Initialize the price feed with an admin, human-readable source name, decimals, and initial price.
    pub fn __constructor(
        env: Env,
        admin: Address,
        source_name: Symbol,
        decimals: u32,
        initial_price: i128,
    ) {
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::SourceName, &source_name);
        env.storage().instance().set(&DataKey::Decimals, &decimals);
        let data = PriceData {
            price: initial_price,
            timestamp: env.ledger().timestamp(),
        };
        env.storage().instance().set(&DataKey::LatestPrice, &data);
    }

    /// Update the feed price with the current ledger timestamp (admin only).
    pub fn set_price(env: Env, price: i128) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        let data = PriceData {
            price,
            timestamp: env.ledger().timestamp(),
        };
        env.storage().instance().set(&DataKey::LatestPrice, &data);
    }

    /// Update the feed price with an explicit timestamp (admin only, useful for testing staleness).
    pub fn set_price_with_timestamp(env: Env, price: i128, timestamp: u64) {
        let admin: Address = env.storage().instance().get(&DataKey::Admin).unwrap();
        admin.require_auth();
        let data = PriceData { price, timestamp };
        env.storage().instance().set(&DataKey::LatestPrice, &data);
    }

    /// SEP-40 style latest price getter.
    pub fn lastprice(env: Env) -> Option<PriceData> {
        env.storage().instance().get(&DataKey::LatestPrice)
    }

    pub fn decimals(env: Env) -> u32 {
        env.storage().instance().get(&DataKey::Decimals).unwrap_or(14)
    }

    pub fn source_name(env: Env) -> Symbol {
        env.storage().instance().get(&DataKey::SourceName).unwrap()
    }
}
