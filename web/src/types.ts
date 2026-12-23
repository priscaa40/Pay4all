export type ViewId =
  "home" | "payments" | "customers" | "transfers" | "reserves" | "activity" | "safety" | "settings";
export type WorkspaceSession = {
  businessName: string;
  credentialIdHex: string;
};
