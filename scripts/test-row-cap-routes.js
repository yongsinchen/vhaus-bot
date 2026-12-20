#!/usr/bin/env node
/**
 * 1,000-row cap — every fixed list returns ALL its rows — ROUTE-LEVEL (real server.js, in-memory database with
 * PostgREST's silent 1,000-rows-per-request cap switched on; production NOT touched).
 *
 * Supabase returns at most 1,000 rows per request, so a `.limit(2000)` was really 1,000 and an unlimited query was cut
 * at 1,000 too; newest-first lists silently lost their OLDEST rows. Each case below seeds more than 1,000 rows where
 * the row that matters is the OLDEST one — exactly the row the old code dropped.
 *
 * Usage: node scripts/test-row-cap-routes.js
 */
process.env.TZ = "UTC";
const { bootServer } = require("./harness/boot-server");
const out = console.log.bind(console);
let pass = 0, fail = 0;
const assert = (n, c, d) => { if (c) { out(`  ✅ ${n}`); pass++; } else { out(`  ❌ ${n}${d ? " — " + d : ""}`); fail++; } };
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const prof = i => ({ id: i, role: "manager", company_id: A, name: i, salesman_name: "M", is_active: true });
const N = 1100;
const ts = i => new Date(Date.UTC(2026, 9, 1) + i * 60_000).toISOString(); // newer with i; i = 0 is the OLDEST
const range = n => Array.from({ length: n }, (_, i) => i);

const seed = {
  companies: [{ id: A, name: "A" }],
  sales_orders: [{ id: "so-x", company_id: A, order_number: "SO-X", status: "confirmed", customer_name: "X", archived_at: null, created_at: ts(0) },
    ...range(N).map(i => ({ id: `sd-${i}`, company_id: A, order_number: `D${i}`, status: "confirmed", customer_name: `Dep ${i}`, initial_deposit: 100, deposit: 100, created_at: ts(i), created_by: null }))],
  sales_order_items: [], delivery_order_items: [], delivery_schedules: [], delivery_teams: [], services: [], service_items: [],
  // A. Delivery Date Approvals: N decided requests, the OLDEST one still pending.
  delivery_date_requests: range(N).map(i => ({ id: `r-${i}`, company_id: A, status: i === 0 ? "pending" : "approved", requested_date: "2027-01-15", original_date: "2027-01-10", requested_via: "web", requested_by: "mgr", so_number: `R${i}`, created_at: ts(i) })),
  // B. Aging: N owing orders.
  orders: range(N).map(i => ({ id: 10000 + i, company_id: A, so_number: `O${i}`, type: "Delivery", status: "Pending", order_amount: 100, balance: 10, created_at: ts(i) })),
  // C/D. Open DOs: dated ones with no team (Action Required → unscheduled) and undated ones (TBC). The OLDEST of each matters.
  delivery_orders: [
    ...range(N).map(i => ({ id: `dd-${i}`, company_id: A, do_number: `DD-${i}`, sales_order_id: "so-x", status: "draft", delivery_date: "2027-01-10", superseded_at: null, created_at: ts(i) })),
    ...range(N).map(i => ({ id: `du-${i}`, company_id: A, do_number: `DU-${i}`, sales_order_id: "so-x", status: "draft", delivery_date: null, superseded_at: null, created_at: ts(i) })),
  ],
  // E. Finance: N payments (+ N deposits above on sd-*).
  payments: range(N).map(i => ({ id: `p-${i}`, company_id: A, order_id: 10000 + i, amount: 1, approval_status: "approved", paid_at: ts(i) })),
  payment_allocations: [], customers: [], users: [],
  // F. Products: N products, many sharing a name (paging must stay stable).
  products: range(N).map(i => ({ id: `prod-${String(i).padStart(5, "0")}`, company_id: A, code: `C${i}`, name: `Sofa ${i % 7}`, is_active: true, created_at: ts(i) })),
};

(async () => {
  const h = await bootServer({ seed, users: { mgr: { profile: prof("mgr") } }, access: { mgr: { [A]: { roleKey: "MANAGER", keys: "ALL" } } } });
  h.quiet(true);
  h.db.maxRows = 1000; // PostgREST: at most 1,000 rows per request, silently
  const get = url => h.call("GET", url, { user: "mgr" });

  let r = await get("/delivery-date-requests");
  const reqs = r.body.requests || [];
  assert(`A. Delivery Date Approvals: all ${N} requests (was the newest 500)`, reqs.length === N, `${r.status} got ${reqs.length}`);
  assert("   …including the OLDEST, still-pending one", reqs.some(x => x.id === "r-0" && x.status === "pending"));

  r = await get("/aging-report");
  const aged = Object.values(r.body.buckets || r.body || {}).flat?.() || [];
  const agingCount = JSON.stringify(r.body).match(/"so_number":"O\d+"/g)?.length || 0;
  assert(`B. Aging report: all ${N} owing orders (was cut at 1,000)`, agingCount === N, `${r.status} got ${agingCount}`);

  r = await get("/operations/action-required/unscheduled_delivery");
  const ar = r.body.entries || [];
  assert(`C. Action Required (dated, no team): all ${N} open DOs (was cut at 1,000)`, ar.filter(e => String(e.do_number || "").startsWith("DD-")).length === N, `${r.status} got ${ar.length}`);
  assert("   …including the OLDEST", ar.some(e => e.do_number === "DD-0"));

  r = await get("/delivery-workbench/tbc");
  const tbcText = JSON.stringify(r.body);
  assert("D. TBC list: includes the OLDEST undated DO (was cut at 1,000)", r.status === 200 && tbcText.includes('"DU-0"'), `${r.status} ${tbcText.slice(0, 160)}`);
  assert(`   …and all ${N} undated DOs`, (tbcText.match(/"DU-\d+"/g) || []).length >= N, `got ${(tbcText.match(/"DU-\d+"/g) || []).length}`);

  r = await get("/payments?limit=all&include_deposits=1");
  const pays = r.body.payments || [];
  assert(`E. Finance: all ${N} payments (was the newest 500)`, pays.filter(p => String(p.id || "").startsWith("p-")).length === N, `${r.status} got ${pays.filter(p => String(p.id || "").startsWith("p-")).length}`);
  assert(`   …and all ${N} deposits (was cut at 1,000)`, pays.filter(p => p.source_type === "SO_DEPOSIT").length === N, `got ${pays.filter(p => p.source_type === "SO_DEPOSIT").length}`);
  r = await get("/payments?limit=1000000&include_deposits=1");
  assert("   the Finance page's limit=1000000 also means every payment", (r.body.payments || []).filter(p => String(p.id || "").startsWith("p-")).length === N);
  r = await get("/payments?limit=100");
  assert("   a normal capped list still honours its limit", (r.body.payments || []).length === 100);

  const seen = new Set(); let dup = 0;
  for (let page = 1; page <= 5; page++) {
    r = await get(`/products?limit=500&page=${page}`);
    for (const p of r.body.products || []) { if (seen.has(p.id)) dup++; seen.add(p.id); }
    if ((r.body.products || []).length < 500) break;
  }
  assert(`F. Products paged 500 at a time: all ${N}, none repeated (names shared)`, seen.size === N && dup === 0, `got ${seen.size}, ${dup} repeated`);

  out(`\n${fail === 0 ? "✅ ALL PASS" : "❌ FAILURES"} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
