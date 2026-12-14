export function getWidgetErrorHint(message?: string | null): string | null {
  if (!message) return null;
  if (/currency|mixed currencies|single currency/i.test(message)) {
    return 'Tip: Pick a single currency from a filter above, or ask a Super Admin to configure a default currency or group by currency.';
  }
  if (/dimension or equals filter|GRAIN_REQUIRED|parent table instead|Pre-aggregated/i.test(message)) {
    return 'Tip: This metric prevents mixing incompatible units. Choose the required filter above or ask a Super Admin to adjust widget grouping.';
  }
  if (/hidden|not found|not permitted/i.test(message)) {
    return 'Tip: This widget references a restricted or hidden field. Contact your Super Admin to review schema permissions.';
  }
  return null;
}
