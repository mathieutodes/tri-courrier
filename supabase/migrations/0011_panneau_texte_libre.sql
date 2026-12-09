-- =============================================================================
-- Tri Courrier — migration 0011 : PANNEAU EN TEXTE LIBRE (1, G, G1, Gauche,
-- « Côté cour »…), toujours facultatif. Idempotente. Aucune valeur existante
-- n'est modifiée ni réinterprétée. Seules protections techniques conservées :
-- 1 à 50 caractères, aucun caractère de contrôle.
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
      execute format('alter table tri.%I alter column panneau type text using panneau::text', t);
    end if;
    execute format('alter table tri.%I drop constraint if exists %I', t, t || '_panneau_check');
    execute format(
      'alter table tri.%I add constraint %I check (panneau is null or (char_length(panneau) between 1 and 50 and panneau !~ %L))',
      t, t || '_panneau_check', '[[:cntrl:]]'
    );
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
  -- Panneau entier SANS zéro initial transmis comme un nombre (anciennes
  -- versions) ; tout autre texte (« 02 », « G1 », « Gauche ») tel quel.
  if v ->> 'panneau' ~ '^[1-9][0-9]{0,14}$' then
    v := jsonb_set(v, '{panneau}', to_jsonb((v ->> 'panneau')::bigint));
  end if;
  return (v - 'supprime_le') || jsonb_build_object('supprime', false);
end $$;

revoke execute on function tri.ligne(text, uuid) from public;

commit;
