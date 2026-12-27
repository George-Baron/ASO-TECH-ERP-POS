// SQL for migration 010 (serial and inspection receiving, pallets, carriers, alerts, credit notes, labels). Nothing else contains SQL.
export function makeGapsRepo(pool) {
  const q = (sql, p) => pool.query(sql, p);
  const j = async (sql, p) => (await q(sql, p)).rows[0].r;
  return {
    // inspections (goods received into quarantine)
    async inspections(branch, status) { return (await q(`select d.id, d.data->>'no' as no, d.data->>'p' as product, p.data->>'name' as pname, (d.data->>'q')::float8 as qty, d.data->>'lot' as lot, d.data->>'src' as src,
        d.data->>'status' as status, d.data->>'date' as date, d.data->>'recvBy' as received_by from public.records d left join public.records p on p.coll='products' and p.id = d.data->>'p'
        where d.coll='qcs' and d.data->>'branchId' = $1 order by d.data->>'date' desc, d.data->>'no' desc limit 300`, [branch])).rows.filter((x) => !status || x.status === status); },
    inspectDecide: (u, key, b) => j('select public.wms_inspect_decide($1,$2,$3,$4,$5,$6,$7,$8) as r', [key, u.id, u.role, u.branch, b.inspection, b.accept, b.reason || '', b.disposition || 'hold']),
    // pallets
    palletCreate: (u) => j('select public.wms_pallet_create($1,$2,$3) as r', [u.id, u.role, u.branch]),
    palletAdd: (u, id, pkg) => j('select public.wms_pallet_add($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, pkg]),
    palletRemove: (u, id, pkg) => j('select public.wms_pallet_remove($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, pkg]),
    palletClose: (u, id, w) => j('select public.wms_pallet_close($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, w == null ? null : w]),
    palletCancel: (u, id) => j('select public.wms_pallet_cancel($1,$2,$3,$4) as r', [u.id, u.role, u.branch, id]),
    async pallets(branch, status) { return (await q('select public.wms_pallet_json(id) as r from public.wms_pallet where branch_id=$1 and ($2::text is null or status=$2) order by created_at desc limit 100', [branch, status || null])).rows.map((x) => x.r); },
    async palletGet(branch, id) { const r = (await q('select public.wms_pallet_json(id) as r from public.wms_pallet where branch_id=$1 and (id=$2 or sscc=$2)', [branch, id])).rows[0]; return r ? r.r : null; },
    async palletReceived(branch, sscc) { return (await q('select r.sscc, r.product, p.data->>\'name\' as pname, r.lot, r.qty::float8 as qty, r.received_at from public.wms_receipt_pallet r left join public.records p on p.coll=\'products\' and p.id=r.product where r.branch_id=$1 and r.sscc=$2', [branch, sscc])).rows[0] || null; },
    shipmentAddPallet: (u, id, pallet) => j('select public.wms_shipment_add_pallet($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, pallet]),
    shipmentRemovePallet: (u, id, pallet) => j('select public.wms_shipment_remove_pallet($1,$2,$3,$4,$5) as r', [u.id, u.role, u.branch, id, pallet]),
    // carriers
    carriers: async () => (await q('select code, name, tracking_url, active from public.wms_carrier order by code')).rows,
    carrierSave: (u, b) => j('select public.wms_carrier_save($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, b.code, b.name, b.trackingUrl, b.active === undefined ? true : !!b.active]),
    shipmentTrack: (u, id, carrier, tracking) => j('select public.wms_shipment_track($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, id, carrier, tracking]),
    async shipmentTracking(branch, id) { return (await q('select s.no, s.carrier, s.carrier_code, s.tracking, public.wms_tracking_link(s.id) as link, s.status from public.wms_shipment s where s.id=$1 and s.branch_id=$2', [id, branch])).rows[0] || null; },
    // alerts
    alertRuleSave: (u, b) => j('select public.wms_alert_rule_save($1,$2,$3,$4,$5,$6) as r', [u.id, u.role, u.branch, b.minSeverity, b.enabled === undefined ? true : !!b.enabled, b.webhookUrl || null]),
    async alertRule(branch) { return (await q('select min_severity, enabled, webhook_url is not null as webhook_set from public.wms_alert_rule where branch_id=$1', [branch])).rows[0] || null; },
    async alerts(branch, open) { return (await q('select id, severity, title, created_at, ack_by, ack_at, delivered_at, tries, last_error from public.wms_alert where branch_id=$1 and ($2::boolean is not true or ack_at is null) order by created_at desc limit 200', [branch, !!open])).rows; },
    alertAck: (u, id) => j('select public.wms_alert_ack($1,$2,$3,$4) as r', [u.id, u.role, u.branch, id]),
    async alertCollect(branch) { return (await q('select public.wms_alert_collect($1) as n', [branch])).rows[0].n; },
    async alertsToDeliver(branch) { return (await q('select a.id, a.severity, a.title, a.created_at, a.tries, r.webhook_url from public.wms_alert a join public.wms_alert_rule r on r.branch_id = a.branch_id where a.branch_id=$1 and a.delivered_at is null and a.ack_at is null and a.tries < 5 and r.enabled and r.webhook_url is not null order by a.created_at limit 20', [branch])).rows; },
    async alertDelivered(id, err) { await q('update public.wms_alert set tries = tries + 1, delivered_at = case when $2::text is null then now() else null end, last_error = $2 where id = $1', [id, err || null]); },
    // credit notes
    async creditNotes(branch, status) { return (await q(`select c.id, c.no, c.status, c.qty::float8 as qty, c.net::float8 as net, c.tax::float8 as tax, c.total::float8 as total, c.restock, c.created_by, c.created_at, c.decided_by, c.decision_note,
        p.data->>'name' as pname, d.data->>'no' as do_no, i.data->>'no' as invoice_no, pa.data->>'name' as customer from public.wms_credit_note c left join public.records p on p.coll='products' and p.id=c.product
        left join public.records d on d.coll='dos' and d.id=c.do_id left join public.records i on i.coll='invoices' and i.id=c.invoice_id left join public.records pa on pa.coll='partners' and pa.id=c.partner_id
        where c.branch_id=$1 and ($2::text is null or c.status=$2) order by c.created_at desc limit 200`, [branch, status || null])).rows; },
    creditDecide: (u, key, b) => j('select public.wms_credit_decide($1,$2,$3,$4,$5,$6,$7) as r', [key, u.id, u.role, u.branch, b.id, b.decision, b.reason || '']),
    // labels: read-only
    async labelSource(branch, kind, id) {
      if (kind === 'location') { const r = (await q("select id, data->>'name' as name, data->>'type' as type, coalesce(nullif(data->>'barcode',''), data->>'name') as code from public.records where coll='locations' and id=$1 and branch_id=$2", [id, branch])).rows[0]; return r || null; }
      if (kind === 'product') { const r = (await q("select id, data->>'name' as name, data->>'sku' as sku, coalesce(nullif(data->>'barcode',''), nullif(data->>'sku',''), id) as code from public.records where coll='products' and id=$1", [id])).rows[0]; return r || null; }
      if (kind === 'pallet') { const r = (await q('select id, sscc, status from public.wms_pallet where branch_id=$1 and (id=$2 or sscc=$2)', [branch, id])).rows[0]; return r || null; }
      if (kind === 'package') { const r = (await q('select k.id, k.no, k.weight_kg::float8 as weight, d.data->>\'no\' as do_no from public.wms_package k left join public.records d on d.coll=\'dos\' and d.id=k.do_id where k.id=$1 and k.branch_id=$2', [id, branch])).rows[0]; return r || null; }
      return null;
    },
  };
}
