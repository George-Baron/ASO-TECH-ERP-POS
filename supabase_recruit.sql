-- ASO-TECH SERVICES: recruitment links. Candidates fill a form and upload their CV and documents from a link, with no login.
-- Run AFTER supabase_modules2.sql. Supabase dashboard -> SQL Editor -> New query -> paste everything -> Run. Safe to run again. Deletes nothing.
--
-- How it works
--  * In the ERP (HR -> Recruitment) you create a link: an application link for a job, or a final-documents link for one person.
--    The link record is stored in the ERP data (collection rlinks) with a 32-character random code.
--  * The candidate opens apply.html?t=CODE, fills the form and uploads files. Files go into a PRIVATE storage bucket called recruit,
--    inside a folder named after the code. Only admin, manager and hr can read them.
--  * The public (anon) role may only: upload into the folder of a link that is switched on, and call recruit_info and recruit_submit.

-- 1. Private bucket: 5 MB per file, documents and pictures only.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recruit', 'recruit', false, 5242880,
        array['application/pdf','image/jpeg','image/png','image/webp',
              'application/msword','application/vnd.openxmlformats-officedocument.wordprocessingml.document'])
on conflict (id) do update set public = false, file_size_limit = 5242880, allowed_mime_types = excluded.allowed_mime_types;

-- 2. Is this link code live? (on, not expired, job still open for application links)
create or replace function public.recruit_tok_ok(tok text) returns boolean
language sql stable security definer set search_path = public as $$
  select tok ~ '^[0-9a-f]{32}$' and exists (
    select 1 from public.records l
     where l.coll = 'rlinks' and l.data ->> 'tok' = tok
       and coalesce((l.data ->> 'del')::boolean, false) = false
       and coalesce((l.data ->> 'off')::boolean, false) = false
       and (coalesce(l.data ->> 'exp', '') = '' or (l.data ->> 'exp') >= to_char(now() at time zone 'Africa/Lagos', 'YYYY-MM-DD')))
$$;
revoke all on function public.recruit_tok_ok(text) from public;
grant execute on function public.recruit_tok_ok(text) to anon, authenticated;

-- 3. Storage rules.
drop policy if exists recruit_upload on storage.objects;
create policy recruit_upload on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'recruit' and public.recruit_tok_ok((storage.foldername(name))[1]));
drop policy if exists recruit_staff_read on storage.objects;
create policy recruit_staff_read on storage.objects for select to authenticated
  using (bucket_id = 'recruit' and public.my_role() in ('admin','manager','hr'));
drop policy if exists recruit_staff_delete on storage.objects;
create policy recruit_staff_delete on storage.objects for delete to authenticated
  using (bucket_id = 'recruit' and public.my_role() in ('admin','manager'));

-- 4. What the candidate page shows. Returns null when the link is off, expired, used up, or the job is closed.
create or replace function public.recruit_info(tok text) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare l record; j record; a record; n int;
begin
  if not public.recruit_tok_ok(tok) then return null; end if;
  select * into l from public.records r where r.coll = 'rlinks' and r.data ->> 'tok' = tok limit 1;
  if l.data ->> 'kind' = 'apply' then
    select * into j from public.records r where r.coll = 'jobs' and r.id = l.data ->> 'job'
       and coalesce((r.data ->> 'del')::boolean, false) = false;
    if not found or coalesce(j.data ->> 'status', 'open') <> 'open' then return null; end if;
    select count(*) into n from public.records r where r.coll = 'applicants' and r.data ->> 'linkTok' = tok;
    if coalesce((l.data ->> 'max')::int, 0) > 0 and n >= (l.data ->> 'max')::int then return null; end if;
    return jsonb_build_object('kind', 'apply', 'job', j.data ->> 'title', 'dept', j.data ->> 'dept', 'descr', j.data ->> 'descr');
  elsif l.data ->> 'kind' = 'onboard' then
    select * into a from public.records r where r.coll = 'applicants' and r.id = l.data ->> 'applicant'
       and coalesce((r.data ->> 'del')::boolean, false) = false;
    if not found or coalesce((a.data ->> 'onboardDone')::boolean, false) then return null; end if;
    select * into j from public.records r where r.coll = 'jobs' and r.id = a.data ->> 'job';
    return jsonb_build_object('kind', 'onboard', 'name', a.data ->> 'name', 'job', j.data ->> 'title',
                              'docs', coalesce(l.data -> 'docs', '[]'::jsonb));
  end if;
  return null;
end $$;
revoke all on function public.recruit_info(text) from public;
grant execute on function public.recruit_info(text) to anon, authenticated;

-- 5. Receive the form. Creates the applicant (application link) or completes the final documents (onboarding link).
create or replace function public.recruit_submit(tok text, p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare l record; j record; a record; info jsonb; f jsonb; files jsonb := '[]'::jsonb; nm text; ph text; em text; nt text; nid text; ts bigint; n int; want int; ob jsonb := '{}'::jsonb; k text;
begin
  info := public.recruit_info(tok);
  if info is null then raise exception 'This link is no longer active.'; end if;
  select * into l from public.records r where r.coll = 'rlinks' and r.data ->> 'tok' = tok limit 1;
  ts := (extract(epoch from clock_timestamp()) * 1000)::bigint;
  -- files: at most 10, must be inside this link's folder and really uploaded
  if jsonb_typeof(coalesce(p -> 'files', '[]'::jsonb)) <> 'array' or jsonb_array_length(coalesce(p -> 'files', '[]'::jsonb)) > 10 then
    raise exception 'Too many files (10 at most).'; end if;
  for f in select * from jsonb_array_elements(coalesce(p -> 'files', '[]'::jsonb)) loop
    if coalesce(f ->> 'path', '') !~ ('^' || tok || '/[A-Za-z0-9._-]{1,120}/[A-Za-z0-9._ ()-]{1,120}$')
       or not exists (select 1 from storage.objects o where o.bucket_id = 'recruit' and o.name = f ->> 'path') then
      raise exception 'A file did not upload. Please try again.'; end if;
    files := files || jsonb_build_array(jsonb_build_object('path', f ->> 'path', 'name', left(coalesce(f ->> 'name', 'file'), 120),
                'label', left(coalesce(f ->> 'label', ''), 80), 'size', coalesce((f ->> 'size')::bigint, 0)));
  end loop;
  nm := btrim(coalesce(p ->> 'name', '')); ph := btrim(coalesce(p ->> 'phone', '')); em := btrim(coalesce(p ->> 'email', '')); nt := left(btrim(coalesce(p ->> 'note', '')), 2000);
  if length(nm) < 2 or length(nm) > 120 then raise exception 'Please enter your full name.'; end if;
  if length(ph) > 30 or length(em) > 120 then raise exception 'Phone or email is too long.'; end if;
  if em <> '' and em !~ '^[^@ ]+@[^@ ]+\.[^@ ]+$' then raise exception 'Please check your email address.'; end if;

  if info ->> 'kind' = 'apply' then
    if ph = '' and em = '' then raise exception 'Please enter a phone number or an email.'; end if;
    if jsonb_array_length(files) = 0 then raise exception 'Please upload your CV.'; end if;
    select count(*) into n from public.records r where r.coll = 'applicants' and r.data ->> 'linkTok' = tok and (r.data ->> 't')::bigint > ts - 3600000;
    if n >= 40 then raise exception 'Too many applications from this link just now. Try again later.'; end if;
    select * into j from public.records r where r.coll = 'jobs' and r.id = l.data ->> 'job';
    if exists (select 1 from public.records r where r.coll = 'applicants' and r.data ->> 'job' = j.id
                  and coalesce(r.data ->> 'status', '') <> 'rejected' and coalesce((r.data ->> 'del')::boolean, false) = false
                  and ((ph <> '' and r.data ->> 'phone' = ph) or (em <> '' and lower(r.data ->> 'email') = lower(em)))) then
      raise exception 'You have already applied for this job.'; end if;
    nid := 'AP_W' || substr(md5(random()::text || clock_timestamp()::text), 1, 12);
    insert into public.records(coll, id, data, u, branch_id)
    values ('applicants', nid, jsonb_build_object('id', nid, 'job', j.id, 'name', nm, 'phone', ph, 'email', em, 'source', 'Application link',
              'note', nt, 'status', 'new', 'web', true, 'linkTok', tok, 'docs', files, 'branchId', coalesce(j.data ->> 'branchId', ''),
              'hist', jsonb_build_array(jsonb_build_object('t', ts, 'by', 'Candidate', 'txt', 'Applied online with ' || jsonb_array_length(files) || ' file(s)')),
              't', ts, 'u', ts), ts, nullif(coalesce(j.data ->> 'branchId', ''), ''));
    return jsonb_build_object('ok', true);
  else
    select * into a from public.records r where r.coll = 'applicants' and r.id = l.data ->> 'applicant';
    want := jsonb_array_length(coalesce(l.data -> 'docs', '[]'::jsonb));
    if (select count(distinct x ->> 'label') from jsonb_array_elements(files) x) < want then
      raise exception 'Please upload every document on the list.'; end if;
    foreach k in array array['dob','address','nokName','nokPhone','bank','acct'] loop
      ob := ob || jsonb_build_object(k, left(btrim(coalesce(p ->> k, '')), 200)); end loop;
    if ob ->> 'address' = '' or ob ->> 'nokName' = '' or ob ->> 'nokPhone' = '' then raise exception 'Please fill your address and next of kin.'; end if;
    ob := ob || jsonb_build_object('name', nm, 'phone', ph, 'email', em, 'files', files, 'at', ts);
    update public.records set
      data = a.data || jsonb_build_object('onboard', ob, 'onboardDone', true, 'status', 'onboarding',
               'hist', coalesce(a.data -> 'hist', '[]'::jsonb) || jsonb_build_array(jsonb_build_object('t', ts, 'by', 'Candidate', 'txt', 'Sent final documents (' || jsonb_array_length(files) || ' file(s))')),
               'u', greatest(coalesce((a.data ->> 'u')::bigint, 0) + 1, ts)),
      u = greatest(coalesce(a.u, 0) + 1, ts), updated_at = now()
     where coll = 'applicants' and id = a.id;
    return jsonb_build_object('ok', true);
  end if;
end $$;
revoke all on function public.recruit_submit(text, jsonb) from public;
grant execute on function public.recruit_submit(text, jsonb) to anon, authenticated;
