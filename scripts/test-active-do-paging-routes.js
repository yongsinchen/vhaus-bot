#!/usr/bin/env node
/**
 * GET /delivery-orders?active=1 returns EVERY open DO, however many — ROUTE-LEVEL (real server.js, in-memory database
 * with PostgREST's 1,000-rows-per-request cap switched on; production NOT touched).
 *
 * 2026-12-19: DO2609-0009 (created Sept, rescheduled to 21 Dec, draft) was missing from 21 Dec's Unassigned list. The
 * schedule board reads active=1, which was capped at the newest 1,000 open DOs by created_at — the oldest fell off.
 *
 * Usage: node scripts/test-active-do-paging-routes.js
 */
process.env.TZ = "UTC";
const { bootServer } = require("./harness/boot-server");
const out = console.log.bind(console);
let pass = 0, fail = 0;
const assert = (n, c, d) => { if (c) { out(`  ✅ ${n}`); pass++; } else { out(`  ❌ ${n}${d ? " — " + d : ""}`); fail++; } };
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const prof = (i, co) => ({ id: i, role: "manager", company_id: co, name: i, salesman_name: "M", is_active: true });

const N = 1205;
const dos = [];
// The oldest open DO: created in September, now dated 21 Dec, draft.
dos.push({ id: "do-old", company_id: A, do_number: "DO2609-0009", status: "draft", delivery_date: "2026-12-21", created_at: "2026-09-02T00:00:00Z", superseded_at: null });
for (let i = 1; i < N; i++) {
  const d = new Date(Date.UTC(2026, 9, 1) + i * 3600_000).toISOString();
  dos.push({ id: `do-${i}`, company_id: A, do_number: `DO-${i}`, status: i % 3 ? "scheduled" : "draft", delivery_date: "2026-12-10", created_at: d, superseded_at: null });
}
dos.push({ id: "do-done", company_id: A, do_number: "DO-DONE", status: "completed", delivery_date: "2026-12-01", created_at: "2026-11-01T00:00:00Z" });
dos.push({ id: "do-b", company_id: B, do_number: "DO-B", status: "draft", delivery_date: "2026-12-21", created_at: "2026-09-01T00:00:00Z" });

(async () => {
  const h = await bootServer({
    seed: { companies: [{ id: A, name: "A" }, { id: B, name: "B" }], delivery_orders: dos, delivery_order_items: [], sales_orders: [], sales_order_items: [], delivery_schedules: [], delivery_teams: [] },
    users: { mgr: { profile: prof("mgr", A) } },
    access: { mgr: { [A]: { roleKey: "MANAGER", keys: "ALL" } } },
  });
  h.quiet(true);
  h.db.maxRows = 1000; // PostgREST: at most 1,000 rows per request, silently
  const r = await h.call("GET", "/delivery-orders?active=1", { user: "mgr" });
  const list = r.body.delivery_orders || [];
  assert("request ok", r.status === 200, JSON.stringify(r.body).slice(0, 200));
  assert(`all ${N} open DOs returned, past the 1,000-row cap`, list.length === N, `got ${list.length}`);
  assert("the oldest open DO (DO2609-0009, dated 21 Dec, draft) is included", list.some(d => d.do_number === "DO2609-0009" && d.status === "draft"));
  assert("no duplicates across pages", new Set(list.map(d => d.id)).size === list.length);
  assert("completed DOs and other companies' DOs are excluded", !list.some(d => d.do_number === "DO-DONE" || d.do_number === "DO-B"));
  const r2 = await h.call("GET", "/delivery-orders?status=completed,cancelled", { user: "mgr" });
  assert("a non-active list still works (newest-500 window unchanged)", r2.status === 200 && (r2.body.delivery_orders || []).length === 1);
  out(`\n${fail === 0 ? "✅ ALL PASS" : "❌ FAILURES"} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
