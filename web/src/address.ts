export function isLikelyStellarAddress(value: string): boolean {
  return /^G[A-Z2-7]{55}$/.test(String(value || "").trim());
}

export function stellarAddressError(value: string, label: string): string {
  const trimmed = String(value || "").trim();
  if (!trimmed) return `Enter the ${label} Stellar address starting with G.`;
  if (!isLikelyStellarAddress(trimmed)) return `${label} must be a Stellar address starting with G.`;
  return "";
}

export function shareTotal(main: string, tax: string, partner: string): number | null {
  const values = [main, tax, partner].map((value) => Number(value));
  if (values.some((value) => !Number.isFinite(value))) return null;
  return values[0] + values[1] + values[2];
}

export function sharesAreValid(main: string, tax: string, partner: string): boolean {
  const values = [main, tax, partner].map((value) => Number(value));
  if (!values.every((value) => Number.isInteger(value) && value > 0)) return false;
  return values[0] + values[1] + values[2] === 100;
}
