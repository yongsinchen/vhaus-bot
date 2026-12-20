#!/usr/bin/env node
/**
 * Edit Order after its Delivery Order was cancelled — ROUTE-LEVEL (real server.js, in-memory database; production NOT
 * touched).
 *
 * 2026-12-20: "Not saved: This order must be edited via the standard order screen while a Delivery Order exists" kept
 * showing after the DO was cancelled. PUT /sales-orders/:id refuses an item list with no line ids while a DO exists (it
 * would orphan the DO's line references) — but it counted CANCELLED / superseded DOs too, which reference nothing that
 * matters any more. Now only an active or completed DO blocks.
 *
 * Usage: node scripts/test-edit-order-cancelled-do-routes.js
 */
process.env.TZ = "UTC";
const { bootServer } = require("./harness/boot-server");
const out = console.log.bind(console);
let pass = 0, fail = 0;
const assert = (n, c, d) => { if (c) { out(`  ✅ ${n}`); pass++; } else { out(`  ❌ ${n}${d ? " — " + d : ""}`); fail++; } };
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const prof = (i, role) => ({ id: i, role, company_id: A, name: i, salesman_name: "M", is_active: true });
const MSG = /standard order screen while a Delivery Order exists/;

(async () => {
  const h = await bootServer({
    seed: { companies: [{ id: A, name: "A" }], sales_orders: [], sales_order_items: [], orders: [], delivery_orders: [], delivery_order_items: [], sales_order_amendments: [], branches: [], delivery_schedules: [], delivery_date_requests: [], customers: [] },
    users: { mgr: { profile: prof("mgr", "manager") } },
    access: { mgr: { [A]: { roleKey: "MANAGER", keys: "ALL" } } },
  });
  h.quiet(true);
  const SO = id => h.db.table("sales_orders").find(s => s.id === id);
  let n = 0;
  const mk = async () => {
    const r = await h.call("POST", "/sales-orders", { user: "mgr", body: { customer_name: `Cust ${++n}`, customer_contact: "012-345 6789", customer_address: "1 Jalan Test", salesman_names: "M", status: "draft",
      items: [{ product_code: "P1", product_name: "Sofa", quantity: 1, unit_price: 1000 }], deposit: 0 } });
    if (r.status !== 201) throw new Error("create " + JSON.stringify(r.body));
    return r.body.order;
  };
  const addDo = (so, status, extra = {}) => {
    const d = { id: `do-${so.id}`, company_id: A, do_number: `DO-${n}`, sales_order_id: so.id, status, delivery_date: null, superseded_at: null, created_at: "2026-12-01T00:00:00Z", ...extra };
    h.db.table("delivery_orders").push(d);
    for (const i of h.db.table("sales_order_items").filter(x => x.order_id === so.id)) h.db.table("delivery_order_items").push({ id: `doi-${d.id}-${i.id}`, delivery_order_id: d.id, sales_order_item_id: i.id, product_name: i.product_name, quantity: i.quantity, status: status === "cancelled" ? "cancelled" : "pending" });
  };
  // The same edit for every case: the items re-entered as new lines (no ids).
  const editAllNew = so => { const cur = SO(so.id); return h.call("PUT", `/sales-orders/${so.id}`, { user: "mgr", body: {
    customer_name: cur.customer_name, customer_contact: cur.customer_contact, customer_address: cur.customer_address, salesman_names: "M", status: cur.status,
    items: [{ product_code: "P2", product_name: "Sofa (re-entered)", quantity: 1, unit_price: 1000 }], deposit: cur.deposit, discount: cur.discount, gst_amount: cur.gst_amount } }); };

  let so = await mk(); addDo(so, "cancelled");
  let r = await editAllNew(so);
  assert("DO CANCELLED → the edit saves (no 'standard order screen' error)", r.status === 200 && !MSG.test(JSON.stringify(r.body)), `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
  // An item change on an order that has (had) a DO goes through the normal
  // order-change approval (unchanged behaviour) — not the hard error.
  assert("…the item change goes to the normal order-change approval (pending amendment)", r.body?.order?.status === "amended" && h.db.table("sales_order_amendments").some(a => a.sales_order_id === so.id && a.status === "pending"), JSON.stringify(r.body).slice(0, 200));

  so = await mk(); addDo(so, "draft", { superseded_at: "2026-12-05T00:00:00Z" });
  r = await editAllNew(so);
  assert("DO SUPERSEDED → the edit saves", r.status === 200 && !MSG.test(JSON.stringify(r.body)), `${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);

  so = await mk(); addDo(so, "draft");
  r = await editAllNew(so);
  assert("DO still ACTIVE → still refused (its line links are protected)", r.status === 400 && MSG.test(r.body?.error || ""), `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  so = await mk(); addDo(so, "completed");
  r = await editAllNew(so);
  assert("DO COMPLETED → still refused (delivered history is protected)", r.status === 400 && MSG.test(r.body?.error || ""), `${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);

  out(`\n${fail === 0 ? "✅ ALL PASS" : "❌ FAILURES"} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
