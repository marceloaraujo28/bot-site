// Billing timestamps are PostgreSQL timestamp without time zone in UTC.
// Keep provider periods unchanged; only access checks use the courtesy day.
export function paidAccessEndSql(timestamp: string, provider: string) {
  return `(CASE WHEN ${provider} IN ('ASAAS', 'STRIPE') AND ${timestamp} <> date_trunc('day', ${timestamp})
    THEN date_trunc('day', ${timestamp}) + interval '1 day' ELSE ${timestamp} END)`;
}

export function paidAccessEnd(end: Date) {
  return new Date(Math.ceil(end.getTime() / 86_400_000) * 86_400_000);
}
