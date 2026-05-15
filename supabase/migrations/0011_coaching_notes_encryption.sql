-- Enable pgcrypto for symmetric encryption of coaching notes
create extension if not exists pgcrypto;

-- Change coaching_notes from text to bytea for encrypted storage
-- Existing non-null rows are encrypted with the key at migration time.
-- In production, set app.coaching_key via:
--   ALTER DATABASE postgres SET app.coaching_key = 'your-strong-secret';
-- or via Supabase dashboard → Database → Configuration → postgres.conf.
do $$
begin
  -- If the column is already bytea (re-ran migration), skip
  if (select data_type from information_schema.columns
      where table_name = 'profiles' and column_name = 'coaching_notes') = 'text' then
    -- Encrypt existing notes before changing type
    update profiles
    set coaching_notes = pgp_sym_encrypt(coaching_notes, current_setting('app.coaching_key', true))::text
    where coaching_notes is not null;

    alter table profiles alter column coaching_notes type bytea
      using coaching_notes::bytea;
  end if;
end $$;

-- RPC: write encrypted coaching notes (admin only)
create or replace function public.set_coaching_notes(
  p_client_id uuid,
  p_notes     text
)
returns void
language plpgsql
security definer
as $$
begin
  -- Caller must be admin
  if not exists (select 1 from profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Not authorized';
  end if;

  update profiles
  set coaching_notes = case
    when p_notes is null or p_notes = '' then null
    else pgp_sym_encrypt(p_notes, current_setting('app.coaching_key'))
  end
  where id = p_client_id;
end;
$$;

-- RPC: read decrypted coaching notes (admin only)
create or replace function public.get_coaching_notes(p_client_id uuid)
returns text
language plpgsql
stable
security definer
as $$
declare
  v_notes bytea;
begin
  if not exists (select 1 from profiles where id = auth.uid() and role = 'admin') then
    raise exception 'Not authorized';
  end if;

  select coaching_notes into v_notes from profiles where id = p_client_id;
  if v_notes is null then return null; end if;
  return pgp_sym_decrypt(v_notes, current_setting('app.coaching_key'));
end;
$$;
