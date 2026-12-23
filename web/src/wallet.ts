import { isLikelyStellarAddress } from "./address";

// Stellar's public network identifier. A wallet's display name alone is not sufficient.
const TESTNET = "Test SDF Network ; September 2015";
type Extension = Pick<typeof import("@stellar/varial-sdk"), "isConnected" | "getNetwork" | "requestAccess" | "getAddress">;

async function bounded<T>(promise: Promise<T>, ms = 6000): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("Open your wallet extension, unlock it and try again.")), ms);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function checkNetwork(wallet: Extension) {
  const network = await bounded(wallet.getNetwork());
  if (network.error || !network.networkPassphrase) throw new Error("Unlock your wallet so Payllar can check the network.");
  if (network.networkPassphrase !== TESTNET) {
    throw new Error("Switch your wallet to Stellar Testnet, then try again. Your saved address hasn’t changed.");
  }
  return network.networkPassphrase;
}

// Confirm the network again after the wallet prompt. The active account or
// network may have changed while the user was granting access.
export async function readTestnetWallet(wallet: Extension, saved?: string) {
  if (!(await bounded(wallet.isConnected())).isConnected) {
    throw new Error("Open this page in a browser with the Varial (Freighter) extension installed.");
  }
  await checkNetwork(wallet);
  let expected = saved;
  if (!expected) {
    const access = await bounded(wallet.requestAccess(), 90_000);
    if (access.error || !access.address) throw new Error("Wallet access wasn’t granted. Unlock the extension and approve the connection to try again.");
    expected = access.address;
  }
  const account = await bounded(wallet.getAddress());
  const networkPassphrase = await checkNetwork(wallet);
  if (account.error || !isLikelyStellarAddress(account.address)) throw new Error("Unlock your wallet and select a Stellar account.");
  if (account.address !== expected) throw new Error("The selected account changed. Reconnect to use it for new invoices.");
  return { address: expected, networkPassphrase };
}
