// ── Read EVERY row of a list, page by page ───────────────────────────────────
// Supabase (PostgREST) returns at most 1,000 rows per request — silently. A
// `.limit(2000)` / `.limit(5000)` is therefore really 1,000, and a query with
// no limit is cut at 1,000 too, so once a company had more than 1,000 open
// Delivery Orders / owing orders / requests, the oldest ones quietly vanished
// from the board, Action Required, the TBC list, the Aging report, …
//
// fetchAll reads the list in pages of `pageSize` until a short page. `build`
// must return a FRESH query each call (filters + order, no limit / range);
// `id` is appended as a tiebreaker so rows never repeat or go missing across
// page boundaries. Returns { data, error } like a supabase-js query.

async function fetchAll(build, { pageSize = 1000, tiebreaker = "id" } = {}) {
  const rows = [];
  for (let from = 0; ; from += pageSize) {
    let q = build();
    if (tiebreaker) q = q.order(tiebreaker, { ascending: true });
    const { data, error } = await q.range(from, from + pageSize - 1);
    if (error) return { data: null, error };
    rows.push(...(data || []));
    if (!data || data.length < pageSize) break;
  }
  return { data: rows, error: null };
}

module.exports = { fetchAll };
