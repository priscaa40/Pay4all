import assert from "node:assert/strict";
import test from "node:test";
import { Keypair, Networks } from "@stellar/stellar-sdk";
import { readTestnetWallet } from "../src/wallet.js";

function provider() {
  const address = Keypair.random().publicKey();
  return {
    isConnected: async () => ({ isConnected: true }),
    getNetwork: async () => ({ network: "TESTNET", networkPassphrase: String(Networks.TESTNET) }),
    requestAccess: async () => ({ address }),
    getAddress: async () => ({ address }),
  };
}

test("a network called TESTNET cannot substitute a different passphrase", async () => {
  const wallet = provider();
  wallet.getNetwork = async () => ({ network: "TESTNET", networkPassphrase: Networks.PUBLIC });
  wallet.requestAccess = async () => assert.fail("wrong network must not trigger an approval");
  await assert.rejects(readTestnetWallet(wallet), /Switch your wallet/);
});

test("a change of network or address during approval fails closed", async () => {
  const wallet = provider();
  let switched = false;
  wallet.getNetwork = async () => {
    const networkPassphrase = switched ? Networks.PUBLIC : Networks.TESTNET;
    switched = true;
    return { network: "TESTNET", networkPassphrase };
  };
  await assert.rejects(readTestnetWallet(wallet), /Switch your wallet/);
  const other = provider();
  other.getAddress = wallet.getAddress;
  await assert.rejects(readTestnetWallet(other), /account changed/);
});

test("the wallet must still report its network after access is granted", async () => {
  const wallet = provider();
  const requestAccess = wallet.requestAccess;
  wallet.requestAccess = async () => {
    wallet.getNetwork = async () => ({ network: "TESTNET", networkPassphrase: "" });
    return requestAccess();
  };
  await assert.rejects(readTestnetWallet(wallet), /Unlock your wallet/);
});

test("a saved wallet can be checked silently and is never silently replaced", async () => {
  const wallet = provider();
  const account = await readTestnetWallet(wallet);
  assert.equal(account.networkPassphrase, Networks.TESTNET);
  wallet.requestAccess = async () => assert.fail("must never open a prompt during refresh");
  assert.deepEqual(await readTestnetWallet(wallet, account.address), account);
  await assert.rejects(readTestnetWallet(wallet, Keypair.random().publicKey()), /account changed/);
  wallet.isConnected = async () => ({ isConnected: false });
  await assert.rejects(readTestnetWallet(wallet), /extension installed/);
});
