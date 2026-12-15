-- MercuReal POS cloud sync — secure setup
-- Run this once: Supabase dashboard -> SQL Editor -> paste -> Run
--
-- Security model:
--   * The pos_sync table is NOT directly accessible to the anon role.
--     Row-level security is on and there are no anon policies, so the
--     public anon key cannot read, insert, or update rows directly.
--   * All access goes through two SECURITY DEFINER functions that verify
--     the shop PIN against a bcrypt hash inside the database before
--     reading or writing. PINs are never stored in plaintext.
--   * A wrong PIN returns nothing / raises, and reveals nothing about
--     whether the shop exists.
--
-- If you previously ran the old setup (policies with `using (true)` and a
-- plaintext `pin` column), this script migrates it: existing PINs are
-- hashed, the plaintext column is dropped, and the open policies are removed.

create extension if not exists pgcrypto with schema extensions;

create table if not exists pos_sync (
  shop_id text primary key,
  pin_hash text,
  data jsonb not null,
  saved_at timestamptz not null default now()
);

-- Migrate legacy plaintext pins to bcrypt hashes, then drop the column.
alter table pos_sync add column if not exists pin_hash text;
do $$
begin
  if exists (
    select 1 from information_schema.columns
    where table_name = 'pos_sync' and column_name = 'pin'
  ) then
    update pos_sync
       set pin_hash = crypt(pin, gen_salt('bf'))
     where pin_hash is null and pin is not null;
    alter table pos_sync drop column pin;
  end if;
end $$;

alter table pos_sync enable row level security;

-- Remove the old open policies if present. No new anon policies are
-- created: direct table access for anon stays denied.
drop policy if exists "anon write own shop" on pos_sync;
drop policy if exists "anon upsert" on pos_sync;
drop policy if exists "anon read" on pos_sync;

revoke all on table pos_sync from anon;
revoke all on table pos_sync from authenticated;

-- Push: creates the shop on first push (recording the PIN hash), and on
-- later pushes only overwrites when the PIN matches the stored hash.
create or replace function public.pos_sync_push(p_shop_id text, p_pin text, p_data jsonb)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  existing_hash text;
begin
  if p_shop_id is null or length(trim(p_shop_id)) = 0 then
    raise exception 'shop id required';
  end if;
  if p_pin is null or length(p_pin) < 4 then
    raise exception 'pin must be at least 4 characters';
  end if;

  select pin_hash into existing_hash from pos_sync where shop_id = p_shop_id;

  if existing_hash is null then
    insert into pos_sync (shop_id, pin_hash, data, saved_at)
    values (p_shop_id, crypt(p_pin, gen_salt('bf')), p_data, now());
  elsif existing_hash = crypt(p_pin, existing_hash) then
    update pos_sync
       set data = p_data, saved_at = now()
     where shop_id = p_shop_id;
  else
    raise exception 'invalid shop id or pin';
  end if;
end;
$$;

-- Pull: returns the snapshot only when the PIN matches.
create or replace function public.pos_sync_pull(p_shop_id text, p_pin text)
returns table (data jsonb, saved_at timestamptz)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  existing_hash text;
begin
  select pin_hash into existing_hash from pos_sync where shop_id = p_shop_id;

  if existing_hash is null or existing_hash <> crypt(p_pin, existing_hash) then
    raise exception 'invalid shop id or pin';
  end if;

  return query
    select s.data, s.saved_at from pos_sync s where s.shop_id = p_shop_id;
end;
$$;

revoke all on function public.pos_sync_push(text, text, jsonb) from public;
revoke all on function public.pos_sync_pull(text, text) from public;
grant execute on function public.pos_sync_push(text, text, jsonb) to anon;
grant execute on function public.pos_sync_pull(text, text) to anon;
