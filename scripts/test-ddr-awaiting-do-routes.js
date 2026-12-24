#!/usr/bin/env node
/**
 * Delivery Date Approvals — "Awaiting DO" must not count requests whose order HAS a Delivery Order — ROUTE-LEVEL
 * (real server.js, in-memory database; production NOT touched).
 *
 * GET /delivery-date-requests flags has_delivery_order by looking up the DOs of every listed SO. It did that with ONE
 * `.in("sales_order_id", <every SO id>)`: with hundreds of SOs the URL is too long and the request is refused — the
 * error was ignored, so EVERY approved request showed "Awaiting DO" (Vhaus PG: ~500). The fake gateway here refuses
 * any .in() list longer than 300 values, and caps every response at 1,000 rows, like production.
 *
 * Usage: node scripts/test-ddr-awaiting-do-routes.js
 */
process.env.TZ = "UTC";
const { bootServer } = require("./harness/boot-server");
const out = console.log.bind(console);
let pass = 0, fail = 0;
const assert = (n, c, d) => { if (c) { out(`  ✅ ${n}`); pass++; } else { out(`  ❌ ${n}${d ? " — " + d : ""}`); fail++; } };
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const prof = i => ({ id: i, role: "manager", company_id: A, name: i, salesman_name: "M", is_active: true });
const N = 600;          // approved requests, each on its own SO …
const WITHOUT_DO = 5;   // … the first 5 SOs have NO live DO (cancelled / superseded / none)
const range = n => Array.from({ length: n }, (_, i) => i);
const ts = i => new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString();
const soId = i => `50000000-aaaa-4aaa-8aaa-${String(i).padStart(12, "0")}`;

const seed = {
  companies: [{ id: A, name: "A" }],
  sales_orders: range(N).map(i => ({ id: soId(i), company_id: A, order_number: `S${i}`, status: "confirmed", delivery_date: "2027-01-15", created_at: ts(i) })),
  delivery_orders: [
    ...range(N).filter(i => i >= WITHOUT_DO).map(i => ({ id: `do-${i}`, company_id: A, do_number: `DO-${i}`, sales_order_id: soId(i), status: "draft", delivery_date: "2027-01-15", superseded_at: null, created_at: ts(i) })),
    // Not live: must still count as "no DO".
    { id: "do-c", company_id: A, do_number: "DO-C", sales_order_id: soId(0), status: "cancelled", delivery_date: "2027-01-15", superseded_at: null, created_at: ts(0) },
    { id: "do-s", company_id: A, do_number: "DO-S", sales_order_id: soId(1), status: "draft", delivery_date: "2027-01-15", superseded_at: ts(1), created_at: ts(1) },
  ],
  delivery_date_requests: [
    ...range(N).map(i => ({ id: `r-${i}`, company_id: A, sales_order_id: soId(i), status: "approved", requested_date: "2027-01-15", original_date: "2027-01-10", requested_via: "web", requested_by: "mgr", so_number: `S${i}`, created_at: ts(i) })),
    // 350 legacy requests (order_id only) — their order lookup is a long .in() too.
    ...range(350).map(i => ({ id: `l-${i}`, company_id: A, sales_order_id: null, order_id: 20000 + i, status: "approved", requested_date: "2027-01-15", original_date: "2027-01-10", requested_via: "web", requested_by: "mgr", so_number: null, created_at: ts(i) })),
  ],
  orders: range(350).map(i => ({ id: 20000 + i, company_id: A, so_number: `L${i}`, type: "Delivery", status: "Pending", delivery_date: "2027-01-20", created_at: ts(i) })),
  delivery_schedules: [], delivery_teams: [], services: [], service_items: [], users: [], customers: [],
};

(async () => {
  const h = await bootServer({ seed, users: { mgr: { profile: prof("mgr") } }, access: { mgr: { [A]: { roleKey: "MANAGER", keys: "ALL" } } } });
  h.quiet(true);
  h.db.maxRows = 1000;    // PostgREST: at most 1,000 rows per request
  h.db.maxInList = 300;   // gateway: a longer .in() list is refused (URL too long)

  const r = await h.call("GET", "/delivery-date-requests", { user: "mgr" });
  const reqs = r.body.requests || [];
  assert("the list loads (200) with every request", r.status === 200 && reqs.length === N + 350, `${r.status} ${reqs.length} ${JSON.stringify(r.body).slice(0, 120)}`);
  const awaiting = reqs.filter(x => x.status === "approved" && !x.is_service && x.sales_order_id && !x.has_delivery_order);
  assert(`"Awaiting DO" counts only the ${WITHOUT_DO} SOs with no live DO (was all ${N})`, awaiting.length === WITHOUT_DO, `got ${awaiting.length}`);
  assert("   …a cancelled DO and a superseded DO still count as no DO", ["r-0", "r-1"].every(id => awaiting.some(x => x.id === id)));
  assert("   …the NEWEST request (beyond the first chunk) shows its DO", reqs.find(x => x.id === `r-${N - 1}`)?.has_delivery_order === true);
  assert("current delivery date read for every SO request", reqs.filter(x => x.sales_order_id).every(x => x.current_delivery_date === "2027-01-15"));
  assert("legacy requests read their order (date + SO number) past the first chunk", reqs.filter(x => x.id.startsWith("l-")).every(x => x.current_delivery_date === "2027-01-20" && /^L\d+$/.test(x.so_number)));

  // A lookup that genuinely fails must not silently turn into "no DO" for everyone.
  h.db.maxInList = 0; // every .in() refused
  const bad = await h.call("GET", "/delivery-date-requests", { user: "mgr" });
  assert("a failed DO lookup is an error (500), not a page of false \"Awaiting DO\"", bad.status === 500, `${bad.status}`);
  h.db.maxInList = 300;

  out(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch(e => { out(e); process.exit(1); });
