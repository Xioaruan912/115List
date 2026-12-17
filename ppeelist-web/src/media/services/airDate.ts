// Calendar-day precision matches the server's UTC cutoff.
export function aired(date?: string, today = new Date().toISOString().slice(0, 10)): boolean {
  if (!date || date.length !== 10 || date < "1800-01-01" || date > today) return false;
  const stamp = Date.parse(date);
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date;
}
