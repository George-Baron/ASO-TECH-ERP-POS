-- ASO-TECH Manufacturing, migration 001: engineering foundation.  Additive and safe to re-run.  Run AFTER the WMS files 001-009.
-- Adds: plants, work centres, machines, product manufacturing profiles, engineering changes (ECR/ECO),
-- versioned bills of materials and routings with maker-checker approval and locked history,
-- BOM explosion / where-used / compare / cost roll-up, machine availability, and import of the existing simple BOMs as version 1.
-- Nothing here changes the existing screens or the old 'boms' and 'mos' records.  Browsers get nothing on mfg_ objects.
-- Rollback: supabase_mfg_001_engineering_down.sql

create table if not exists public.mfg_schema_version(
  version int primary key, name text not null, applied_at timestamptz not null default now());

create table if not exists public.mfg_audit(
  id bigserial primary key, at timestamptz not null default now(),
  actor text, role text, branch_id text, action text not null, entity text, entity_id text,
  detail jsonb not null default '{}'::jsonb, ok boolean not null default true);
create index if not exists mfg_audit_entity_idx on public.mfg_audit(entity, entity_id);

create table if not exists public.mfg_plant(
  id text primary key, branch_id text not null, code text not null, name text not null, active boolean not null default true,
  unique(branch_id, code));
create table if not exists public.mfg_workcentre(
  id text primary key, branch_id text not null, plant_id text references public.mfg_plant(id),
  code text not null, name text not null, kind text not null default 'machine' check (kind in ('machine','manual','assembly','packing','inspection','outside')),
  capacity_h_day numeric not null default 8 check (capacity_h_day > 0 and capacity_h_day <= 24),
  cost_h numeric not null default 0 check (cost_h >= 0), efficiency numeric not null default 100 check (efficiency > 0 and efficiency <= 150),
  active boolean not null default true, unique(branch_id, code));
create table if not exists public.mfg_machine(
  id text primary key, branch_id text not null, workcentre_id text not null references public.mfg_workcentre(id),
  code text not null, name text not null,
  status text not null default 'available' check (status in ('available','maintenance','down','restricted')),
  restriction text, active boolean not null default true, unique(branch_id, code));

create table if not exists public.mfg_product(
  product_id text primary key, branch_id text not null,
  kind text not null default 'finished' check (kind in ('raw','component','intermediate','semi','finished','coproduct','byproduct')),
  lifecycle text not null default 'draft' check (lifecycle in ('draft','active','obsolete')),
  uom text not null default 'each', weight_kg numeric check (weight_kg is null or weight_kg >= 0), volume_l numeric check (volume_l is null or volume_l >= 0),
  dims text, instructions text, revision int not null default 1, updated_at timestamptz not null default now());

create table if not exists public.mfg_change(
  id text primary key, no text not null unique, branch_id text not null, product_id text not null, kind text not null check (kind in ('ECR','ECO')),
  reason text not null, patch jsonb not null default '{}'::jsonb,
  status text not null default 'draft' check (status in ('draft','submitted','approved','rejected','implemented')),
  maker text not null, checker text, comment text, created_at timestamptz not null default now(), decided_at timestamptz, implemented_at timestamptz);

create table if not exists public.mfg_bom(
  id text primary key, branch_id text not null, no text not null unique, product_id text not null, name text not null,
  phantom boolean not null default false, legacy_id text unique, created_by text, created_at timestamptz not null default now());
create table if not exists public.mfg_bom_ver(
  id text primary key, bom_id text not null references public.mfg_bom(id), ver int not null,
  status text not null default 'draft' check (status in ('draft','submitted','approved','superseded','rejected')),
  out_qty numeric not null default 1 check (out_qty > 0), yield_pct numeric not null default 100 check (yield_pct > 0 and yield_pct <= 100),
  scrap_pct numeric not null default 0 check (scrap_pct >= 0 and scrap_pct < 100),
  labour numeric not null default 0 check (labour >= 0), overhead numeric not null default 0 check (overhead >= 0),
  eff_from date, eff_to date, maker text not null, checker text, comment text, imported boolean not null default false,
  created_at timestamptz not null default now(), submitted_at timestamptz, decided_at timestamptz,
  unique(bom_id, ver), check (eff_to is null or eff_from is null or eff_to >= eff_from));
create table if not exists public.mfg_bom_line(
  id text primary key, ver_id text not null references public.mfg_bom_ver(id), seq int not null, component text not null,
  qty numeric not null check (qty > 0), loss_pct numeric not null default 0 check (loss_pct >= 0 and loss_pct < 100),
  alt_group text, alt_priority int not null default 1 check (alt_priority >= 1));
create table if not exists public.mfg_bom_out(
  id text primary key, ver_id text not null references public.mfg_bom_ver(id), product_id text not null,
  qty numeric not null check (qty > 0), kind text not null check (kind in ('coproduct','byproduct')), cost_share_pct numeric not null default 0 check (cost_share_pct >= 0 and cost_share_pct <= 100));

create table if not exists public.mfg_routing(
  id text primary key, branch_id text not null, no text not null unique, product_id text not null, name text not null, created_by text, created_at timestamptz not null default now());
create table if not exists public.mfg_routing_ver(
  id text primary key, routing_id text not null references public.mfg_routing(id), ver int not null,
  status text not null default 'draft' check (status in ('draft','submitted','approved','superseded','rejected')),
  eff_from date, eff_to date, maker text not null, checker text, comment text,
  created_at timestamptz not null default now(), submitted_at timestamptz, decided_at timestamptz,
  unique(routing_id, ver), check (eff_to is null or eff_from is null or eff_to >= eff_from));
create table if not exists public.mfg_op(
  id text primary key, ver_id text not null references public.mfg_routing_ver(id), seq int not null, name text not null,
  workcentre_id text not null references public.mfg_workcentre(id), alt_workcentre_id text references public.mfg_workcentre(id),
  setup_min numeric not null default 0 check (setup_min >= 0), run_min numeric not null default 0 check (run_min >= 0),
  wait_min numeric not null default 0 check (wait_min >= 0), transfer_min numeric not null default 0 check (transfer_min >= 0),
  labour_count int not null default 1 check (labour_count >= 0), skills text, tooling text, inspection boolean not null default false, par_group text,
  unique(ver_id, seq));

create index if not exists mfg_bom_product_idx on public.mfg_bom(product_id);
create index if not exists mfg_bom_line_ver_idx on public.mfg_bom_line(ver_id);
create index if not exists mfg_bom_line_comp_idx on public.mfg_bom_line(component);
create index if not exists mfg_op_ver_idx on public.mfg_op(ver_id);

-- ---------- history locks: approved / superseded / rejected / submitted content cannot be edited or deleted ----------
create or replace function public.mfg_lock_ver() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if tg_op = 'DELETE' then
    if old.status <> 'draft' then raise exception 'MFG_LOCKED: version % is % and cannot be deleted', old.ver, old.status; end if;
    return old;
  end if;
  if old.status <> 'draft' and current_setting('mfg.sys', true) is distinct from '1' then
    raise exception 'MFG_LOCKED: version % is % and cannot be changed. Create a new version instead.', old.ver, old.status;
  end if;
  return new;
end $$;
create or replace function public.mfg_lock_child() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_ver text; v_status text;
begin
  v_ver := case when tg_op = 'DELETE' then (to_jsonb(old)->>'ver_id') else (to_jsonb(new)->>'ver_id') end;
  if tg_table_name in ('mfg_op') then select status into v_status from mfg_routing_ver where id = v_ver;
  else select status into v_status from mfg_bom_ver where id = v_ver; end if;
  if v_status is not null and v_status <> 'draft' then raise exception 'MFG_LOCKED: this version is % and its lines cannot be changed', v_status; end if;
  return case when tg_op = 'DELETE' then old else new end;
end $$;
drop trigger if exists mfg_bom_ver_lock on public.mfg_bom_ver;
create trigger mfg_bom_ver_lock before update or delete on public.mfg_bom_ver for each row execute function public.mfg_lock_ver();
drop trigger if exists mfg_routing_ver_lock on public.mfg_routing_ver;
create trigger mfg_routing_ver_lock before update or delete on public.mfg_routing_ver for each row execute function public.mfg_lock_ver();
drop trigger if exists mfg_bom_line_lock on public.mfg_bom_line;
create trigger mfg_bom_line_lock before insert or update or delete on public.mfg_bom_line for each row execute function public.mfg_lock_child();
drop trigger if exists mfg_bom_out_lock on public.mfg_bom_out;
create trigger mfg_bom_out_lock before insert or update or delete on public.mfg_bom_out for each row execute function public.mfg_lock_child();
drop trigger if exists mfg_op_lock on public.mfg_op;
create trigger mfg_op_lock before insert or update or delete on public.mfg_op for each row execute function public.mfg_lock_child();
-- Audit rows and approved engineering changes are never rewritten.
create or replace function public.mfg_no_rewrite() returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
begin raise exception 'MFG_LOCKED: audit history cannot be changed or deleted'; end $$;
drop trigger if exists mfg_audit_lock on public.mfg_audit;
create trigger mfg_audit_lock before update or delete on public.mfg_audit for each row execute function public.mfg_no_rewrite();

-- ---------- helpers ----------
create or replace function public.mfg_log(p_actor text, p_role text, p_branch text, p_action text, p_entity text, p_id text, p_detail jsonb) returns void
language sql security definer set search_path = public, pg_temp as $$
  insert into mfg_audit(actor, role, branch_id, action, entity, entity_id, detail) values (p_actor, p_role, p_branch, p_action, p_entity, p_id, coalesce(p_detail, '{}'::jsonb)) $$;

create or replace function public.mfg_new_id(p_prefix text) returns text language sql volatile set search_path = public, pg_temp as $$
  select p_prefix || replace(gen_random_uuid()::text, '-', '') $$;

create or replace function public.mfg_code(p_branch text, p_kind text) returns text language plpgsql security definer set search_path = public, pg_temp as $$
begin return p_kind || '-' || coalesce(wms_branch_code(p_branch), p_branch) || '-' || lpad(wms_next('MFG-' || p_kind || '-' || p_branch)::text, 4, '0'); end $$;

create or replace function public.mfg_product_ok(p_product text) returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists(select 1 from records where coll = 'products' and id = p_product) $$;

-- ---------- master data: plant, work centre, machine ----------
create or replace function public.mfg_master_save(p_actor text, p_role text, p_branch text, p_kind text, p_id text, p_d jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := p_id; r jsonb;
begin
  if btrim(coalesce(p_d->>'code','')) = '' or btrim(coalesce(p_d->>'name','')) = '' or length(p_d->>'code') > 20 or length(p_d->>'name') > 80 then
    raise exception 'MFG_BAD_INPUT: a code (up to 20 characters) and a name (up to 80 characters) are required'; end if;
  begin
    if p_kind = 'plant' then
      if v_id is null then v_id := mfg_new_id('PL'); insert into mfg_plant(id, branch_id, code, name, active) values (v_id, p_branch, btrim(p_d->>'code'), btrim(p_d->>'name'), coalesce((p_d->>'active')::boolean, true));
      else update mfg_plant set code = btrim(p_d->>'code'), name = btrim(p_d->>'name'), active = coalesce((p_d->>'active')::boolean, active) where id = v_id and branch_id = p_branch;
        if not found then raise exception 'MFG_NOT_FOUND: plant not found'; end if; end if;
      select to_jsonb(x) into r from mfg_plant x where id = v_id;
    elsif p_kind = 'workcentre' then
      if p_d->>'plant_id' is not null and not exists(select 1 from mfg_plant where id = p_d->>'plant_id' and branch_id = p_branch) then raise exception 'MFG_NOT_FOUND: plant not found'; end if;
      if v_id is null then v_id := mfg_new_id('WC');
        insert into mfg_workcentre(id, branch_id, plant_id, code, name, kind, capacity_h_day, cost_h, efficiency, active)
        values (v_id, p_branch, p_d->>'plant_id', btrim(p_d->>'code'), btrim(p_d->>'name'), coalesce(p_d->>'kind','machine'), coalesce((p_d->>'capacity_h_day')::numeric, 8), coalesce((p_d->>'cost_h')::numeric, 0), coalesce((p_d->>'efficiency')::numeric, 100), coalesce((p_d->>'active')::boolean, true));
      else update mfg_workcentre set plant_id = p_d->>'plant_id', code = btrim(p_d->>'code'), name = btrim(p_d->>'name'), kind = coalesce(p_d->>'kind', kind),
          capacity_h_day = coalesce((p_d->>'capacity_h_day')::numeric, capacity_h_day), cost_h = coalesce((p_d->>'cost_h')::numeric, cost_h),
          efficiency = coalesce((p_d->>'efficiency')::numeric, efficiency), active = coalesce((p_d->>'active')::boolean, active) where id = v_id and branch_id = p_branch;
        if not found then raise exception 'MFG_NOT_FOUND: work centre not found'; end if; end if;
      select to_jsonb(x) into r from mfg_workcentre x where id = v_id;
    elsif p_kind = 'machine' then
      if not exists(select 1 from mfg_workcentre where id = p_d->>'workcentre_id' and branch_id = p_branch) then raise exception 'MFG_NOT_FOUND: work centre not found'; end if;
      if v_id is null then v_id := mfg_new_id('MC');
        insert into mfg_machine(id, branch_id, workcentre_id, code, name, status, restriction, active)
        values (v_id, p_branch, p_d->>'workcentre_id', btrim(p_d->>'code'), btrim(p_d->>'name'), coalesce(p_d->>'status','available'), nullif(p_d->>'restriction',''), coalesce((p_d->>'active')::boolean, true));
      else update mfg_machine set workcentre_id = p_d->>'workcentre_id', code = btrim(p_d->>'code'), name = btrim(p_d->>'name'), status = coalesce(p_d->>'status', status),
          restriction = nullif(p_d->>'restriction',''), active = coalesce((p_d->>'active')::boolean, active) where id = v_id and branch_id = p_branch;
        if not found then raise exception 'MFG_NOT_FOUND: machine not found'; end if; end if;
      select to_jsonb(x) into r from mfg_machine x where id = v_id;
    else raise exception 'MFG_BAD_INPUT: unknown master data kind'; end if;
  exception when unique_violation then raise exception 'MFG_DUPLICATE: that code is already used';
            when check_violation then raise exception 'MFG_BAD_INPUT: a value is out of range (capacity 0-24 h, efficiency 1-150, cost not negative, status available/maintenance/down/restricted)';
            when invalid_text_representation then raise exception 'MFG_BAD_INPUT: a number or flag has the wrong format'; end;
  perform mfg_log(p_actor, p_role, p_branch, p_kind || '.save', p_kind, v_id, p_d);
  return r;
end $$;

-- Is this machine usable on a day?  Maintenance, breakdown and safety restrictions all block normal scheduling.
create or replace function public.mfg_machine_check(p_branch text, p_machine text) returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare m mfg_machine;
begin
  select * into m from mfg_machine where id = p_machine and branch_id = p_branch;
  if not found then raise exception 'MFG_NOT_FOUND: machine not found'; end if;
  return jsonb_build_object('machine', m.id, 'code', m.code, 'status', m.status, 'restriction', m.restriction,
    'available', m.active and m.status = 'available',
    'reason', case when not m.active then 'inactive' when m.status <> 'available' then m.status else null end);
end $$;

-- ---------- product manufacturing profile ----------
create or replace function public.mfg_product_save(p_actor text, p_role text, p_branch text, p_product text, p_d jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare cur mfg_product; r jsonb;
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  select * into cur from mfg_product where product_id = p_product;
  if found and cur.lifecycle <> 'draft' then
    raise exception 'MFG_CHANGE_REQUIRED: this product is % so its profile can only be changed through an approved engineering change', cur.lifecycle; end if;
  begin
    insert into mfg_product(product_id, branch_id, kind, lifecycle, uom, weight_kg, volume_l, dims, instructions)
    values (p_product, p_branch, coalesce(p_d->>'kind','finished'), 'draft', coalesce(nullif(p_d->>'uom',''),'each'), nullif(p_d->>'weight_kg','')::numeric, nullif(p_d->>'volume_l','')::numeric, nullif(p_d->>'dims',''), nullif(p_d->>'instructions',''))
    on conflict (product_id) do update set kind = coalesce(p_d->>'kind', mfg_product.kind), uom = coalesce(nullif(p_d->>'uom',''), mfg_product.uom),
      weight_kg = nullif(p_d->>'weight_kg','')::numeric, volume_l = nullif(p_d->>'volume_l','')::numeric, dims = nullif(p_d->>'dims',''), instructions = nullif(p_d->>'instructions',''), updated_at = now();
  exception when check_violation or invalid_text_representation then raise exception 'MFG_BAD_INPUT: kind, weight or volume is not valid'; end;
  select to_jsonb(x) into r from mfg_product x where product_id = p_product;
  perform mfg_log(p_actor, p_role, p_branch, 'product.save', 'product', p_product, p_d);
  return r;
end $$;

-- ---------- engineering changes (ECR / ECO) ----------
create or replace function public.mfg_change_create(p_actor text, p_role text, p_branch text, p_product text, p_kind text, p_reason text, p_patch jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('EC'); k text;
begin
  if not exists(select 1 from mfg_product where product_id = p_product) then raise exception 'MFG_NO_PRODUCT: save the product profile first'; end if;
  if p_kind not in ('ECR','ECO') then raise exception 'MFG_BAD_INPUT: kind must be ECR or ECO'; end if;
  if btrim(coalesce(p_reason,'')) = '' then raise exception 'MFG_REASON_REQUIRED: say why the change is needed'; end if;
  for k in select jsonb_object_keys(coalesce(p_patch,'{}'::jsonb)) loop
    if k not in ('kind','lifecycle','uom','weight_kg','volume_l','dims','instructions') then raise exception 'MFG_BAD_INPUT: field % cannot be changed this way', k; end if; end loop;
  insert into mfg_change(id, no, branch_id, product_id, kind, reason, patch, maker) values (v_id, mfg_code(p_branch, p_kind), p_branch, p_product, p_kind, btrim(p_reason), coalesce(p_patch,'{}'::jsonb), p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'change.create', 'change', v_id, jsonb_build_object('product', p_product, 'patch', p_patch));
  return (select to_jsonb(x) from mfg_change x where id = v_id);
end $$;

create or replace function public.mfg_change_step(p_actor text, p_role text, p_branch text, p_id text, p_step text, p_comment text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare c mfg_change;
begin
  select * into c from mfg_change where id = p_id and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: change not found'; end if;
  if p_step = 'submit' then
    if c.status <> 'draft' then raise exception 'MFG_STATE: only a draft change can be submitted'; end if;
    update mfg_change set status = 'submitted' where id = p_id;
  elsif p_step in ('approve','reject') then
    if c.status <> 'submitted' then raise exception 'MFG_STATE: only a submitted change can be decided'; end if;
    if c.maker = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who made a change cannot approve it'; end if;
    if p_step = 'reject' and btrim(coalesce(p_comment,'')) = '' then raise exception 'MFG_REASON_REQUIRED: say why it is rejected'; end if;
    update mfg_change set status = case when p_step = 'approve' then 'approved' else 'rejected' end, checker = p_actor, comment = p_comment, decided_at = now() where id = p_id;
  elsif p_step = 'implement' then
    if c.status <> 'approved' then raise exception 'MFG_STATE: only an approved change can be implemented'; end if;
    update mfg_product set
      kind = coalesce(c.patch->>'kind', kind), lifecycle = coalesce(c.patch->>'lifecycle', lifecycle), uom = coalesce(c.patch->>'uom', uom),
      weight_kg = case when c.patch ? 'weight_kg' then nullif(c.patch->>'weight_kg','')::numeric else weight_kg end,
      volume_l = case when c.patch ? 'volume_l' then nullif(c.patch->>'volume_l','')::numeric else volume_l end,
      dims = case when c.patch ? 'dims' then c.patch->>'dims' else dims end,
      instructions = case when c.patch ? 'instructions' then c.patch->>'instructions' else instructions end,
      revision = revision + 1, updated_at = now() where product_id = c.product_id;
    update mfg_change set status = 'implemented', implemented_at = now() where id = p_id;
  else raise exception 'MFG_BAD_INPUT: unknown step'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'change.' || p_step, 'change', p_id, jsonb_build_object('comment', p_comment));
  return (select to_jsonb(x) from mfg_change x where id = p_id);
end $$;

-- ---------- BOM: create, draft, save, submit, decide ----------
create or replace function public.mfg_bom_create(p_actor text, p_role text, p_branch text, p_product text, p_name text, p_phantom boolean)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('BM'); v_ver text := mfg_new_id('BV');
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  if btrim(coalesce(p_name,'')) = '' then raise exception 'MFG_BAD_INPUT: a name is required'; end if;
  insert into mfg_bom(id, branch_id, no, product_id, name, phantom, created_by) values (v_id, p_branch, mfg_code(p_branch, 'BOM'), p_product, btrim(p_name), coalesce(p_phantom, false), p_actor);
  insert into mfg_bom_ver(id, bom_id, ver, maker) values (v_ver, v_id, 1, p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'bom.create', 'bom', v_id, jsonb_build_object('product', p_product));
  return jsonb_build_object('bom', v_id, 'ver', v_ver);
end $$;

-- A new draft is always a copy of the newest approved version, so nothing is retyped.
create or replace function public.mfg_bom_draft(p_actor text, p_role text, p_branch text, p_bom text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare b mfg_bom; src mfg_bom_ver; v_ver text := mfg_new_id('BV'); n int;
begin
  select * into b from mfg_bom where id = p_bom and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: BOM not found'; end if;
  if exists(select 1 from mfg_bom_ver where bom_id = p_bom and status in ('draft','submitted')) then raise exception 'MFG_OPEN_DRAFT: this BOM already has a draft or a version waiting for approval'; end if;
  select * into src from mfg_bom_ver where bom_id = p_bom and status in ('approved','superseded') order by ver desc limit 1;
  select coalesce(max(ver),0) + 1 into n from mfg_bom_ver where bom_id = p_bom;
  insert into mfg_bom_ver(id, bom_id, ver, out_qty, yield_pct, scrap_pct, labour, overhead, maker)
    values (v_ver, p_bom, n, coalesce(src.out_qty,1), coalesce(src.yield_pct,100), coalesce(src.scrap_pct,0), coalesce(src.labour,0), coalesce(src.overhead,0), p_actor);
  if src.id is not null then
    insert into mfg_bom_line(id, ver_id, seq, component, qty, loss_pct, alt_group, alt_priority) select mfg_new_id('BL'), v_ver, seq, component, qty, loss_pct, alt_group, alt_priority from mfg_bom_line where ver_id = src.id;
    insert into mfg_bom_out(id, ver_id, product_id, qty, kind, cost_share_pct) select mfg_new_id('BO'), v_ver, product_id, qty, kind, cost_share_pct from mfg_bom_out where ver_id = src.id;
  end if;
  perform mfg_log(p_actor, p_role, p_branch, 'bom.draft', 'bom', p_bom, jsonb_build_object('ver', n, 'from', src.ver));
  return jsonb_build_object('bom', p_bom, 'ver', v_ver, 'number', n);
end $$;

-- Does any approved or pending version of component's own BOM tree contain the product again?  (cycle check)
create or replace function public.mfg_reaches(p_from text, p_target text, p_depth int) returns boolean language plpgsql stable security definer set search_path = public, pg_temp as $$
declare c text;
begin
  if p_from = p_target then return true; end if;
  if p_depth > 20 then raise exception 'MFG_TOO_DEEP: the bill of materials is more than 20 levels deep'; end if;
  for c in select distinct l.component from mfg_bom b join mfg_bom_ver v on v.bom_id = b.id and v.status in ('approved','submitted','draft')
           join mfg_bom_line l on l.ver_id = v.id where b.product_id = p_from loop
    if mfg_reaches(c, p_target, p_depth + 1) then return true; end if; end loop;
  return false;
end $$;

create or replace function public.mfg_bom_save(p_actor text, p_role text, p_branch text, p_ver text, p_head jsonb, p_lines jsonb, p_outs jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v mfg_bom_ver; b mfg_bom; l jsonb; i int := 0; seen text[] := '{}'; o jsonb;
begin
  select v2.* into v from mfg_bom_ver v2 join mfg_bom b2 on b2.id = v2.bom_id where v2.id = p_ver and b2.branch_id = p_branch for update of v2;
  if not found then raise exception 'MFG_NOT_FOUND: BOM version not found'; end if;
  select * into b from mfg_bom where id = v.bom_id;
  if v.status <> 'draft' then raise exception 'MFG_LOCKED: only a draft version can be edited'; end if;
  if v.maker <> p_actor and p_role not in ('admin','manager') then raise exception 'MFG_NOT_OWNER: this draft belongs to %', v.maker; end if;
  if jsonb_typeof(coalesce(p_lines,'[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_lines,'[]'::jsonb)) > 200 then raise exception 'MFG_BAD_LINES: lines must be a list of up to 200'; end if;
  begin
    update mfg_bom_ver set out_qty = coalesce(nullif(p_head->>'out_qty','')::numeric, out_qty), yield_pct = coalesce(nullif(p_head->>'yield_pct','')::numeric, yield_pct),
      scrap_pct = coalesce(nullif(p_head->>'scrap_pct','')::numeric, scrap_pct), labour = coalesce(nullif(p_head->>'labour','')::numeric, labour),
      overhead = coalesce(nullif(p_head->>'overhead','')::numeric, overhead),
      eff_from = case when p_head ? 'eff_from' then nullif(p_head->>'eff_from','')::date else eff_from end,
      eff_to = case when p_head ? 'eff_to' then nullif(p_head->>'eff_to','')::date else eff_to end where id = p_ver;
    delete from mfg_bom_line where ver_id = p_ver; delete from mfg_bom_out where ver_id = p_ver;
    for l in select * from jsonb_array_elements(coalesce(p_lines,'[]'::jsonb)) loop
      i := i + 1;
      if not mfg_product_ok(l->>'component') then raise exception 'MFG_NO_PRODUCT: component % does not exist', l->>'component'; end if;
      if (l->>'component') = b.product_id then raise exception 'MFG_CYCLE: a product cannot be a component of itself'; end if;
      if mfg_reaches(l->>'component', b.product_id, 0) then raise exception 'MFG_CYCLE: % already contains % further down, so adding it would loop', l->>'component', b.product_id; end if;
      if (l->>'alt_group') is null and (l->>'component') = any(seen) then raise exception 'MFG_BAD_LINES: component % is listed twice; use an alternative group if it is a substitute', l->>'component'; end if;
      seen := seen || (l->>'component');
      insert into mfg_bom_line(id, ver_id, seq, component, qty, loss_pct, alt_group, alt_priority)
        values (mfg_new_id('BL'), p_ver, coalesce(nullif(l->>'seq','')::int, i * 10), l->>'component', (l->>'qty')::numeric, coalesce(nullif(l->>'loss_pct','')::numeric, 0), nullif(l->>'alt_group',''), coalesce(nullif(l->>'alt_priority','')::int, 1));
    end loop;
    for o in select * from jsonb_array_elements(coalesce(p_outs,'[]'::jsonb)) loop
      if not mfg_product_ok(o->>'product_id') then raise exception 'MFG_NO_PRODUCT: output product % does not exist', o->>'product_id'; end if;
      insert into mfg_bom_out(id, ver_id, product_id, qty, kind, cost_share_pct) values (mfg_new_id('BO'), p_ver, o->>'product_id', (o->>'qty')::numeric, o->>'kind', coalesce(nullif(o->>'cost_share_pct','')::numeric, 0));
    end loop;
    if (select coalesce(sum(cost_share_pct),0) from mfg_bom_out where ver_id = p_ver) > 100 then raise exception 'MFG_BAD_INPUT: cost shares of co-products cannot add to more than 100%%'; end if;
  exception when check_violation then raise exception 'MFG_BAD_INPUT: a quantity, percentage or date is out of range (yield 1-100, scrap 0-99, quantities above zero)';
            when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'MFG_BAD_INPUT: a number or date has the wrong format';
            when not_null_violation then raise exception 'MFG_BAD_LINES: every line needs a component and a quantity'; end;
  perform mfg_log(p_actor, p_role, p_branch, 'bom.save', 'bom_ver', p_ver, jsonb_build_object('lines', i));
  return mfg_bom_json(p_ver);
end $$;

create or replace function public.mfg_bom_json(p_ver text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('bom', to_jsonb(b), 'ver', to_jsonb(v),
    'lines', coalesce((select jsonb_agg(to_jsonb(l) order by l.seq) from mfg_bom_line l where l.ver_id = v.id), '[]'::jsonb),
    'outs', coalesce((select jsonb_agg(to_jsonb(o)) from mfg_bom_out o where o.ver_id = v.id), '[]'::jsonb))
  from mfg_bom_ver v join mfg_bom b on b.id = v.bom_id where v.id = p_ver $$;

create or replace function public.mfg_bom_step(p_actor text, p_role text, p_branch text, p_ver text, p_step text, p_comment text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v mfg_bom_ver; b mfg_bom; n int; lim numeric;
begin
  select v2.* into v from mfg_bom_ver v2 join mfg_bom b2 on b2.id = v2.bom_id where v2.id = p_ver and b2.branch_id = p_branch for update of v2;
  if not found then raise exception 'MFG_NOT_FOUND: BOM version not found'; end if;
  select * into b from mfg_bom where id = v.bom_id;
  perform set_config('mfg.sys', '1', true);
  if p_step = 'submit' then
    if v.status <> 'draft' then raise exception 'MFG_STATE: only a draft can be submitted'; end if;
    select count(*) into n from mfg_bom_line where ver_id = p_ver;
    if n = 0 then raise exception 'MFG_EMPTY: a BOM needs at least one component line'; end if;
    update mfg_bom_ver set status = 'submitted', submitted_at = now(), eff_from = coalesce(eff_from, current_date) where id = p_ver;
  elsif p_step in ('approve','reject') then
    if v.status <> 'submitted' then raise exception 'MFG_STATE: only a submitted version can be decided'; end if;
    if v.maker = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who prepared a BOM version cannot approve it'; end if;
    if p_step = 'reject' then
      if btrim(coalesce(p_comment,'')) = '' then raise exception 'MFG_REASON_REQUIRED: say why it is rejected'; end if;
      update mfg_bom_ver set status = 'rejected', checker = p_actor, comment = p_comment, decided_at = now() where id = p_ver;
    else
      -- the new version takes over from the day it starts; earlier approved versions end the day before
      update mfg_bom_ver set eff_to = v.eff_from - 1, status = case when v.eff_from - 1 < coalesce(eff_from, v.eff_from - 1) then 'superseded' else status end
        where bom_id = v.bom_id and status = 'approved' and (eff_to is null or eff_to >= v.eff_from);
      update mfg_bom_ver set status = 'superseded' where bom_id = v.bom_id and status = 'approved' and eff_to is not null and eff_to < current_date;
      update mfg_bom_ver set status = 'approved', checker = p_actor, comment = p_comment, decided_at = now() where id = p_ver;
    end if;
  else raise exception 'MFG_BAD_INPUT: unknown step'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'bom.' || p_step, 'bom_ver', p_ver, jsonb_build_object('comment', p_comment, 'bom', v.bom_id));
  return mfg_bom_json(p_ver);
end $$;

-- Which approved version applies to a product on a date (newest effective one wins).
create or replace function public.mfg_bom_pick(p_branch text, p_product text, p_date date) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select v.id from mfg_bom b join mfg_bom_ver v on v.bom_id = b.id
   where b.product_id = p_product and b.branch_id = p_branch and v.status = 'approved'
     and coalesce(v.eff_from, date '1900-01-01') <= p_date and (v.eff_to is null or v.eff_to >= p_date)
   order by v.eff_from desc nulls last, v.ver desc limit 1 $$;

-- ---------- explosion ----------
-- Required quantity of a component = line qty x (target / output qty) x (1 + line loss) x (1 + scrap) x (100 / yield).
-- Phantom BOMs are expanded in place; sub-assemblies with their own approved BOM are expanded to raw level (flat list is leaf level).
create or replace function public.mfg_explode_rows(p_branch text, p_product text, p_qty numeric, p_date date, p_path text[], p_level int, p_parent text)
returns table(level int, parent text, product text, qty numeric, expandable boolean, phantom boolean, alt_group text, alt_priority int, primary_choice boolean)
language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_id text; v mfg_bom_ver; ph boolean; l record; need numeric; has_b text; sub_ph boolean;
begin
  if p_level > 20 then raise exception 'MFG_TOO_DEEP: the bill of materials is more than 20 levels deep'; end if;
  v_id := mfg_bom_pick(p_branch, p_product, p_date);
  if v_id is null then return; end if;
  select * into v from mfg_bom_ver where id = v_id;
  for l in select bl.*, (bl.alt_group is null or bl.alt_priority = (select min(x.alt_priority) from mfg_bom_line x where x.ver_id = bl.ver_id and x.alt_group = bl.alt_group)) as prim
           from mfg_bom_line bl where bl.ver_id = v_id order by bl.seq loop
    if l.component = any(p_path) then raise exception 'MFG_CYCLE: loop found at %', l.component; end if;
    need := l.qty * (p_qty / v.out_qty) * (1 + l.loss_pct / 100) * (1 + v.scrap_pct / 100) * (100 / v.yield_pct);
    has_b := mfg_bom_pick(p_branch, l.component, p_date);
    select b.phantom into sub_ph from mfg_bom b join mfg_bom_ver vv on vv.bom_id = b.id where vv.id = has_b;
    level := p_level; parent := p_product; product := l.component; qty := need; expandable := has_b is not null; phantom := coalesce(sub_ph, false);
    alt_group := l.alt_group; alt_priority := l.alt_priority; primary_choice := l.prim;
    return next;
    if has_b is not null and l.prim then
      return query select * from mfg_explode_rows(p_branch, l.component, need, p_date, p_path || p_product, p_level + 1, l.component);
    end if;
  end loop;
end $$;

create or replace function public.mfg_explode(p_branch text, p_product text, p_qty numeric, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare tree jsonb; flat jsonb; v_id text;
begin
  if p_qty is null or p_qty <= 0 or p_qty > 100000000 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  v_id := mfg_bom_pick(p_branch, p_product, coalesce(p_date, current_date));
  if v_id is null then raise exception 'MFG_NO_BOM: no approved bill of materials applies to this product on that date'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('level', level, 'parent', parent, 'product', product, 'qty', round(qty, 6), 'expandable', expandable, 'phantom', phantom, 'alt_group', alt_group, 'alt_priority', alt_priority, 'primary', primary_choice)), '[]'::jsonb)
    into tree from mfg_explode_rows(p_branch, p_product, p_qty, coalesce(p_date, current_date), array[]::text[], 1, p_product);
  -- flat raw-material requirement: primary leaf lines (no BOM below them), phantom items already expanded
  select coalesce(jsonb_agg(jsonb_build_object('product', product, 'qty', round(q, 6)) order by product), '[]'::jsonb) into flat
    from (select product, sum(qty) q from mfg_explode_rows(p_branch, p_product, p_qty, coalesce(p_date, current_date), array[]::text[], 1, p_product)
          where not expandable and primary_choice group by product) z;
  return jsonb_build_object('product', p_product, 'qty', p_qty, 'date', coalesce(p_date, current_date), 'ver', v_id, 'tree', tree, 'flat', flat);
end $$;

create or replace function public.mfg_where_used(p_branch text, p_product text)
returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select coalesce(jsonb_agg(jsonb_build_object('bom', b.id, 'no', b.no, 'parent', b.product_id, 'ver', v.ver, 'status', v.status, 'qty', l.qty, 'loss_pct', l.loss_pct) order by b.no, v.ver), '[]'::jsonb)
  from mfg_bom_line l join mfg_bom_ver v on v.id = l.ver_id join mfg_bom b on b.id = v.bom_id
  where l.component = p_product and b.branch_id = p_branch and v.status in ('draft','submitted','approved') $$;

create or replace function public.mfg_bom_compare(p_branch text, p_a text, p_b text)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare r jsonb;
begin
  if (select count(*) from mfg_bom_ver v join mfg_bom b on b.id = v.bom_id where v.id in (p_a, p_b) and b.branch_id = p_branch) <> 2 then raise exception 'MFG_NOT_FOUND: both versions must exist'; end if;
  select jsonb_build_object(
    'added', coalesce((select jsonb_agg(jsonb_build_object('component', b.component, 'qty', b.qty)) from mfg_bom_line b where b.ver_id = p_b and not exists(select 1 from mfg_bom_line a where a.ver_id = p_a and a.component = b.component)), '[]'::jsonb),
    'removed', coalesce((select jsonb_agg(jsonb_build_object('component', a.component, 'qty', a.qty)) from mfg_bom_line a where a.ver_id = p_a and not exists(select 1 from mfg_bom_line b where b.ver_id = p_b and b.component = a.component)), '[]'::jsonb),
    'changed', coalesce((select jsonb_agg(jsonb_build_object('component', a.component, 'from', a.qty, 'to', b.qty, 'loss_from', a.loss_pct, 'loss_to', b.loss_pct))
        from mfg_bom_line a join mfg_bom_line b on b.component = a.component and b.ver_id = p_b where a.ver_id = p_a and (a.qty <> b.qty or a.loss_pct <> b.loss_pct)), '[]'::jsonb),
    'header', (select jsonb_build_object('out_qty', jsonb_build_array(a.out_qty, b.out_qty), 'yield_pct', jsonb_build_array(a.yield_pct, b.yield_pct), 'scrap_pct', jsonb_build_array(a.scrap_pct, b.scrap_pct))
        from mfg_bom_ver a, mfg_bom_ver b where a.id = p_a and b.id = p_b)) into r;
  return r;
end $$;

-- ---------- routing ----------
create or replace function public.mfg_routing_create(p_actor text, p_role text, p_branch text, p_product text, p_name text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := mfg_new_id('RT'); v_ver text := mfg_new_id('RV');
begin
  if not mfg_product_ok(p_product) then raise exception 'MFG_NO_PRODUCT: that product does not exist'; end if;
  if btrim(coalesce(p_name,'')) = '' then raise exception 'MFG_BAD_INPUT: a name is required'; end if;
  insert into mfg_routing(id, branch_id, no, product_id, name, created_by) values (v_id, p_branch, mfg_code(p_branch, 'RTG'), p_product, btrim(p_name), p_actor);
  insert into mfg_routing_ver(id, routing_id, ver, maker) values (v_ver, v_id, 1, p_actor);
  perform mfg_log(p_actor, p_role, p_branch, 'routing.create', 'routing', v_id, jsonb_build_object('product', p_product));
  return jsonb_build_object('routing', v_id, 'ver', v_ver);
end $$;

create or replace function public.mfg_routing_json(p_ver text) returns jsonb language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('routing', to_jsonb(r), 'ver', to_jsonb(v), 'ops', coalesce((select jsonb_agg(to_jsonb(o) order by o.seq) from mfg_op o where o.ver_id = v.id), '[]'::jsonb))
  from mfg_routing_ver v join mfg_routing r on r.id = v.routing_id where v.id = p_ver $$;

create or replace function public.mfg_routing_draft(p_actor text, p_role text, p_branch text, p_routing text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare src mfg_routing_ver; v_ver text := mfg_new_id('RV'); n int;
begin
  perform 1 from mfg_routing where id = p_routing and branch_id = p_branch for update;
  if not found then raise exception 'MFG_NOT_FOUND: routing not found'; end if;
  if exists(select 1 from mfg_routing_ver where routing_id = p_routing and status in ('draft','submitted')) then raise exception 'MFG_OPEN_DRAFT: this routing already has a draft or a version waiting for approval'; end if;
  select * into src from mfg_routing_ver where routing_id = p_routing and status in ('approved','superseded') order by ver desc limit 1;
  select coalesce(max(ver),0) + 1 into n from mfg_routing_ver where routing_id = p_routing;
  insert into mfg_routing_ver(id, routing_id, ver, maker) values (v_ver, p_routing, n, p_actor);
  if src.id is not null then
    insert into mfg_op(id, ver_id, seq, name, workcentre_id, alt_workcentre_id, setup_min, run_min, wait_min, transfer_min, labour_count, skills, tooling, inspection, par_group)
      select mfg_new_id('OP'), v_ver, seq, name, workcentre_id, alt_workcentre_id, setup_min, run_min, wait_min, transfer_min, labour_count, skills, tooling, inspection, par_group from mfg_op where ver_id = src.id; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'routing.draft', 'routing', p_routing, jsonb_build_object('ver', n));
  return jsonb_build_object('routing', p_routing, 'ver', v_ver, 'number', n);
end $$;

create or replace function public.mfg_routing_save(p_actor text, p_role text, p_branch text, p_ver text, p_head jsonb, p_ops jsonb)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v mfg_routing_ver; o jsonb; i int := 0;
begin
  select v2.* into v from mfg_routing_ver v2 join mfg_routing r2 on r2.id = v2.routing_id where v2.id = p_ver and r2.branch_id = p_branch for update of v2;
  if not found then raise exception 'MFG_NOT_FOUND: routing version not found'; end if;
  if v.status <> 'draft' then raise exception 'MFG_LOCKED: only a draft version can be edited'; end if;
  if v.maker <> p_actor and p_role not in ('admin','manager') then raise exception 'MFG_NOT_OWNER: this draft belongs to %', v.maker; end if;
  if jsonb_typeof(coalesce(p_ops,'[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p_ops,'[]'::jsonb)) > 100 then raise exception 'MFG_BAD_LINES: operations must be a list of up to 100'; end if;
  begin
    update mfg_routing_ver set eff_from = case when p_head ? 'eff_from' then nullif(p_head->>'eff_from','')::date else eff_from end,
      eff_to = case when p_head ? 'eff_to' then nullif(p_head->>'eff_to','')::date else eff_to end where id = p_ver;
    delete from mfg_op where ver_id = p_ver;
    for o in select * from jsonb_array_elements(coalesce(p_ops,'[]'::jsonb)) loop
      i := i + 1;
      if not exists(select 1 from mfg_workcentre where id = o->>'workcentre_id' and branch_id = p_branch and active) then raise exception 'MFG_NOT_FOUND: work centre % is missing or inactive', o->>'workcentre_id'; end if;
      if nullif(o->>'alt_workcentre_id','') is not null and not exists(select 1 from mfg_workcentre where id = o->>'alt_workcentre_id' and branch_id = p_branch and active) then raise exception 'MFG_NOT_FOUND: alternative work centre is missing or inactive'; end if;
      insert into mfg_op(id, ver_id, seq, name, workcentre_id, alt_workcentre_id, setup_min, run_min, wait_min, transfer_min, labour_count, skills, tooling, inspection, par_group)
      values (mfg_new_id('OP'), p_ver, coalesce(nullif(o->>'seq','')::int, i * 10), btrim(o->>'name'), o->>'workcentre_id', nullif(o->>'alt_workcentre_id',''),
        coalesce(nullif(o->>'setup_min','')::numeric,0), coalesce(nullif(o->>'run_min','')::numeric,0), coalesce(nullif(o->>'wait_min','')::numeric,0), coalesce(nullif(o->>'transfer_min','')::numeric,0),
        coalesce(nullif(o->>'labour_count','')::int,1), nullif(o->>'skills',''), nullif(o->>'tooling',''), coalesce((o->>'inspection')::boolean,false), nullif(o->>'par_group',''));
    end loop;
  exception when unique_violation then raise exception 'MFG_BAD_LINES: two operations have the same sequence number';
            when check_violation then raise exception 'MFG_BAD_INPUT: times cannot be negative';
            when invalid_text_representation or datetime_field_overflow or invalid_datetime_format then raise exception 'MFG_BAD_INPUT: a number or date has the wrong format';
            when not_null_violation then raise exception 'MFG_BAD_LINES: every operation needs a name and a work centre'; end;
  perform mfg_log(p_actor, p_role, p_branch, 'routing.save', 'routing_ver', p_ver, jsonb_build_object('ops', i));
  return mfg_routing_json(p_ver);
end $$;

create or replace function public.mfg_routing_step(p_actor text, p_role text, p_branch text, p_ver text, p_step text, p_comment text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare v mfg_routing_ver; n int;
begin
  select v2.* into v from mfg_routing_ver v2 join mfg_routing r2 on r2.id = v2.routing_id where v2.id = p_ver and r2.branch_id = p_branch for update of v2;
  if not found then raise exception 'MFG_NOT_FOUND: routing version not found'; end if;
  perform set_config('mfg.sys', '1', true);
  if p_step = 'submit' then
    if v.status <> 'draft' then raise exception 'MFG_STATE: only a draft can be submitted'; end if;
    select count(*) into n from mfg_op where ver_id = p_ver;
    if n = 0 then raise exception 'MFG_EMPTY: a routing needs at least one operation'; end if;
    update mfg_routing_ver set status = 'submitted', submitted_at = now(), eff_from = coalesce(eff_from, current_date) where id = p_ver;
  elsif p_step in ('approve','reject') then
    if v.status <> 'submitted' then raise exception 'MFG_STATE: only a submitted version can be decided'; end if;
    if v.maker = p_actor then raise exception 'MFG_SELF_APPROVAL: the person who prepared a routing version cannot approve it'; end if;
    if p_step = 'reject' then
      if btrim(coalesce(p_comment,'')) = '' then raise exception 'MFG_REASON_REQUIRED: say why it is rejected'; end if;
      update mfg_routing_ver set status = 'rejected', checker = p_actor, comment = p_comment, decided_at = now() where id = p_ver;
    else
      update mfg_routing_ver set eff_to = v.eff_from - 1, status = case when v.eff_from - 1 < coalesce(eff_from, v.eff_from - 1) then 'superseded' else status end
        where routing_id = v.routing_id and status = 'approved' and (eff_to is null or eff_to >= v.eff_from);
      update mfg_routing_ver set status = 'superseded' where routing_id = v.routing_id and status = 'approved' and eff_to is not null and eff_to < current_date;
      update mfg_routing_ver set status = 'approved', checker = p_actor, comment = p_comment, decided_at = now() where id = p_ver;
    end if;
  else raise exception 'MFG_BAD_INPUT: unknown step'; end if;
  perform mfg_log(p_actor, p_role, p_branch, 'routing.' || p_step, 'routing_ver', p_ver, jsonb_build_object('comment', p_comment));
  return mfg_routing_json(p_ver);
end $$;

create or replace function public.mfg_routing_pick(p_branch text, p_product text, p_date date) returns text language sql stable security definer set search_path = public, pg_temp as $$
  select v.id from mfg_routing r join mfg_routing_ver v on v.routing_id = r.id
   where r.product_id = p_product and r.branch_id = p_branch and v.status = 'approved'
     and coalesce(v.eff_from, date '1900-01-01') <= p_date and (v.eff_to is null or v.eff_to >= p_date)
   order by v.eff_from desc nulls last, v.ver desc limit 1 $$;

-- Routing time and cost for a quantity: setup once + run per unit, scaled by work centre efficiency; wait and transfer are time only.
create or replace function public.mfg_routing_calc(p_branch text, p_product text, p_qty numeric, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare v_id text; ops jsonb; t_work numeric; t_lead numeric; cost numeric;
begin
  if p_qty is null or p_qty <= 0 then raise exception 'MFG_BAD_INPUT: quantity must be above zero'; end if;
  v_id := mfg_routing_pick(p_branch, p_product, coalesce(p_date, current_date));
  if v_id is null then raise exception 'MFG_NO_ROUTING: no approved routing applies to this product on that date'; end if;
  select jsonb_agg(jsonb_build_object('seq', o.seq, 'name', o.name, 'workcentre', w.code,
      'work_min', round((o.setup_min + o.run_min * p_qty) / (w.efficiency / 100), 2),
      'queue_min', o.wait_min + o.transfer_min,
      'cost', round(((o.setup_min + o.run_min * p_qty) / (w.efficiency / 100)) / 60 * w.cost_h, 4)) order by o.seq),
    coalesce(sum((o.setup_min + o.run_min * p_qty) / (w.efficiency / 100)), 0), coalesce(sum(o.wait_min + o.transfer_min), 0),
    coalesce(sum(((o.setup_min + o.run_min * p_qty) / (w.efficiency / 100)) / 60 * w.cost_h), 0)
    into ops, t_work, t_lead, cost
  from mfg_op o join mfg_workcentre w on w.id = o.workcentre_id where o.ver_id = v_id;
  return jsonb_build_object('product', p_product, 'qty', p_qty, 'ver', v_id, 'ops', coalesce(ops,'[]'::jsonb), 'work_min', round(t_work,2), 'queue_min', t_lead, 'lead_min', round(t_work + t_lead, 2), 'cost', round(cost, 4));
end $$;

-- Cost roll-up: materials (leaf level, at each product's recorded cost) + BOM labour/overhead + routing cost, by unit and in total.
create or replace function public.mfg_cost(p_branch text, p_product text, p_qty numeric, p_date date)
returns jsonb language plpgsql stable security definer set search_path = public, pg_temp as $$
declare ex jsonb; mat numeric := 0; items jsonb := '[]'::jsonb; v mfg_bom_ver; rt jsonb := null; route_cost numeric := 0; lab numeric; ovh numeric; f jsonb; c numeric; total numeric; missing text[] := '{}';
begin
  ex := mfg_explode(p_branch, p_product, p_qty, p_date);
  select * into v from mfg_bom_ver where id = ex->>'ver';
  for f in select * from jsonb_array_elements(ex->'flat') loop
    select coalesce((data->>'cost')::numeric, 0) into c from records where coll = 'products' and id = f->>'product';
    if c is null or c = 0 then missing := missing || (f->>'product'); end if;
    mat := mat + (f->>'qty')::numeric * coalesce(c,0);
    items := items || jsonb_build_object('product', f->>'product', 'qty', (f->>'qty')::numeric, 'unit_cost', coalesce(c,0), 'amount', round((f->>'qty')::numeric * coalesce(c,0), 4));
  end loop;
  begin rt := mfg_routing_calc(p_branch, p_product, p_qty, p_date); route_cost := (rt->>'cost')::numeric;
  exception when others then if sqlerrm not like 'MFG_NO_ROUTING%' then raise; end if; end;
  lab := v.labour * (p_qty / v.out_qty); ovh := v.overhead * (p_qty / v.out_qty);
  total := mat + lab + ovh + route_cost;
  return jsonb_build_object('product', p_product, 'qty', p_qty, 'materials', round(mat,4), 'labour', round(lab,4), 'overhead', round(ovh,4), 'routing', round(route_cost,4),
    'total', round(total,4), 'unit', round(total / p_qty, 6), 'items', items, 'no_cost_recorded', to_jsonb(missing), 'routing_detail', rt);
end $$;

-- ---------- import of the existing simple BOMs: version 1, approved, flagged imported.  Old records are not touched. ----------
create or replace function public.mfg_import_legacy(p_actor text, p_role text, p_branch text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare r record; v_id text; v_ver text; done int := 0; skipped jsonb := '[]'::jsonb; c jsonb; i int; ok boolean; cp text;
begin
  perform set_config('mfg.sys', '1', true);
  for r in select id, data from records where coll = 'boms' and coalesce(branch_id, data->>'branchId') = p_branch order by id loop
    if exists(select 1 from mfg_bom where legacy_id = r.id) then continue; end if;
    ok := mfg_product_ok(r.data->>'p') and jsonb_typeof(r.data->'comps') = 'array' and jsonb_array_length(r.data->'comps') > 0;
    if ok then for c in select * from jsonb_array_elements(r.data->'comps') loop
        if not mfg_product_ok(c->>'p') or coalesce((c->>'q')::numeric, 0) <= 0 or (c->>'p') = (r.data->>'p') then ok := false; end if; end loop; end if;
    if not ok or coalesce((r.data->>'qty')::numeric, 0) <= 0 then skipped := skipped || jsonb_build_object('legacy_id', r.id, 'no', r.data->>'no', 'why', 'product, component or quantity is missing or invalid'); continue; end if;
    v_id := mfg_new_id('BM'); v_ver := mfg_new_id('BV'); i := 0;
    insert into mfg_bom(id, branch_id, no, product_id, name, legacy_id, created_by) values (v_id, p_branch, mfg_code(p_branch, 'BOM'), r.data->>'p', coalesce(nullif(r.data->>'no',''), 'Imported BOM'), r.id, p_actor);
    insert into mfg_bom_ver(id, bom_id, ver, status, out_qty, labour, overhead, eff_from, maker, checker, imported, decided_at, comment)
      values (v_ver, v_id, 1, 'draft', (r.data->>'qty')::numeric, coalesce((r.data->>'labour')::numeric, 0), coalesce((r.data->>'overhead')::numeric, 0), current_date, 'import', 'import', true, now(), 'Imported from the earlier bill of materials ' || coalesce(r.data->>'no', r.id));
    for c in select * from jsonb_array_elements(r.data->'comps') loop i := i + 1;
      insert into mfg_bom_line(id, ver_id, seq, component, qty) values (mfg_new_id('BL'), v_ver, i * 10, c->>'p', (c->>'q')::numeric); end loop;
    update mfg_bom_ver set status = 'approved' where id = v_ver;   -- lines first, then approve (approved versions are locked)
    -- the product needs a profile so it can be used in manufacturing
    insert into mfg_product(product_id, branch_id, kind, lifecycle) values (r.data->>'p', p_branch, 'finished', 'active') on conflict do nothing;
    for cp in select distinct x->>'p' from jsonb_array_elements(r.data->'comps') x loop
      insert into mfg_product(product_id, branch_id, kind, lifecycle) values (cp, p_branch, 'raw', 'active') on conflict do nothing; end loop;
    done := done + 1;
  end loop;
  perform mfg_log(p_actor, p_role, p_branch, 'import.legacy', 'bom', null, jsonb_build_object('imported', done, 'skipped', skipped));
  return jsonb_build_object('imported', done, 'skipped', skipped);
end $$;

-- ---------- lock down ----------
alter table public.mfg_schema_version enable row level security; alter table public.mfg_audit enable row level security;
alter table public.mfg_plant enable row level security; alter table public.mfg_workcentre enable row level security; alter table public.mfg_machine enable row level security;
alter table public.mfg_product enable row level security; alter table public.mfg_change enable row level security;
alter table public.mfg_bom enable row level security; alter table public.mfg_bom_ver enable row level security; alter table public.mfg_bom_line enable row level security; alter table public.mfg_bom_out enable row level security;
alter table public.mfg_routing enable row level security; alter table public.mfg_routing_ver enable row level security; alter table public.mfg_op enable row level security;
revoke all on public.mfg_schema_version, public.mfg_audit, public.mfg_plant, public.mfg_workcentre, public.mfg_machine, public.mfg_product, public.mfg_change,
  public.mfg_bom, public.mfg_bom_ver, public.mfg_bom_line, public.mfg_bom_out, public.mfg_routing, public.mfg_routing_ver, public.mfg_op from anon, authenticated;
revoke all on sequence public.mfg_audit_id_seq from anon, authenticated;
do $$ declare f record; begin
  for f in select p.oid::regprocedure as sig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname like 'mfg\_%' loop
    execute 'revoke execute on function ' || f.sig || ' from public, anon, authenticated'; end loop; end $$;
insert into public.mfg_schema_version(version, name) values (1, 'engineering') on conflict (version) do nothing;
