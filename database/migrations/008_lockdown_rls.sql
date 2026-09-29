-- ============================================================================
-- 008: Lock down row-level security on all pace_* tables
-- ============================================================================
-- Migrations 004_support_metrics and 005_prd_docs_metrics created
-- `FOR ALL USING (true)` policies with no role restriction, which let the
-- public anon key read, modify and delete those tables. Several other tables
-- had `allow_read_all` select policies open to anon as well.
--
-- All PACE server code uses the service-role key, which bypasses RLS, so the
-- anon and authenticated roles need no access at all. This migration:
--   1. enables RLS on every public.pace_* table
--   2. drops every existing policy on those tables
-- leaving them reachable only through the service role.
--
-- Safe to re-run.
-- ============================================================================

do $$
declare
  t   record;
  pol record;
begin
  for t in
    select tablename from pg_tables
    where schemaname = 'public' and tablename like 'pace\_%'
  loop
    execute format('alter table public.%I enable row level security', t.tablename);

    for pol in
      select policyname from pg_policies
      where schemaname = 'public' and tablename = t.tablename
    loop
      execute format('drop policy %I on public.%I', pol.policyname, t.tablename);
    end loop;
  end loop;
end $$;
