// Logistics service (module 13): vehicles, delivery trips that carry loaded delivery orders, stop results, fuel log, transport report.
// New collections: vehicles, trips, fuel. Delivery orders stay in `dos`; a delivered stop posts the delivery through the Sales service (stock out, invoice, journals).
// Warehouse staff plan and dispatch trips and record failed stops. Confirming a delivery posts accounts, so it needs sales, manager or administrator.
import { WmsError, fromDb } from '../wms/errors.js';

const E = (c, m, s = 400) => new WmsError(c, m, s);
const text = (v, n) => (v == null ? '' : String(v).trim().slice(0, n));
const num = (v) => { if (v === '' || v == null) return NaN; const n = Number(v); return Number.isFinite(n) ? n : NaN; };
const r2 = (n) => Math.round((Number(n) + Number.EPSILON) * 100) / 100;
const FLEET = ['admin', 'manager'];
const PLAN = ['admin', 'manager', 'warehouse'];
const DELIVER = ['admin', 'manager', 'sales'];
const VIEW = ['admin', 'manager', 'warehouse', 'sales', 'accounts', 'driver'];
const day = () => new Date().toISOString().slice(0, 10);
const isDay = (d) => /^\d{4}-\d{2}-\d{2}$/.test(d || '') && !Number.isNaN(Date.parse(d));
const LIVE = ['planned', 'out'];

export function makeLogistics(pool, audit, sales) {
  const q = (s, p, db = pool) => db.query(s, p);
  const tx = async (fn) => { const c = await pool.connect(); try { await c.query('begin'); const o = await fn(c); await c.query('commit'); return o; } catch (e) { await c.query('rollback').catch(() => {}); throw e; } finally { c.release(); } };
  const rid = (p) => p + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const need = (user, roles, what) => { if (!roles.includes(user.role)) throw E('ERP_FORBIDDEN', `Your role cannot ${what}`, 403); };
  const branchOf = (user, b) => {
    const want = text(b, 60);
    if (user.branch && user.branch !== 'ALL') { if (want && want !== user.branch) throw E('ERP_FORBIDDEN', 'You can only use your own branch', 403); return user.branch; }
    if (!want) throw E('ERP_BRANCH_REQUIRED', 'Choose a branch', 400); return want;
  };
  const seeBranch = (user, b) => !(user.branch && user.branch !== 'ALL' && b !== user.branch);
  const numberFor = async (db, user, branch, key) => { const code = text((await q(`select data from records where coll = 'branches' and id = $1`, [branch], db)).rows[0]?.data.code, 10) || branch; return (await q('select erp_next_number($1,$2,$3,$4,$5,$6) as n', [user.company, branch, key, '', `${key}-${code}-S`, 4], db)).rows[0].n; };
  const ins = (db, user, coll, id, d, branch) => q(`insert into records(coll,id,data,u,branch_id,company_id) values ($1,$2,$3,$4,$5,$6)`, [coll, id, JSON.stringify(d), d.u, branch, user.company], db);
  const upd = (db, coll, d) => q(`update records set data = $3, u = $4 where coll = $1 and id = $2`, [coll, d.id, JSON.stringify(d), d.u], db);
  const getV = async (db, user, id, lock) => { const r = (await q(`select data from records where coll = 'vehicles' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0]; if (!r) throw E('LOG_NO_VEHICLE', 'No such vehicle', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403); return r.data; };
  const getT = async (db, user, id, lock) => { const r = (await q(`select data from records where coll = 'trips' and id = $1 and company_id = $2${lock ? ' for update' : ''}`, [id, user.company], db)).rows[0]; if (!r) throw E('LOG_NO_TRIP', 'No such trip', 404); if (!seeBranch(user, r.data.branchId)) throw E('ERP_FORBIDDEN', 'Another branch', 403); return r.data; };

  // ---- vehicles ----
  async function vehicleSave(ctx, b, id) {
    const user = ctx.user; need(user, FLEET, 'manage vehicles');
    return tx(async (db) => {
      const old = id ? await getV(db, user, id, true) : null, branch = old ? old.branchId : branchOf(user, b.branch);
      const o = {}; for (const [k, n] of [['plate', 20], ['name', 80], ['type', 30]]) if (!old || b[k] !== undefined) o[k] = text(b[k], n);
      if (!old || b.capacity !== undefined) { const c = b.capacity === '' || b.capacity == null ? 0 : num(b.capacity); if (!(c >= 0)) throw E('LOG_BAD_CAPACITY', 'Capacity cannot be negative', 422); o.capacity = c; }
      if (b.status !== undefined) { if (!['active', 'maintenance', 'retired'].includes(b.status)) throw E('LOG_BAD_STATUS', 'Status must be active, maintenance or retired', 422); o.status = b.status; }
      const plate = (o.plate !== undefined ? o.plate : old.plate).toUpperCase(); if (!plate) throw E('LOG_PLATE', 'Plate number is required', 422); o.plate = plate;
      const dup = (await q(`select 1 from records where coll = 'vehicles' and company_id = $1 and upper(data->>'plate') = $2 and id <> $3`, [user.company, plate, id || ''], db)).rows[0]; if (dup) throw E('LOG_PLATE_DUP', `A vehicle with plate ${plate} already exists`, 409);
      if (old && o.status && o.status !== 'active') { const live = (await q(`select data->>'no' as no from records where coll = 'trips' and data->>'vehicleId' = $1 and data->>'status' = any($2) limit 1`, [id, LIVE], db)).rows[0]; if (live) throw E('LOG_VEHICLE_BUSY', `Trip ${live.no} still uses this vehicle`, 409); }
      const stamp = Date.now();
      if (old) { const n = { ...old, ...o, u: stamp }; await upd(db, 'vehicles', n); await audit(ctx, { module: 'logistics', entity: 'vehicle', record: id, action: 'update', after: { status: n.status }, branch }, db); return { vehicle: n }; }
      const vid = rid('VH'), no = await numberFor(db, user, branch, 'VEH'), v = { id: vid, no, branchId: branch, status: 'active', ...o, t: stamp, u: stamp, src: 'server' };
      await ins(db, user, 'vehicles', vid, v, branch); await audit(ctx, { module: 'logistics', entity: 'vehicle', record: vid, action: 'create', after: { no, plate }, branch }, db); return { vehicle: v };
    });
  }
  async function vehicleList(user, P) {
    need(user, VIEW, 'see vehicles'); const w = [`coll = 'vehicles'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    const rows = (await q(`select data from records where ${w.join(' and ')} order by data->>'no'`, a)).rows.map((r) => r.data);
    const live = Object.fromEntries((await q(`select data->>'vehicleId' as v, data->>'no' as no from records where coll = 'trips' and company_id = $1 and data->>'status' = any($2)`, [user.company, LIVE])).rows.map((r) => [r.v, r.no]));
    return { rows: rows.map((v) => ({ ...v, onTrip: live[v.id] || '' })) };
  }

  // ---- trips ----
  const dosInfo = async (db, user, ids, branch) => {
    const out = [];
    for (const did of ids) {
      const r = (await q(`select data from records where coll = 'dos' and id = $1 and company_id = $2`, [did, user.company], db)).rows[0];
      if (!r || r.data.del) throw E('LOG_NO_DO', `Delivery order ${did} does not exist`, 422); const d = r.data;
      if (d.branchId !== branch) throw E('LOG_DO_BRANCH', `${d.no} belongs to another branch`, 422);
      const c = (await q(`select data from records where coll = 'partners' and id = $1`, [d.custId], db)).rows[0]?.data || {};
      out.push({ doId: d.id, doNo: d.no, status: d.status, cust: c.name || '', address: d.address || c.address || c.addr || '', units: (d.lines || []).reduce((a, l) => a + Number(l.q || 0), 0) });
    } return out;
  };
  async function tripPlan(ctx, b) {
    const user = ctx.user; need(user, PLAN, 'plan trips'); const branch = branchOf(user, b.branch), date = text(b.date, 10), ids = [...new Set(Array.isArray(b.orders) ? b.orders.map((x) => text(x, 60)) : [])].filter(Boolean);
    if (!isDay(date) || date < day()) throw E('LOG_BAD_DATE', 'Choose today or a later day', 422); if (!ids.length) throw E('LOG_NO_STOPS', 'Choose at least one delivery order', 422); if (ids.length > 40) throw E('LOG_TOO_MANY', 'A trip carries at most 40 stops', 422);
    return tx(async (db) => {
      await q('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`trip:${branch}:${date}`], db);
      const v = await getV(db, user, text(b.vehicleId, 60)); if (v.branchId !== branch) throw E('LOG_VEHICLE_BRANCH', 'That vehicle belongs to another branch', 422); if (v.status !== 'active') throw E('LOG_VEHICLE_STATE', `The vehicle is ${v.status}`, 409);
      const dr = (await q(`select id, name, role from profiles where id::text = $1 and company_id = $2 and active`, [text(b.driverId, 60), user.company], db)).rows[0]; if (!dr || !['driver', 'warehouse', 'manager'].includes(dr.role)) throw E('LOG_BAD_DRIVER', 'Choose an active driver', 422);
      const busy = (await q(`select data->>'no' as no, data->>'vehicleId' as v, data->>'driverId' as d from records where coll = 'trips' and company_id = $1 and data->>'date' = $2 and data->>'status' = any($3) and (data->>'vehicleId' = $4 or data->>'driverId' = $5) limit 1`, [user.company, date, LIVE, v.id, String(dr.id)], db)).rows[0];
      if (busy) throw E('LOG_DOUBLE_BOOKED', `${busy.v === v.id ? 'The vehicle' : 'The driver'} is already on trip ${busy.no} that day`, 409);
      const taken = (await q(`select data->>'no' as no, s->>'doNo' as dono from records t, jsonb_array_elements(t.data->'stops') s where t.coll = 'trips' and t.company_id = $1 and t.data->>'status' = any($2) and s->>'doId' = any($3) and s->>'status' = 'pending' limit 1`, [user.company, LIVE, ids], db)).rows[0];
      if (taken) throw E('LOG_DO_TAKEN', `${taken.dono} is already on trip ${taken.no}`, 409);
      const info = await dosInfo(db, user, ids, branch); const bad = info.find((d) => !['picked', 'loaded'].includes(d.status)); if (bad) throw E('LOG_DO_STATE', `${bad.doNo} is ${bad.status}; only picked or loaded orders can go on a trip`, 409);
      const units = info.reduce((a, d) => a + d.units, 0); if (b.allowOver && !FLEET.includes(user.role)) throw E('ERP_FORBIDDEN', 'Only a manager can allow a trip over capacity', 403);
      if (v.capacity > 0 && units > v.capacity && !b.allowOver) throw E('LOG_OVER_CAPACITY', `${units} units is more than ${v.name || v.plate} can carry (${v.capacity}). A manager can allow it.`, 409);
      const stamp = Date.now(), id = rid('TR'), no = await numberFor(db, user, branch, 'TRP');
      const t = { id, no, branchId: branch, date, vehicleId: v.id, plate: v.plate, driverId: String(dr.id), driverName: dr.name || '', status: 'planned', units, stops: info.map((d, i) => ({ seq: i + 1, doId: d.doId, doNo: d.doNo, cust: d.cust, address: d.address, status: 'pending' })), notes: text(b.notes, 300), by: user.id, t: stamp, u: stamp, src: 'server' };
      await ins(db, user, 'trips', id, t, branch); await audit(ctx, { module: 'logistics', entity: 'trip', record: id, action: 'plan', after: { no, stops: ids.length, units }, branch }, db); return { trip: t };
    });
  }
  async function tripDispatch(ctx, id, b) {
    const user = ctx.user; need(user, PLAN, 'dispatch trips'); const odo = num(b.odometer); if (!(odo >= 0)) throw E('LOG_BAD_ODO', 'Enter the odometer reading at departure', 422);
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (t.status !== 'planned') throw E('LOG_TRIP_STATE', `Trip ${t.no} is ${t.status}`, 409); if (t.date > day()) throw E('LOG_FUTURE', 'This trip is planned for a later day', 409);
      const last = (await q(`select coalesce(max((data->>'odoEnd')::numeric), 0) as m from records where coll = 'trips' and company_id = $1 and data->>'vehicleId' = $2 and data->>'status' = 'completed'`, [user.company, t.vehicleId], db)).rows[0].m;
      if (odo < Number(last)) throw E('LOG_ODO_BACK', `The odometer cannot be below the last trip's end reading (${last})`, 422);
      for (const s of t.stops) { const d = (await q(`select data from records where coll = 'dos' and id = $1`, [s.doId], db)).rows[0]; if (!d || d.data.status !== 'loaded') throw E('LOG_DO_NOT_LOADED', `${s.doNo} is not loaded onto the truck yet (status ${d ? d.data.status : 'missing'})`, 409); }
      const n = { ...t, status: 'out', odoStart: odo, outAt: Date.now(), u: Date.now() }; await upd(db, 'trips', n); await audit(ctx, { module: 'logistics', entity: 'trip', record: id, action: 'dispatch', after: { odo }, branch: t.branchId }, db); return { trip: n };
    });
  }
  async function stopResult(ctx, id, b) {
    const user = ctx.user; const seq = Number(b.seq), result = text(b.result, 12);
    if (!['delivered', 'failed'].includes(result)) throw E('LOG_BAD_RESULT', 'Result must be delivered or failed', 422);
    need(user, result === 'delivered' ? DELIVER : PLAN, result === 'delivered' ? 'confirm deliveries (that posts the invoice)' : 'record failed stops');
    const reason = text(b.reason, 200); if (result === 'failed' && !reason) throw E('LOG_REASON', 'Say why the delivery failed', 422);
    let gps = null; if (b.lat != null && b.lat !== '' || b.lng != null && b.lng !== '') { const la = num(b.lat), lo = num(b.lng); if (!(la >= -90 && la <= 90 && lo >= -180 && lo <= 180)) throw E('LOG_BAD_GPS', 'The location is not a valid latitude and longitude', 422); gps = { lat: Math.round(la * 1e6) / 1e6, lng: Math.round(lo * 1e6) / 1e6 }; }
    const t0 = await getT(pool, user, id); if (t0.status !== 'out') throw E('LOG_TRIP_STATE', `Trip ${t0.no} is ${t0.status}; dispatch it first`, 409);
    const s0 = t0.stops.find((s) => s.seq === seq); if (!s0) throw E('LOG_NO_STOP', 'No such stop', 404); if (s0.status !== 'pending') throw E('LOG_STOP_DONE', `Stop ${seq} is already ${s0.status}`, 409);
    let proof = ''; if (b.proofDoc) {
      proof = text(b.proofDoc, 60); const d = (await q(`select 1 from erp_document where id::text = $1 and company_id = $2 and deleted_at is null and module = 'logistics' and record_id = $3`, [proof, user.company, `${id}:${seq}`])).rows[0];
      if (!d) throw E('LOG_NO_PROOF', 'That photo was not found. Attach it to this stop first (module logistics, record ' + id + ':' + seq + ').', 422);
    }
    let inv = '';
    if (result === 'delivered') {
      try { const r = await sales.orderDeliver(ctx, s0.doId, {}); inv = (r && (r.invoice && r.invoice.no || r.order && r.order.invoiceNo)) || ''; }
      catch (e) { if (!(e && e.code === 'SAL_DO_STATE' && /already delivered/.test(e.message))) throw e; }
    }
    return tx(async (db) => {
      const t = await getT(db, user, id, true), s = t.stops.find((x) => x.seq === seq); if (s.status !== 'pending') throw E('LOG_STOP_DONE', `Stop ${seq} is already ${s.status}`, 409);
      s.status = result; s.at = Date.now(); s.by = user.name || user.id; if (gps) s.gps = gps; if (proof) s.proofDoc = proof; if (result === 'failed') s.reason = reason; else { s.receivedBy = text(b.receivedBy, 80); s.invoiceNo = inv; }
      const n = { ...t, u: Date.now() }; await upd(db, 'trips', n); await audit(ctx, { module: 'logistics', entity: 'trip', record: id, action: 'stop_' + result, after: { stop: seq, doNo: s.doNo }, branch: t.branchId }, db); return { trip: n };
    });
  }
  // route planning: put the stops of a planned trip in the order the driver will visit them
  async function tripSequence(ctx, id, b) {
    const user = ctx.user; need(user, PLAN, 'change the stop order'); const order = Array.isArray(b.order) ? b.order.map((x) => text(x, 60)) : [];
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (t.status !== 'planned') throw E('LOG_TRIP_STATE', `Trip ${t.no} is ${t.status}; the order can only change before it leaves`, 409);
      if (order.length !== t.stops.length || new Set(order).size !== order.length || !t.stops.every((s) => order.includes(s.doId))) throw E('LOG_BAD_ORDER', 'List every stop of the trip exactly once', 422);
      const n = { ...t, stops: order.map((d, i) => ({ ...t.stops.find((s) => s.doId === d), seq: i + 1 })), u: Date.now() }; await upd(db, 'trips', n);
      await audit(ctx, { module: 'logistics', entity: 'trip', record: id, action: 'sequence', after: { order }, branch: t.branchId }, db); return { trip: n };
    });
  }
  async function tripComplete(ctx, id, b) {
    const user = ctx.user; need(user, PLAN, 'complete trips'); const odo = num(b.odometer);
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (t.status !== 'out') throw E('LOG_TRIP_STATE', `Trip ${t.no} is ${t.status}`, 409);
      const open = t.stops.filter((s) => s.status === 'pending'); if (open.length) throw E('LOG_OPEN_STOPS', `${open.length} stop(s) have no result yet: ${open.map((s) => s.doNo).join(', ')}`, 409);
      if (!(odo >= t.odoStart)) throw E('LOG_BAD_ODO', `The end odometer must be at least the start reading (${t.odoStart})`, 422);
      const n = { ...t, status: 'completed', odoEnd: odo, km: r2(odo - t.odoStart), doneAt: Date.now(), delivered: t.stops.filter((s) => s.status === 'delivered').length, failed: t.stops.filter((s) => s.status === 'failed').length, u: Date.now() }; await upd(db, 'trips', n);
      await audit(ctx, { module: 'logistics', entity: 'trip', record: id, action: 'complete', after: { km: n.km, failed: n.failed }, branch: t.branchId }, db); return { trip: n };
    });
  }
  async function tripCancel(ctx, id, b) {
    const user = ctx.user; need(user, PLAN, 'cancel trips'); const reason = text(b.reason, 200); if (!reason) throw E('LOG_REASON', 'Say why the trip is cancelled', 422);
    return tx(async (db) => {
      const t = await getT(db, user, id, true); if (t.status !== 'planned') throw E('LOG_TRIP_STATE', t.status === 'out' ? 'A trip on the road cannot be cancelled. Record each stop and complete it.' : `Trip ${t.no} is ${t.status}`, 409);
      const n = { ...t, status: 'cancelled', cancelReason: reason, u: Date.now() }; await upd(db, 'trips', n); await audit(ctx, { module: 'logistics', entity: 'trip', record: id, action: 'cancel', after: { reason }, branch: t.branchId }, db); return { trip: n };
    });
  }
  async function tripList(user, P) {
    need(user, VIEW, 'see trips'); const w = [`coll = 'trips'`, 'company_id = $1'], a = [user.company];
    if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } else if (P.branch) { a.push(P.branch); w.push(`branch_id = $${a.length}`); }
    if (P.status) { a.push(P.status); w.push(`data->>'status' = $${a.length}`); } if (user.role === 'driver' || P.mine) { a.push(user.id); w.push(`data->>'driverId' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'date' desc, u desc limit 500`, a)).rows.map((r) => ({ ...r.data, stopCount: r.data.stops.length })) };
  }
  async function tripGet(user, id) { need(user, VIEW, 'see trips'); const t = await getT(pool, user, id); if (user.role === 'driver' && t.driverId !== user.id) throw E('ERP_FORBIDDEN', 'That is not your trip', 403); return { trip: t }; }
  async function readyOrders(user, P) {
    need(user, PLAN, 'see orders for trips'); const branch = branchOf(user, P.branch);
    const taken = new Set((await q(`select s->>'doId' as d from records t, jsonb_array_elements(t.data->'stops') s where t.coll = 'trips' and t.company_id = $1 and t.data->>'status' = any($2) and s->>'status' = 'pending'`, [user.company, LIVE])).rows.map((r) => r.d));
    const rows = (await q(`select data from records where coll = 'dos' and company_id = $1 and branch_id = $2 and data->>'status' in ('picked','loaded') and not coalesce((data->>'del')::boolean,false) order by u`, [user.company, branch])).rows.map((r) => r.data).filter((d) => !taken.has(d.id));
    const cust = Object.fromEntries((await q(`select id, data->>'name' as n from records where coll = 'partners' and company_id = $1`, [user.company])).rows.map((r) => [r.id, r.n]));
    return { rows: rows.map((d) => ({ id: d.id, no: d.no, status: d.status, customer: cust[d.custId] || '', units: (d.lines || []).reduce((a, l) => a + Number(l.q || 0), 0), date: d.date || '' })) };
  }

  // ---- fuel ----
  async function fuelAdd(ctx, b) {
    const user = ctx.user; need(user, PLAN, 'log fuel'); const litres = num(b.litres), amount = num(b.amount), odo = num(b.odometer), date = text(b.date, 10) || day();
    if (!(litres > 0)) throw E('LOG_BAD_LITRES', 'Litres must be above zero', 422); if (!(amount > 0)) throw E('LOG_BAD_AMOUNT', 'Amount must be above zero', 422); if (!(odo >= 0)) throw E('LOG_BAD_ODO', 'Enter the odometer reading', 422); if (!isDay(date) || date > day()) throw E('LOG_BAD_DATE', 'Choose a date that is not in the future', 422);
    return tx(async (db) => {
      const v = await getV(db, user, text(b.vehicleId, 60), true);
      const last = Number((await q(`select coalesce(max((data->>'odometer')::numeric),0) as m from records where coll = 'fuel' and data->>'vehicleId' = $1`, [v.id], db)).rows[0].m); if (odo < last) throw E('LOG_ODO_BACK', `The odometer cannot go backwards (last fuel entry ${last})`, 422);
      const stamp = Date.now(), id = rid('FU'), d = { id, vehicleId: v.id, plate: v.plate, branchId: v.branchId, date, litres: r2(litres), amount: r2(amount), odometer: odo, by: user.name || user.id, t: stamp, u: stamp, src: 'server' };
      await ins(db, user, 'fuel', id, d, v.branchId); await audit(ctx, { module: 'logistics', entity: 'fuel', record: id, action: 'log', after: { plate: v.plate, litres, amount }, branch: v.branchId }, db); return { fuel: d };
    });
  }
  async function fuelList(user, P) {
    need(user, VIEW, 'see fuel'); const a = [user.company], w = [`coll = 'fuel'`, 'company_id = $1']; if (user.branch && user.branch !== 'ALL') { a.push(user.branch); w.push(`branch_id = $${a.length}`); } if (P.vehicle) { a.push(P.vehicle); w.push(`data->>'vehicleId' = $${a.length}`); }
    return { rows: (await q(`select data from records where ${w.join(' and ')} order by data->>'date' desc, u desc limit 500`, a)).rows.map((r) => r.data) };
  }
  async function report(user, P) {
    need(user, VIEW.filter((x) => x !== 'driver'), 'see the transport report'); const trips = (await tripList(user, P)).rows, done = trips.filter((t) => t.status === 'completed');
    const stops = done.reduce((a, t) => a + t.stops.length, 0), ok = done.reduce((a, t) => a + t.delivered, 0), km = r2(done.reduce((a, t) => a + (t.km || 0), 0));
    const fuel = (await fuelList(user, P)).rows, litres = r2(fuel.reduce((a, f) => a + f.litres, 0)), cost = r2(fuel.reduce((a, f) => a + f.amount, 0));
    const by = {}; for (const f of fuel) { const x = by[f.plate] || (by[f.plate] = { plate: f.plate, litres: 0, amount: 0 }); x.litres = r2(x.litres + f.litres); x.amount = r2(x.amount + f.amount); }
    for (const t of done) { const x = by[t.plate] || (by[t.plate] = { plate: t.plate, litres: 0, amount: 0 }); x.km = r2((x.km || 0) + (t.km || 0)); } for (const x of Object.values(by)) x.litresPer100km = x.km > 0 ? r2((x.litres / x.km) * 100) : null;
    return { trips: trips.length, planned: trips.filter((t) => t.status === 'planned').length, out: trips.filter((t) => t.status === 'out').length, completed: done.length, cancelled: trips.filter((t) => t.status === 'cancelled').length, stops, delivered: ok, failedStops: stops - ok, successPct: stops ? Math.round((100 * ok) / stops) : null, km, fuelLitres: litres, fuelCost: cost, costPerKm: km > 0 ? r2(cost / km) : null, byVehicle: Object.values(by) };
  }
  const w = (f) => async (...a) => { try { return await f(...a); } catch (e) { throw e instanceof WmsError ? e : fromDb(e); } };
  return { vehicleSave: w(vehicleSave), vehicleList: w(vehicleList), tripPlan: w(tripPlan), tripDispatch: w(tripDispatch), tripSequence: w(tripSequence), stopResult: w(stopResult), tripComplete: w(tripComplete), tripCancel: w(tripCancel), tripList: w(tripList), tripGet: w(tripGet), readyOrders: w(readyOrders), fuelAdd: w(fuelAdd), fuelList: w(fuelList), report: w(report) };
}
