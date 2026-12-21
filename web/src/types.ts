export interface SplitRule {
  label: string;
  recipient: string;
  bps: number;
}

export interface Invoice {
  id: string;
  customer: string;
  memo_note: string;
  amount: string;
  paid: boolean;
  muxedAddress: string;
  settled_median_price: string;
  sandbox?: boolean;
}

export interface RecurringPayout {
  id: string;
  label: string;
  recipient: string;
  amount: string;
  interval_secs: string;
  next_due_at: string;
  executions: number;
  active: boolean;
  sandbox?: boolean;
}

export interface FeedReading {
  feed: string;
  price: string;
  timestamp: string;
  stale: boolean;
}

export interface ReceiptTx {
  hash: string;
  url: string;
  feeSponsored: boolean;
  detail: string;
}

export interface AppState {
  writeEnabled: boolean;
  mode: "live" | "sandbox";
  network: string;
  routerId: string;
  tokenId: string;
  accounts: Record<string, string>;
  balances: Record<string, string>;
  status: {
    owner: string;
    frozen: boolean;
    freeze_reason: string;
    circuit_broken: boolean;
    breaker_reason: string;
    pq_nonce: string;
    total_settled_volume: string;
    total_invoices_paid: string;
    has_passkey: boolean;
  };
  splitRules: SplitRule[];
  oracleHealth: {
    healthy: boolean;
    median_price: string;
    max_deviation_bps: number;
    reason: string;
    readings: FeedReading[];
  };
  invoices: Invoice[];
  recurring: RecurringPayout[];
  passkey: { registeredAt: string; credentialIdHex: string } | null;
  verifiedTransactions: Record<string, ReceiptTx>;
  liveOnline: boolean;
  liveError?: string;
}

export type ViewId = "home" | "invoices" | "protection" | "payouts" | "security" | "activity";

export interface WorkspaceSession {
  id: string;
  name: string;
  businessName: string;
  passkeyEnabled: boolean;
  credentialIdHex?: string;
  sample: boolean;
  createdAt: string;
}

export interface ActivityItem {
  id: string;
  title: string;
  detail: string;
  at: string;
  url?: string;
  tone?: "ok" | "warn" | "info";
}
