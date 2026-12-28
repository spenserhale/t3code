const formatters = new Map<string, Intl.NumberFormat>();

/** Prices per million tokens run to hundredths of a cent, which two decimals would hide. */
export function formatOpenRouterUsd(value: number, locale: string): string {
  const digits = value >= 1 ? 2 : 4;
  const key = `${locale}:${digits}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.NumberFormat(locale, {
      style: "currency",
      currency: "USD",
      minimumFractionDigits: 2,
      maximumFractionDigits: digits,
    });
    formatters.set(key, formatter);
  }
  return formatter.format(value);
}
