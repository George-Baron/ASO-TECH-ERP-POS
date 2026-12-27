// Manufacturing repository: only SQL lives here. Every write goes through a security-definer mfg_ function.
export function makeMfgRepo(pool) {
  const one = async (sql, p) => (await pool.query(sql, p)).rows[0];
  // Run a write once per idempotency key: same key + same request returns the stored result, a different request under that key is refused.
  async function once(key, scope, hash, sql, params) {
    if (!key) return (await one(sql, params)).r;
    const c = await pool.connect();
    try {
      await c.query('begin');
      const ins = await c.query('insert into public.wms_idempotency(key, scope, request_hash) values ($1,$2,$3) on conflict (key) do nothing returning key', [key, scope, hash]);
      if (!ins.rowCount) {
        const { rows } = await c.query('select request_hash, result from public.wms_idempotency where key = $1', [key]);
        await c.query('rollback');
        if (rows[0].request_hash !== hash) { const e = new Error('MFG_STATE: this Idempotency-Key was already used for a different request'); throw e; }
        if (rows[0].result) return rows[0].result;
        throw new Error('MFG_STATE: the first attempt with this key is still running');
      }
      const r = (await c.query(sql, params)).rows[0].r;
      await c.query('update public.wms_idempotency set result = $2 where key = $1', [key, r]);
      await c.query('commit'); return r;
    } catch (e) { try { await c.query('rollback'); } catch {} throw e; } finally { c.release(); }
  }
  const a = (u) => [u.id, u.role, u.branch];
  return {
    once,
    async version() { const r = await one('select coalesce(max(version),0)::int v from public.mfg_schema_version'); return r.v; },
    async list(kind, branch, f = {}) {
      const Q = {
        plants: 'select * from public.mfg_plant where branch_id=$1 order by code',
        workcentres: 'select * from public.mfg_workcentre where branch_id=$1 order by code',
        machines: 'select m.*, w.code as workcentre_code from public.mfg_machine m join public.mfg_workcentre w on w.id=m.workcentre_id where m.branch_id=$1 order by m.code',
        products: `select mp.*, p.data->>'name' as name, p.data->>'sku' as sku, (p.data->>'cost')::float8 as cost from public.mfg_product mp left join public.records p on p.coll='products' and p.id=mp.product_id where mp.branch_id=$1 order by name`,
        changes: 'select * from public.mfg_change where branch_id=$1 order by created_at desc limit 200',
        boms: `select b.*, (select jsonb_agg(jsonb_build_object('id',v.id,'ver',v.ver,'status',v.status,'eff_from',v.eff_from,'eff_to',v.eff_to,'maker',v.maker,'checker',v.checker,'imported',v.imported) order by v.ver) from public.mfg_bom_ver v where v.bom_id=b.id) as versions,
          (select p.data->>'name' from public.records p where p.coll='products' and p.id=b.product_id) as product_name from public.mfg_bom b where b.branch_id=$1 order by b.no`,
        routings: `select r.*, (select jsonb_agg(jsonb_build_object('id',v.id,'ver',v.ver,'status',v.status,'eff_from',v.eff_from,'eff_to',v.eff_to,'maker',v.maker,'checker',v.checker) order by v.ver) from public.mfg_routing_ver v where v.routing_id=r.id) as versions from public.mfg_routing r where r.branch_id=$1 order by r.no`,
        params: 'select * from public.mfg_plan_param where branch_id=$1 order by product_id',
        calendar: 'select * from public.mfg_calendar_off where branch_id=$1 and day >= current_date - 30 order by day',
        demands: 'select * from public.mfg_demand where branch_id=$1 order by due, no limit 500',
        mps: `select m.*, (select count(*)::int from public.mfg_mps_line l where l.mps_id=m.id) as line_count from public.mfg_mps m where m.branch_id=$1 order by m.created_at desc limit 200`,
        mrp: `select r.*, (select count(*)::int from public.mfg_mrp_line l where l.run_id=r.id and l.status='suggested') as open_lines from public.mfg_mrp_run r where r.branch_id=$1 order by r.run_at desc limit 50`,
        reservations: `select r.*, (select p.data->>'name' from public.records p where p.coll='products' and p.id=r.product_id) as name from public.mfg_reservation r where r.branch_id=$1 and r.status='active' order by r.created_at desc`,
        schedules: `select s.*, (select jsonb_agg(jsonb_build_object('seq',o.seq,'name',o.name,'start',o.start_date,'end',o.end_date,'hours',o.hours) order by o.seq) from public.mfg_sched_op o where o.sched_id=s.id) as ops from public.mfg_sched s where s.branch_id=$1 and s.status='active' order by s.start_date limit 300`,
        audit: 'select id, at, actor, role, action, entity, entity_id, detail, ok from public.mfg_audit where branch_id=$1 order by id desc limit 200',
      };
      return (await pool.query(Q[kind], [branch])).rows;
    },
    async bomVer(branch, id) { const r = await one('select public.mfg_bom_json(v.id) r from public.mfg_bom_ver v join public.mfg_bom b on b.id=v.bom_id where v.id=$1 and b.branch_id=$2', [id, branch]); return r && r.r; },
    async routingVer(branch, id) { const r = await one('select public.mfg_routing_json(v.id) r from public.mfg_routing_ver v join public.mfg_routing r2 on r2.id=v.routing_id where v.id=$1 and r2.branch_id=$2', [id, branch]); return r && r.r; },
    async productExists(id) { return !!(await one("select 1 x from public.records where coll='products' and id=$1", [id])); },
    masterSave: (key, hash, u, kind, id, d) => once(key, 'mfg.master', hash, 'select public.mfg_master_save($1,$2,$3,$4,$5,$6) r', [...a(u), kind, id, d]),
    machineCheck: async (u, id) => (await one('select public.mfg_machine_check($1,$2) r', [u.branch, id])).r,
    productSave: (u, product, d) => one('select public.mfg_product_save($1,$2,$3,$4,$5) r', [...a(u), product, d]).then(x => x.r),
    changeCreate: (key, hash, u, b) => once(key, 'mfg.change', hash, 'select public.mfg_change_create($1,$2,$3,$4,$5,$6,$7) r', [...a(u), b.product, b.kind, b.reason, b.patch || {}]),
    changeStep: (u, id, step, comment) => one('select public.mfg_change_step($1,$2,$3,$4,$5,$6) r', [...a(u), id, step, comment || null]).then(x => x.r),
    bomCreate: (key, hash, u, b) => once(key, 'mfg.bom', hash, 'select public.mfg_bom_create($1,$2,$3,$4,$5,$6) r', [...a(u), b.product, b.name, !!b.phantom]),
    bomDraft: (u, id) => one('select public.mfg_bom_draft($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    bomSave: (u, ver, b) => one('select public.mfg_bom_save($1,$2,$3,$4,$5,$6,$7) r', [...a(u), ver, b.head || {}, JSON.stringify(b.lines || []), JSON.stringify(b.outs || [])]).then(x => x.r),
    bomStep: (u, ver, step, comment) => one('select public.mfg_bom_step($1,$2,$3,$4,$5,$6) r', [...a(u), ver, step, comment || null]).then(x => x.r),
    explode: (u, product, qty, date) => one('select public.mfg_explode($1,$2,$3,$4::date) r', [u.branch, product, qty, date || null]).then(x => x.r),
    whereUsed: (u, product) => one('select public.mfg_where_used($1,$2) r', [u.branch, product]).then(x => x.r),
    compare: (u, a1, b1) => one('select public.mfg_bom_compare($1,$2,$3) r', [u.branch, a1, b1]).then(x => x.r),
    cost: (u, product, qty, date) => one('select public.mfg_cost($1,$2,$3,$4::date) r', [u.branch, product, qty, date || null]).then(x => x.r),
    routingCreate: (key, hash, u, b) => once(key, 'mfg.routing', hash, 'select public.mfg_routing_create($1,$2,$3,$4,$5) r', [...a(u), b.product, b.name]),
    routingDraft: (u, id) => one('select public.mfg_routing_draft($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    routingSave: (u, ver, b) => one('select public.mfg_routing_save($1,$2,$3,$4,$5,$6) r', [...a(u), ver, b.head || {}, JSON.stringify(b.ops || [])]).then(x => x.r),
    routingStep: (u, ver, step, comment) => one('select public.mfg_routing_step($1,$2,$3,$4,$5,$6) r', [...a(u), ver, step, comment || null]).then(x => x.r),
    routingCalc: (u, product, qty, date) => one('select public.mfg_routing_calc($1,$2,$3,$4::date) r', [u.branch, product, qty, date || null]).then(x => x.r),
    importLegacy: (u) => one('select public.mfg_import_legacy($1,$2,$3) r', a(u)).then(x => x.r),
    mpsGet: async (u, id) => { const r = await one('select public.mfg_mps_json(m.id) r from public.mfg_mps m where m.id=$1 and m.branch_id=$2', [id, u.branch]); return r && r.r; },
    mrpGet: (u, id) => one('select public.mfg_mrp_get($1,$2) r', [u.branch, id]).then(x => x.r),
    schedGet: async (u, id) => { const r = await one('select public.mfg_sched_json(s.id) r from public.mfg_sched s where s.id=$1 and s.branch_id=$2', [id, u.branch]); return r && r.r; },
    calendarSave: (u, day, reason, remove) => one('select public.mfg_calendar_save($1,$2,$3,$4::date,$5,$6) r', [...a(u), day, reason || null, !!remove]).then(x => x.r),
    paramSave: (u, product, d) => one('select public.mfg_param_save($1,$2,$3,$4,$5) r', [...a(u), product, d]).then(x => x.r),
    demandCreate: (key, hash, u, b) => once(key, 'mfg.demand', hash, 'select public.mfg_demand_create($1,$2,$3,$4,$5,$6::date,$7,$8,$9) r', [...a(u), b.product, b.qty, b.due, b.source || 'manual', b.ref || null, b.note || null]),
    demandCancel: (u, id) => one('select public.mfg_demand_cancel($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    mpsCreate: (key, hash, u, b) => once(key, 'mfg.mps', hash, 'select public.mfg_mps_create($1,$2,$3,$4) r', [...a(u), b.name]),
    mpsSave: (u, id, lines) => one('select public.mfg_mps_save($1,$2,$3,$4,$5) r', [...a(u), id, JSON.stringify(lines || [])]).then(x => x.r),
    mpsStep: (u, id, step, comment) => one('select public.mfg_mps_step($1,$2,$3,$4,$5,$6) r', [...a(u), id, step, comment || null]).then(x => x.r),
    mpsLineCancel: (u, id) => one('select public.mfg_mps_line_cancel($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    mrpRun: (key, hash, u, b) => once(key, 'mfg.mrp', hash, 'select public.mfg_mrp_run($1,$2,$3,$4,$5) r', [...a(u), b.mps || null, b.horizon_days == null ? 90 : b.horizon_days]),
    mrpDismiss: (u, id, reason) => one('select public.mfg_mrp_line_dismiss($1,$2,$3,$4,$5) r', [...a(u), id, reason]).then(x => x.r),
    mrpRequisition: (key, hash, u, run, lines) => once(key, 'mfg.preq', hash, 'select public.mfg_mrp_to_requisition($1,$2,$3,$4,$5::text[]) r', [...a(u), run, lines || null]),
    reserve: (u, line) => one('select public.mfg_reserve($1,$2,$3,$4) r', [...a(u), line]).then(x => x.r),
    reserveRelease: (u, line) => one('select public.mfg_reserve_release($1,$2,$3,$4) r', [...a(u), line]).then(x => x.r),
    schedule: (u, line) => one('select public.mfg_schedule($1,$2,$3,$4) r', [...a(u), line]).then(x => x.r),
    schedCancel: (u, id) => one('select public.mfg_sched_cancel($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    capacity: (u, f, t) => one('select public.mfg_capacity($1,$2::date,$3::date) r', [u.branch, f, t]).then(x => x.r),
    roughCut: (u, f, t) => one('select public.mfg_rough_cut($1,$2::date,$3::date) r', [u.branch, f, t]).then(x => x.r),
    // ---- Phase 3: execution
    orderList: async (branch, status) => (await pool.query(`select o.id, o.no, o.product_id, (select p.data->>'name' from public.records p where p.coll='products' and p.id=o.product_id) as product_name, o.qty, o.due, o.status, o.std_unit, o.std_total, o.created_at from public.mfg_order o where o.branch_id=$1 and ($2::text is null or o.status=$2) order by o.created_at desc limit 300`, [branch, status || null])).rows,
    orderGet: async (u, id) => { const r = await one('select public.mfg_order_json(o.id) r from public.mfg_order o where o.id=$1 and o.branch_id=$2', [id, u.branch]); return r && r.r; },
    orderCreate: (key, hash, u, b) => once(key, 'mfg.order', hash, 'select public.mfg_order_create($1,$2,$3,$4,$5,$6::date,$7,$8) r', [...a(u), b.product, b.qty, b.due || null, b.line || null, b.note || null]),
    orderRelease: (u, id) => one('select public.mfg_order_release($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    orderCancel: (u, id, reason) => one('select public.mfg_order_cancel($1,$2,$3,$4,$5) r', [...a(u), id, reason]).then(x => x.r),
    issue: (key, hash, u, id, b) => once(key, 'mfg.issue', hash, 'select public.mfg_issue($1,$2,$3,$4,$5,$6,$7,$8,$9) r', [...a(u), id, b.component, b.qty, b.loc, b.lot || null, b.over_reason || null]),
    ret: (key, hash, u, id, b) => once(key, 'mfg.return', hash, 'select public.mfg_return($1,$2,$3,$4,$5,$6,$7,$8,$9) r', [...a(u), id, b.component, b.qty, b.loc, b.lot || null, b.reason || null]),
    scrap: (key, hash, u, id, b) => once(key, 'mfg.scrap', hash, 'select public.mfg_scrap($1,$2,$3,$4,$5,$6,$7) r', [...a(u), id, b.component, b.qty, b.reason]),
    opStart: (u, id, seq, machine) => one('select public.mfg_op_start($1,$2,$3,$4,$5,$6) r', [...a(u), id, seq, machine || null]).then(x => x.r),
    opReport: (key, hash, u, id, seq, b) => once(key, 'mfg.opreport', hash, 'select public.mfg_op_report($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) r', [...a(u), id, seq, b.good || 0, b.scrap || 0, b.hours || 0, JSON.stringify(b.people || []), b.note || null]),
    opFinish: (u, id, seq) => one('select public.mfg_op_finish($1,$2,$3,$4,$5) r', [...a(u), id, seq]).then(x => x.r),
    opSkip: (u, id, seq, reason) => one('select public.mfg_op_skip($1,$2,$3,$4,$5,$6) r', [...a(u), id, seq, reason]).then(x => x.r),
    subSend: (key, hash, u, id, seq, b) => once(key, 'mfg.subsend', hash, 'select public.mfg_subcon_send($1,$2,$3,$4,$5,$6,$7,$8) r', [...a(u), id, seq, b.qty, b.supplier || null, b.ref || null]),
    subReceive: (key, hash, u, id, seq, b) => once(key, 'mfg.subrecv', hash, 'select public.mfg_subcon_receive($1,$2,$3,$4,$5,$6,$7,$8) r', [...a(u), id, seq, b.qty, b.fee || 0, b.ref || null]),
    downStart: (u, b) => one('select public.mfg_downtime_start($1,$2,$3,$4,$5,$6,$7,$8,$9) r', [...a(u), b.workcentre, b.machine || null, b.kind || 'unplanned', b.reason, b.order || null, b.seq == null ? null : b.seq]).then(x => x.r),
    downEnd: (u, id) => one('select public.mfg_downtime_end($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    receive: (key, hash, u, id, b) => once(key, 'mfg.receive', hash, 'select public.mfg_receive($1,$2,$3,$4,$5,$6,$7,$8) r', [...a(u), id, b.qty, b.loc, b.lot || null, b.over_reason || null]),
    complete: (u, id) => one('select public.mfg_order_complete($1,$2,$3,$4) r', [...a(u), id]).then(x => x.r),
    close: (u, id, note) => one('select public.mfg_order_close($1,$2,$3,$4,$5) r', [...a(u), id, note || null]).then(x => x.r),
    txReverse: (u, tx, reason) => one('select public.mfg_tx_reverse($1,$2,$3,$4,$5) r', [...a(u), tx, reason]).then(x => x.r),
    wipReport: (u) => one('select public.mfg_wip_report($1) r', [u.branch]).then(x => x.r),
    downReport: (u, f, t) => one('select public.mfg_downtime_report($1,$2::date,$3::date) r', [u.branch, f, t]).then(x => x.r),
    downList: async (branch) => (await pool.query("select * from public.mfg_downtime where branch_id=$1 order by start_at desc limit 200", [branch])).rows,
    // ---- Phase 4: quality, genealogy, variance, maintenance, safety
    qlist: async (branch, kind) => (await one('select public.mfg_quality_lists($1,$2) r', [branch, kind])).r,
    qcPlanSave: (u, b) => one('select public.mfg_qc_plan_save($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) r', [...a(u), b.product, b.name, b.kind || 'number', b.min == null || b.min === '' ? null : b.min, b.max == null || b.max === '' ? null : b.max, b.mandatory !== false, b.active !== false]).then(x => x.r),
    decide: (key, hash, u, id, b) => once(key, 'mfg.qc.decide', hash, 'select public.mfg_inspection_decide($1,$2,$3,$4,$5,$6,$7,$8,$9) r', [...a(u), id, b.accept, JSON.stringify(b.results || []), b.dest || null, b.note || null, b.defect || null]),
    dispose: (u, id, b) => one('select public.mfg_ncr_dispose($1,$2,$3,$4,$5,$6,$7) r', [...a(u), id, b.disposition, b.note, b.dest || null]).then(x => x.r),
    capaCreate: (u, b) => one('select public.mfg_capa_create($1,$2,$3,$4,$5,$6,$7,$8::date) r', [...a(u), b.ncr || null, b.kind || 'corrective', b.action, b.owner, b.due || null]).then(x => x.r),
    capaStep: (u, id, step, note) => one('select public.mfg_capa_step($1,$2,$3,$4,$5,$6) r', [...a(u), id, step, note || null]).then(x => x.r),
    trace: (u, product, lot) => one('select public.mfg_trace($1,$2,$3) r', [u.branch, product, lot]).then(x => x.r),
    variance: async (u, id) => (await one('select public.mfg_variance($1,$2) r', [u.branch, id])).r,
    varianceReport: (u, f, t) => one('select public.mfg_variance_report($1,$2::date,$3::date) r', [u.branch, f, t]).then(x => x.r),
    maintPlan: (u, b) => one('select public.mfg_maint_plan_save($1,$2,$3,$4,$5,$6) r', [...a(u), b.machine, b.task, b.days]).then(x => x.r),
    maintOpen: (u, b) => one('select public.mfg_maint_open($1,$2,$3,$4,$5,$6,$7) r', [...a(u), b.machine, b.kind || 'corrective', b.description, b.plan || null]).then(x => x.r),
    maintDone: (u, id, note) => one('select public.mfg_maint_done($1,$2,$3,$4,$5) r', [...a(u), id, note]).then(x => x.r),
    maintDue: (u, ahead) => one('select public.mfg_maint_due($1,$2) r', [u.branch, ahead]).then(x => x.r),
    incCreate: (u, b) => one('select public.mfg_incident_create($1,$2,$3,$4,$5,$6) r', [...a(u), b.workcentre || null, b.severity, b.description]).then(x => x.r),
    incClose: (u, id, action) => one('select public.mfg_incident_close($1,$2,$3,$4,$5) r', [...a(u), id, action]).then(x => x.r),
    control: (u) => one('select public.mfg_control_check($1) r', [u.branch]).then(x => x.r),
    // ---- Phase 5: dashboard, reports, alerts
    dashboard: (u) => one('select public.mfg_dashboard($1) r', [u.branch]).then(x => x.r),
    alerts: (u) => one('select public.mfg_alerts($1) r', [u.branch]).then(x => x.r),
    consolidated: () => one('select public.mfg_consolidated() r', []).then(x => x.r),
    reportList: () => one('select public.mfg_report_list() r', []).then(x => x.r),
    report: (u, name, f, t) => one('select public.mfg_report($1,$2,$3::date,$4::date) r', [u.branch, name, f, t]).then(x => x.r),
    async audit(e) { await pool.query('insert into public.mfg_audit(actor, role, branch_id, action, entity, entity_id, detail, ok) values ($1,$2,$3,$4,$5,$6,$7,$8)', [e.actor, e.role, e.branch, e.action, e.entity || null, e.entityId || null, e.detail || {}, e.ok !== false]); },
  };
}
