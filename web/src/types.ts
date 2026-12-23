export type Currency = "USD" | "GBP" | "EUR" | "NGN";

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
  checkoutToken?: string;
  paidAt?: string;
  sandbox?: boolean;
  status?: "open" | "paid" | "voided" | "refunded";
  currency?: Currency;
  localAmount?: string;
  dueAt?: string;
  splitRules?: SplitRule[];
  allocations?: { main: string; tax: string; partner: string };
}

export interface RecurringPayout {
  id: string;
  label: string;
  recipient: string;
  amount: string;
  interval_secs: string;
  cadence?: "daily" | "weekly" | "monthly";
  next_due_at: string;
  executions: number;
  active: boolean;
  paused?: boolean;
  sandbox?: boolean;
}

export interface PaymentLink {
  id: string;
  title: string;
  amount: string;
  currency: Currency;
  localAmount: string;
  checkoutToken: string;
  payments: number;
  active: boolean;
  createdAt: string;
}

export interface SavedCustomer {
  name: string;
  totalPaid: string;
  payments: number;
  lastPaidAt?: string;
}

export interface PayoutContact {
  name: string;
  wallet: string;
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
  practiceWallets?: Record<string, string>;
  linkedWallet?: string;
  businessName?: string;
  setupComplete?: boolean;
  activity?: ActivityItem[];
  paymentLinks?: PaymentLink[];
  customers?: SavedCustomer[];
  payoutContacts?: PayoutContact[];
  recoveryKey?: string;
  spendingLimit?: string;
  quotes?: { xlmUsd: number; currencyHint: string };
  lastBalanceDelta?: Record<string, string>;
}

export type ViewId = "home" | "invoices" | "customers" | "wallets" | "payouts" | "safety" | "settings";

export interface WorkspaceWallets {
  main: string;
  tax: string;
  partner: string;
}

export interface WorkspaceSession {
  id: string;
  name: string;
  businessName: string;
  passkeyEnabled: boolean;
  credentialIdHex?: string;
  setupComplete: boolean;
  wallets: WorkspaceWallets;
  shares: { main: number; tax: number; partner: number };
  createdAt: string;
  recoveryKey?: string;
}

export interface ActivityItem {
  id: string;
  title: string;
  detail: string;
  at: string;
  url?: string;
  hash?: string;
  tone?: "ok" | "warn" | "info";
}

export interface CheckoutView {
  businessName: string;
  invoice: Invoice;
  paid: boolean;
  amount: string;
  currency?: Currency;
  localAmount?: string;
  xlmUsd?: number;
  kind?: "invoice" | "link";
  receipt: {
    invoiceId: string;
    customer: string;
    amount: string;
    paidAt?: string;
    currency?: Currency;
    localAmount?: string;
    businessName?: string;
  } | null;
  frozen: boolean;
  protectionPaused: boolean;
  voided?: boolean;
  refunded?: boolean;
  expired?: boolean;
  message?: string;
  customerBalance?: string;
  practiceMode?: boolean;
}
