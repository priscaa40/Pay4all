use soroban_sdk::{Address, Bytes, BytesN, Env, Symbol};

use crate::types::{DataKey, Pay4AllError, PQ_CONTEXT};

/// Build canonical replay-protected message for Protocol 30 ML-DSA-44 Emergency Freeze:
/// b"FREEZE:" || contract_id_strkey || ":" || nonce_be_bytes (8 bytes)
pub fn build_freeze_message(env: &Env, nonce: u64) -> Bytes {
    let mut msg = Bytes::from_slice(env, b"FREEZE:");
    let contract_str = env.current_contract_address().to_string();
    msg.append(&contract_str.to_bytes());
    msg.append(&Bytes::from_slice(env, b":"));
    msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
    msg
}

/// Build canonical replay-protected message for Protocol 30 ML-DSA-44 Owner Recovery:
/// b"RECOVER:" || contract_id_strkey || ":" || nonce_be_bytes (8 bytes) || ":" || new_owner_strkey
pub fn build_recover_message(env: &Env, nonce: u64, new_owner: &Address) -> Bytes {
    let mut msg = Bytes::from_slice(env, b"RECOVER:");
    let contract_str = env.current_contract_address().to_string();
    msg.append(&contract_str.to_bytes());
    msg.append(&Bytes::from_slice(env, b":"));
    msg.append(&Bytes::from_slice(env, &nonce.to_be_bytes()));
    msg.append(&Bytes::from_slice(env, b":"));
    msg.append(&new_owner.to_string().to_bytes());
    msg
}

/// Verify a NIST FIPS 204 ML-DSA-44 post-quantum guardian signature using Soroban Protocol 30 native host function.
pub fn verify_pq_guardian(
    env: &Env,
    nonce: u64,
    message: &Bytes,
    signature: &BytesN<2420>,
) -> Result<(), Pay4AllError> {
    let expected_nonce: u64 = env
        .storage()
        .instance()
        .get(&DataKey::PqNonce)
        .unwrap_or(0);
    if nonce != expected_nonce {
        return Err(Pay4AllError::InvalidNonce);
    }

    let pq_pubkey: BytesN<1312> = env
        .storage()
        .instance()
        .get(&DataKey::PqGuardianPubKey)
        .ok_or(Pay4AllError::NotInitialized)?;

    let context = Bytes::from_slice(env, PQ_CONTEXT);

    // Native Protocol 30 ("Bell") host function: panics if signature is invalid.
    env.crypto()
        .ml_dsa_44_verify(&pq_pubkey, message, signature, &context);

    env.storage()
        .instance()
        .set(&DataKey::PqNonce, &(expected_nonce + 1));
    Ok(())
}

/// Verify a WebAuthn / Passkey secp256r1 (P-256) signature against the registered on-chain passkey.
pub fn verify_passkey(
    env: &Env,
    pubkey: &BytesN<65>,
    message: &Bytes,
    signature: &BytesN<64>,
) {
    let digest = env.crypto().sha256(message);
    env.crypto().secp256r1_verify(pubkey, &digest, signature);
}

#[allow(dead_code)]
pub fn default_reason() -> Symbol {
    soroban_sdk::symbol_short!("NONE")
}
