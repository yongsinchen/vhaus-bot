#!/usr/bin/env node
/**
 * Delete a delivery team — ROUTE-LEVEL (real server.js, in-memory database; production NOT touched).
 *
 * 2026-12-11: "unable to delete delivery team" — teams showing "0 stops" stayed on the board after Delete, with no
 * message. DELETE /delivery-teams/:id only cleared delivery_schedules and never checked the result of its deletes, so a
 * team still referenced elsewhere (service jobs: service_legs / service_trips.team_id, which the "N stops" count does
 * not show) failed at the database while the route answered { ok: true }.
 *
 * Usage: node scripts/test-delete-team-routes.js
 */
process.env.TZ = "UTC";
const { bootServer } = require("./harness/boot-server");
const out = console.log.bind(console);
let pass = 0, fail = 0;
const assert = (n, c, d) => { if (c) { out(`  ✅ ${n}`); pass++; } else { out(`  ❌ ${n}${d ? " — " + d : ""}`); fail++; } };
const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const prof = (i, role) => ({ id: i, role, company_id: A, name: i, salesman_name: "M", is_active: true });
const team = id => ({ id, company_id: A, vehicle_id: null, driver_id: null, team_date: "2026-12-11" });

(async () => {
  const h = await bootServer({
    seed: {
      companies: [{ id: A, name: "A" }],
      delivery_teams: [team("t-empty"), team("t-svc"), team("t-done"), team("t-fk")],
      delivery_schedules: [], delivery_orders: [],
      service_legs: [{ id: "leg-1", service_id: "s1", team_id: "t-svc", status: "pending" }, { id: "leg-2", service_id: "s2", team_id: "t-done", status: "completed" }],
      service_trips: [{ id: "trip-1", service_id: "s1", team_id: "t-svc", status: "scheduled" }],
    },
    users: { mgr: { profile: prof("mgr", "manager") } },
    access: { mgr: { [A]: { roleKey: "MANAGER", keys: "ALL" } } },
  });
  h.quiet(true);
  const del = (id, force) => h.call("DELETE", `/delivery-teams/${id}${force ? "?force=true" : ""}`, { user: "mgr" });
  const teamExists = id => h.db.table("delivery_teams").some(t => t.id === id);

  let r = await del("t-empty");
  assert("an empty team is deleted", r.status === 200 && r.body.ok && !teamExists("t-empty"), JSON.stringify(r.body));

  r = await del("t-svc");
  assert("a team holding service jobs asks first (409 requires_confirmation, names the service jobs)", r.status === 409 && r.body.requires_confirmation && /2 service job/.test(r.body.error) && teamExists("t-svc"), JSON.stringify(r.body));
  r = await del("t-svc", true);
  assert("…confirmed: team deleted, its service leg and trip go back to no team (kept, not deleted)", r.status === 200 && !teamExists("t-svc")
    && h.db.table("service_legs").find(l => l.id === "leg-1")?.team_id === null && h.db.table("service_trips").find(t => t.id === "trip-1")?.team_id === null, JSON.stringify(r.body));

  r = await del("t-done", true);
  assert("a team with a COMPLETED service job can't be deleted, even with force (history kept)", r.status === 409 && /completed service job/.test(r.body.error) && teamExists("t-done") && h.db.table("service_legs").find(l => l.id === "leg-2")?.team_id === "t-done", JSON.stringify(r.body));

  // The database refuses the delete (something else still points at the team). Only a real delete replaces the
  // table array (a read re-assigns the same array), so only the delete is refused.
  const rows = h.db.table("delivery_teams");
  const realT = h.db.t;
  h.db.t = new Proxy(realT, { set(obj, prop, val) { if (prop === "delivery_teams" && val !== obj[prop]) throw new Error('update or delete on table "delivery_teams" violates foreign key constraint'); obj[prop] = val; return true; } });
  r = await del("t-fk", true);
  h.db.t = realT;
  assert("a delete the database refuses is reported as an error — never { ok: true } with the team still there", r.status >= 400 && /foreign key/.test(r.body?.error || "") && rows.some(t => t.id === "t-fk"), JSON.stringify(r.body));

  out(`\n${fail === 0 ? "✅ ALL PASS" : "❌ FAILURES"} — ${pass} passed, ${fail} failed`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(e => { console.error(e); process.exit(1); });
