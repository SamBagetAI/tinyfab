// The one way the UI writes times and money, so a value reads the same on every page.

/** How long ago, short: "12s ago", "4m ago", "2h ago", "3d ago". A time in the future reads "0s ago". */
export function ago(at: string, now: number = Date.now()): string {
  const s = Math.max(0, Math.floor((now - Date.parse(at)) / 1000));
  if (!Number.isFinite(s)) return "";
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}

/** Dollars: "–" when unknown, "<$0.01" for a sliver, cents under $10, whole dollars above ("$1,240"). */
export function usd(x: number | null | undefined): string {
  if (x == null) return "–";
  if (x > 0 && x < 0.01) return "<$0.01";
  return `$${x < 10 ? x.toFixed(2) : Math.round(x).toLocaleString("en-US")}`;
}
