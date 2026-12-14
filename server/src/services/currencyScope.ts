const currencyCodes = Intl.supportedValuesOf('currency');
const acceptedCodes = new Set(currencyCodes);

export class CurrencyScopeError extends Error {}

const CURRENCY_SYMBOLS: Record<string, string> = {
  '₹': 'INR',
  RS: 'INR',
  'RS.': 'INR',
  '$': 'USD',
  US$: 'USD',
  '€': 'EUR',
  '£': 'GBP',
  '¥': 'JPY'
};

export function currencyCode(value: unknown): string | undefined {
  return typeof value === 'string' && acceptedCodes.has(value) ? value : undefined;
}

export function resolveIsoCurrency(value?: string | null): string | undefined {
  const sym = (value || '').trim();
  if (!sym) return undefined;
  const upper = sym.toUpperCase();
  return currencyCode(upper) || CURRENCY_SYMBOLS[sym] || CURRENCY_SYMBOLS[upper];
}

export function isCurrencyField(name: string) {
  return /^(currency|currencycode|currencyiso|isocurrency|isocurrencycode|currencyiso4217)$/i.test(name.replace(/_/g, ''));
}

interface FieldRef {
  table: string;
  field: string;
}

export function resolveMoneyScope({
  metric, aggregate, format, rowCurrency, declaredCode, sourceCode, filters, groups
}: {
  metric: FieldRef;
  aggregate?: string;
  format?: string | null;
  rowCurrency?: FieldRef & { type: string };
  declaredCode?: string;
  sourceCode?: string;
  filters: Array<FieldRef & { operator: string; value?: unknown }>;
  groups: FieldRef[];
}): { code?: string; group?: FieldRef; filter?: FieldRef & { code: string } } | undefined {
  if (!aggregate || !['SUM', 'AVG', 'MIN', 'MAX'].includes(aggregate)) return;
  const knownMoneyField = /amount|price|cost|revenue|salary|tax|discount|balance|budget|profit|spend|income/i.test(metric.field);
  if (format !== 'currency' && !declaredCode && !(rowCurrency && knownMoneyField)) return;

  const fixed = currencyCode(declaredCode);
  if (declaredCode && !fixed) throw new CurrencyScopeError('Choose a valid three-letter currency code, such as USD or INR.');
  if (rowCurrency) {
    if (!/char|text|enum|string/i.test(rowCurrency.type)) {
      throw new CurrencyScopeError('The currency field must contain text currency codes. Review the source schema.');
    }
    const sameField = (field: FieldRef) => field.table === rowCurrency.table && field.field === rowCurrency.field;
    const scoped = filters.find(filter => sameField(filter) && filter.operator === 'equals' && currencyCode(filter.value));
    if (fixed && scoped && fixed !== scoped.value) {
      throw new CurrencyScopeError('The selected currency conflicts with the saved currency filter.');
    }
    if (fixed) return { code: fixed, filter: { ...rowCurrency, code: fixed } };
    const scopedCode = currencyCode(scoped?.value);
    if (scopedCode) return { code: scopedCode, filter: { ...rowCurrency, code: scopedCode } };
    if (groups.some(sameField)) return { group: rowCurrency };
    throw new CurrencyScopeError(`Choose one currency or group the totals by ${rowCurrency.field}.`);
  }

  const code = fixed || currencyCode(sourceCode);
  if (code) return { code };
  throw new CurrencyScopeError('Set the currency for this measure or confirm a single currency on the data source.');
}

export function exactCurrencyCondition(field: FieldRef & { code: string }) {
  return { sql: `BINARY \`${field.table}\`.\`${field.field}\` = ?`, code: field.code };
}

export function invalidCurrencyCheck(group: FieldRef, metric: FieldRef) {
  const code = `\`${group.table}\`.\`${group.field}\``;
  const amount = `\`${metric.table}\`.\`${metric.field}\``;
  return {
    sql: `${amount} IS NOT NULL AND (${code} IS NULL OR BINARY ${code} NOT IN (${currencyCodes.map(() => '?').join(', ')}))`,
    params: currencyCodes
  };
}

export function requireValidGroupedCurrencies(rows: unknown[]) {
  if (rows.length) throw new CurrencyScopeError('Some amounts have a missing or invalid currency code. Correct the source rows or filter to a known currency.');
}
