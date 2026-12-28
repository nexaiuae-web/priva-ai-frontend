const BYTES_PER_KB = 1024;
const BYTES_PER_MB = 1024 * 1024;

function trimTrailingZeros(value: string): string {
  return value.replace(/\.?0+$/, "");
}

/**
 * Format a byte count for storage UI.
 * Values under 1 MB stay in KB so small usage is not rounded to 0.1 MB.
 * Values of 1 MB and above use MB with 2 decimals.
 */
export function formatStorageSize(bytes: number): string {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value <= 0) return "0 KB";

  if (value < BYTES_PER_MB) {
    const kb = value / BYTES_PER_KB;
    const rounded = trimTrailingZeros(kb.toFixed(2));
    return `${rounded} KB`;
  }

  const mb = value / BYTES_PER_MB;
  return `${mb.toFixed(2)} MB`;
}
