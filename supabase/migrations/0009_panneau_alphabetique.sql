-- =============================================================================
-- Tri Courrier — migration 0009 : panneau numérique OU alphabétique (G, D, M…),
-- pour un serveur déjà installé. Idempotente. Le type de colonne change sans
-- modifier aucune valeur (2 reste 2), ni version, ni numéro de séquence.
-- Colonne et logement : aucune contrainte ne dépend du panneau.
-- =============================================================================
begin;

do $$
declare
  t text;
begin
  perform pg_advisory_xact_lock(424242);
  foreach t in array array['destinataires', 'boites'] loop
    if (select data_type from information_schema.columns
        where table_schema = 'tri' and table_name = t and column_name = 'panneau') = 'integer' then
      execute format('alter table tri.%I drop constraint if exists %I', t, t || '_panneau_check');
      execute format('alter table tri.%I alter column panneau type text using panneau::text', t);
      execute format(
        'alter table tri.%I add constraint %I check (panneau is null or panneau ~ %L)',
        t, t || '_panneau_check', '^([1-9][0-9]{0,9}|[A-Z]{1,10})$'
      );
    end if;
  end loop;
end $$;

create or replace function tri.ligne(p_table text, p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare
  v jsonb;
begin
  if p_table = 'tournees' then
    select to_jsonb(t) - 'nom_normalise' into v from tri.tournees t where id = p_id;
  elsif p_table = 'rues' then
    select to_jsonb(r) into v from tri.rues r where id = p_id;
  elsif p_table = 'destinataires' then
    select to_jsonb(d) into v from tri.destinataires d where id = p_id;
  elsif p_table = 'boites' then
    select to_jsonb(b) into v from tri.boites b where id = p_id;
  else
    raise exception 'table-inconnue';
  end if;
  if v is null then
    select jsonb_build_object('id', id, 'tournee_id', tournee_id, 'seq', seq, 'supprime', true, 'definitif', true,
                              'efface', motif = 'effacement')
      into v from tri.pierres_tombales where table_nom = p_table and id = p_id;
    return v;
  end if;
  if v ->> 'supprime_le' is not null then
    return jsonb_build_object(
      'id', v -> 'id', 'tournee_id', coalesce(v -> 'tournee_id', v -> 'id'),
      'version', v -> 'version', 'seq', v -> 'seq', 'supprime', true
    );
  end if;
  -- Panneau numérique transmis comme un nombre (versions précédentes comprises).
  if v ->> 'panneau' ~ '^[0-9]+$' then
    v := jsonb_set(v, '{panneau}', to_jsonb((v ->> 'panneau')::bigint));
  end if;
  return (v - 'supprime_le') || jsonb_build_object('supprime', false);
end $$;

revoke execute on function tri.ligne(text, uuid) from public;

commit;
