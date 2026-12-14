/**
 * Pakistan-time (Asia/Karachi, UTC+5, no DST) day boundaries.
 *
 * The server and the database run on Europe/Berlin, so CURRENT_DATE / new Date().toDateString()
 * roll over at 04:00 PKT. Use these helpers wherever "today" / "this quarter" means the
 * Pakistani business day. Stored data is NOT converted — these only change where the day starts.
 */

/** Today's date in Pakistan, as a SQL `date` expression. Compare with `date` columns or PKT-wall-clock naive columns. */
export const PK_TODAY_SQL = "((now() AT TIME ZONE 'Asia/Karachi')::date)";

/** 00:00 today Pakistan time as a SQL `timestamptz`. Compare with timestamptz columns. */
export const PK_MIDNIGHT_TZ_SQL = "((((now() AT TIME ZONE 'Asia/Karachi')::date)::timestamp) AT TIME ZONE 'Asia/Karachi')";

const PKT_OFFSET_MS = 5 * 60 * 60 * 1000;

/** Today's (or `d`'s) date in Pakistan as YYYY-MM-DD. */
export function pkTodayYmd(d: Date = new Date()): string {
  return new Date(d.getTime() + PKT_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * The instant of 00:00 Pakistan time on `ymd` (default: today in Pakistan). Pass it as a query
 * parameter for timestamptz columns, or for naive columns filled by the DB's now() (server-local).
 */
export function pkMidnight(ymd: string = pkTodayYmd()): Date {
  return new Date(new Date(`${ymd}T00:00:00Z`).getTime() - PKT_OFFSET_MS);
}

/** YYYY-MM-DD of a `date` column value as node-postgres returns it (local-midnight Date) or a string. */
export function dateColumnYmd(v: unknown): string | null {
  if (v == null || v === "") return null;
  if (v instanceof Date) {
    if (isNaN(v.getTime())) return null;
    const mm = String(v.getMonth() + 1).padStart(2, "0");
    const dd = String(v.getDate()).padStart(2, "0");
    return `${v.getFullYear()}-${mm}-${dd}`;
  }
  const s = String(v);
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}
