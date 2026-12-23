const number = new Intl.NumberFormat();
const fractions = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB", "EiB"];

export function bytes(value: string | null) {
  return value === null ? "Unavailable" : number.format(BigInt(value)) + " B";
}

export function compactBytes(count: bigint) {
  let unit = 0;
  let divisor = 1n;
  while (unit < units.length - 1 && count >= divisor * 1024n) {
    unit += 1;
    divisor *= 1024n;
  }
  let hundredths = (count * 100n + divisor / 2n) / divisor;
  if (hundredths === 102400n && unit < units.length - 1) {
    hundredths = 100n;
    unit += 1;
  }
  return `${fractions.format(Number(hundredths) / 100)} ${units[unit]}`;
}
