const decimalPattern = /^(-?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i;

function decimalParts(value: unknown) {
  if (typeof value !== 'number' && typeof value !== 'string' && typeof value !== 'bigint') return null;
  const text = String(value);
  // MySQL DECIMAL has at most 65 digits. Finite DOUBLE values may use exponent notation.
  if (text.length > 67) return null;
  const match = decimalPattern.exec(text);
  if (!match) return null;
  const [, sign, integer, fraction = '', exponent = '0'] = match;
  const shift = Number(exponent);
  if (Math.abs(shift) > 324) return null;
  return { coefficient: BigInt(`${sign}${integer}${fraction}`), scale: fraction.length - shift };
}

export function exactDeltaPercent(current: unknown, previous: unknown): number | string | null {
  const curr = decimalParts(current);
  const prev = decimalParts(previous);
  if (!curr || !prev || prev.coefficient === 0n) return null;

  const scale = Math.max(curr.scale, prev.scale);
  const currentUnits = curr.coefficient * 10n ** BigInt(scale - curr.scale);
  const previousUnits = prev.coefficient * 10n ** BigInt(scale - prev.scale);
  const difference = currentUnits - previousUnits;
  const denominator = previousUnits < 0n ? -previousUnits : previousUnits;

  // Multiply by 100 for percent and by 10 for tenths. Round only the final ratio.
  const numerator = (difference < 0n ? -difference : difference) * 1000n;
  let tenths = numerator / denominator;
  if ((numerator % denominator) * 2n >= denominator) tenths += 1n;
  const remainder = tenths % 10n;
  const sign = difference < 0n && tenths > 0n ? '-' : '';
  const formatted = `${sign}${tenths / 10n}${remainder ? `.${remainder}` : ''}`;
  const number = Number(formatted);
  return Math.abs(number) <= Number.MAX_SAFE_INTEGER && String(number) === formatted ? number : formatted;
}
