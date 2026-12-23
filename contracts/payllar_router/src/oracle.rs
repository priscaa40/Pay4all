use soroban_sdk::{contracttype, symbol_short, Address, Env, Symbol, Vec};

use crate::types::{DataKey, FeedReading, OracleConfig, OracleHealth, PayllarError};

/// SEP-40 compatible price struct returned by external feed contracts.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct PriceData {
    pub price: i128,
    pub timestamp: u64,
}

fn read_feed(env: &Env, feed: &Address) -> Option<PriceData> {
    env.invoke_contract::<Option<PriceData>>(feed, &Symbol::new(env, "lastprice"), Vec::new(env))
}

fn median_of_three(a: i128, b: i128, c: i128) -> i128 {
    let mut arr = [a, b, c];
    if arr[0] > arr[1] {
        arr.swap(0, 1);
    }
    if arr[1] > arr[2] {
        arr.swap(1, 2);
    }
    if arr[0] > arr[1] {
        arr.swap(0, 1);
    }
    arr[1]
}

/// Evaluate all 3 independent price feeds via cross-contract calls.
/// Checks: missing/non-positive price, staleness (> max_age_secs), and outlier deviation (> max_deviation_bps).
/// If unhealthy, trips and persists the on-chain circuit breaker so settlement is blocked.
pub fn evaluate_and_guard(env: &Env, persist_trip: bool) -> Result<OracleHealth, PayllarError> {
    let cfg: OracleConfig = env
        .storage()
        .instance()
        .get(&DataKey::OracleConfig)
        .ok_or(PayllarError::NotInitialized)?;

    if cfg.feeds.len() != 3 {
        return Err(PayllarError::InvalidOracleConfig);
    }

    let now = env.ledger().timestamp();
    let mut readings: Vec<FeedReading> = Vec::new(env);
    let mut prices = [0i128; 3];
    let mut any_stale = false;
    let mut any_invalid = false;

    for i in 0..3u32 {
        let feed_addr = cfg.feeds.get(i).unwrap();
        match read_feed(env, &feed_addr) {
            Some(pd) => {
                let stale = now > pd.timestamp && (now - pd.timestamp) > cfg.max_age_secs;
                if pd.price <= 0 {
                    any_invalid = true;
                }
                if stale {
                    any_stale = true;
                }
                prices[i as usize] = pd.price;
                readings.push_back(FeedReading {
                    feed: feed_addr,
                    price: pd.price,
                    timestamp: pd.timestamp,
                    stale,
                });
            }
            None => {
                any_invalid = true;
                readings.push_back(FeedReading {
                    feed: feed_addr,
                    price: 0,
                    timestamp: 0,
                    stale: true,
                });
            }
        }
    }

    if any_invalid {
        let reason = symbol_short!("BAD_FEED");
        if persist_trip {
            trip_breaker(env, reason.clone(), 0, 10_000);
        }
        return Ok(OracleHealth {
            healthy: false,
            median_price: 0,
            max_deviation_bps: 10_000,
            reason,
            readings,
        });
    }

    let median = median_of_three(prices[0], prices[1], prices[2]);
    let mut max_dev_bps: u32 = 0;

    for p in prices.iter() {
        let diff = if *p >= median { *p - median } else { median - *p };
        let dev_bps = ((diff * 10_000) / median) as u32;
        if dev_bps > max_dev_bps {
            max_dev_bps = dev_bps;
        }
    }

    if any_stale {
        let reason = symbol_short!("STALE");
        if persist_trip {
            trip_breaker(env, reason.clone(), median, max_dev_bps);
        }
        return Ok(OracleHealth {
            healthy: false,
            median_price: median,
            max_deviation_bps: max_dev_bps,
            reason,
            readings,
        });
    }

    if max_dev_bps > cfg.max_deviation_bps {
        let reason = symbol_short!("OUTLIER");
        if persist_trip {
            trip_breaker(env, reason.clone(), median, max_dev_bps);
        }
        return Ok(OracleHealth {
            healthy: false,
            median_price: median,
            max_deviation_bps: max_dev_bps,
            reason,
            readings,
        });
    }

    Ok(OracleHealth {
        healthy: true,
        median_price: median,
        max_deviation_bps: max_dev_bps,
        reason: symbol_short!("OK"),
        readings,
    })
}

fn trip_breaker(env: &Env, reason: Symbol, median: i128, max_dev_bps: u32) {
    env.storage().instance().set(&DataKey::CircuitBroken, &true);
    env.storage()
        .instance()
        .set(&DataKey::BreakerReason, &reason);
    #[allow(deprecated)]
    env.events().publish(
        (symbol_short!("breaker"), symbol_short!("tripped")),
        (reason, median, max_dev_bps),
    );
}
