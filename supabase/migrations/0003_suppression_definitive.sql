-- =============================================================================
-- Tri Courrier — migration 0003 : mise à niveau d'un serveur DÉJÀ installé
-- avec la première version de 0001 (projet Supabase tri-courrier-v2).
--  1. Correctif « 405 » : fonctions qui écrivent (dernier accès) non STABLE.
--  2. Suppression DÉFINITIVE d'une tournée par l'administrateur.
-- Idempotente : peut être relancée sans effet de bord. Une installation neuve
-- n'en a pas besoin (0001 contient déjà tout).
-- =============================================================================

alter function public.changements_depuis(bigint, integer) volatile;
alter function public.conflits_depuis(bigint) volatile;
alter function public.corbeille(uuid) volatile;
alter function public.admin_appareils() volatile;
alter function public.admin_alertes() volatile;

alter table tri.pierres_tombales
  add column if not exists motif text not null default 'purge' check (motif in ('purge', 'effacement'));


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
  return (v - 'supprime_le') || jsonb_build_object('supprime', false);
end $$;

create or replace function tri.est_efface(p_op jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select exists (
    select 1 from tri.pierres_tombales p
    where p.motif = 'effacement' and (
      (p.table_nom = p_op ->> 'table' and p.id = tri.uuid_ou_null(p_op ->> 'id'))
      or (p.table_nom = 'tournees' and p.id = tri.uuid_ou_null(p_op -> 'valeurs' ->> 'tournee_id'))
      or (p.table_nom = 'tournees' and p.id = tri.uuid_ou_null(p_op -> 'apres' ->> 'tournee_id'))
    )
  )
$$;

create or replace function public.admin_supprimer_tournee_definitivement(p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_nom text;
  v_supprime timestamptz;
  v_n integer;
begin
  perform tri.exiger_admin();
  perform pg_advisory_xact_lock(424242);
  select nom, supprime_le into v_nom, v_supprime from tri.tournees where id = p_tournee for update;
  if not found then
    if exists (select 1 from tri.pierres_tombales where table_nom = 'tournees' and id = p_tournee and motif = 'effacement') then
      return jsonb_build_object('statut', 'deja-efface');
    end if;
    raise exception 'tournee-introuvable';
  end if;
  if v_supprime is null and (select count(*) from tri.tournees where supprime_le is null) <= 1 then
    raise exception 'derniere-tournee';
  end if;
  select count(*) into v_n from tri.destinataires where tournee_id = p_tournee and supprime_le is null;
  insert into tri.pierres_tombales (table_nom, id, tournee_id, seq, supprime_le, motif)
    select 'destinataires', id, tournee_id, 0, now(), 'effacement' from tri.destinataires where tournee_id = p_tournee
    union all select 'rues', id, tournee_id, 0, now(), 'effacement' from tri.rues where tournee_id = p_tournee
    union all select 'tournees', id, id, 0, now(), 'effacement' from tri.tournees where id = p_tournee
    on conflict (table_nom, id) do nothing;
  -- Toutes les pierres tombales de la tournée (y compris d'anciennes purges)
  -- deviennent des effacements, avec un nouveau numéro de séquence : chaque
  -- téléphone les reçoit à sa prochaine synchronisation (fiches d'abord).
  update tri.pierres_tombales p
    set motif = 'effacement', supprime_le = now(), seq = nextval('tri.seq_modifications')
    from (select table_nom, id from tri.pierres_tombales where tournee_id = p_tournee
          order by case table_nom when 'destinataires' then 0 when 'rues' then 1 else 2 end) o
    where p.table_nom = o.table_nom and p.id = o.id;
  delete from tri.destinataires where tournee_id = p_tournee;
  delete from tri.rues where tournee_id = p_tournee;
  delete from tri.tournees where id = p_tournee;
  delete from tri.conflits where tournee_id = p_tournee;
  delete from tri.suppressions where tournee_id = p_tournee;
  delete from tri.autorisations_suppression where tournee_id = p_tournee;
  return jsonb_build_object('statut', 'efface', 'nom', v_nom, 'destinataires', v_n);
end $$;

create or replace function public.appliquer_operations(p_lot jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ops jsonb := coalesce(p_lot -> 'operations', '[]'::jsonb);
  v_op jsonb;
  v_res jsonb;
  v_resultats jsonb := '[]'::jsonb;
  v_op_id uuid;
  v_admin boolean;
  v_modifications integer := 0;
begin
  perform tri.exiger_acces();
  v_admin := tri.est_admin();
  if jsonb_typeof(v_ops) <> 'array' or jsonb_array_length(v_ops) > 500 then
    raise exception 'lot-invalide';
  end if;
  perform pg_advisory_xact_lock(424242);
  -- Garde-fou de suppression massive : seules les sessions administrateur
  -- peuvent supprimer (les autres suppressions sont refusées plus bas).
  if v_admin then
    perform tri.controler_suppressions(v_ops, p_lot -> 'jetons_suppression');
  end if;

  for v_op in select * from jsonb_array_elements(v_ops) loop
    v_op_id := tri.uuid_ou_null(v_op ->> 'op_id');
    -- Opération mal formée (identifiants invalides, table inconnue) :
    -- refusée SEULE, sans bloquer le reste du lot.
    if v_op_id is null or tri.uuid_ou_null(v_op ->> 'id') is null
       or coalesce(v_op ->> 'table', '') not in ('tournees', 'rues', 'destinataires') then
      v_resultats := v_resultats || jsonb_build_array(jsonb_build_object(
        'op_id', v_op ->> 'op_id', 'statut', 'refuse', 'message', 'operation-invalide', 'ligne', null
      ));
      continue;
    end if;
    select resultat into v_res from tri.operations where op_id = v_op_id;
    if found then
      v_resultats := v_resultats || jsonb_build_array(
        v_res || jsonb_build_object('rejoue', true, 'ligne', tri.ligne(v_op ->> 'table', (v_op ->> 'id')::uuid))
      );
      continue;
    end if;
    -- Tournée SUPPRIMÉE DÉFINITIVEMENT (ou fiche lui appartenant) : opération
    -- écartée SANS conserver aucune valeur, jamais recréée (même envoyée par
    -- un téléphone resté hors connexion).
    if tri.est_efface(v_op) then
      v_res := jsonb_build_object('op_id', v_op_id, 'statut', 'efface');
      insert into tri.operations (op_id, resultat) values (v_op_id, v_res);
      v_resultats := v_resultats || jsonb_build_array(
        v_res || jsonb_build_object('ligne', tri.ligne(v_op ->> 'table', (v_op ->> 'id')::uuid))
      );
      continue;
    end if;
    -- PERMISSIONS, vérifiées au moment de l'application (même pour une
    -- opération préparée hors connexion pendant une session admin expirée
    -- depuis) : suppressions, tournées et rues réservées à l'administrateur.
    -- Le refus n'est PAS mémorisé comme définitif : l'opération pourra être
    -- renvoyée depuis une session administrateur valide.
    if not v_admin and (v_op ->> 'type' = 'supprimer' or v_op ->> 'table' in ('tournees', 'rues')) then
      insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
        values (v_op ->> 'table', (v_op ->> 'id')::uuid, tri.uuid_ou_null(v_op -> 'valeurs' ->> 'tournee_id'),
                'refus', v_op, 'admin-requis', v_op_id);
      v_resultats := v_resultats || jsonb_build_array(jsonb_build_object(
        'op_id', v_op_id, 'statut', 'refuse', 'message', 'admin-requis',
        'ligne', tri.ligne(v_op ->> 'table', (v_op ->> 'id')::uuid)
      ));
      continue;
    end if;
    begin
      v_res := tri.appliquer_operation(v_op);
    exception when others then
      -- Opération refusée (contrainte, cloisonnement…) : rien n'est appliqué
      -- pour elle, ses valeurs sont conservées dans l'historique.
      v_res := jsonb_build_object('statut', 'refuse', 'message', sqlerrm);
      insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
        values (coalesce(v_op ->> 'table', '?'), coalesce((v_op ->> 'id')::uuid, gen_random_uuid()),
                tri.uuid_ou_null(v_op -> 'valeurs' ->> 'tournee_id'), 'refus', v_op, sqlerrm, v_op_id);
    end;
    v_res := v_res || jsonb_build_object('op_id', v_op_id);
    insert into tri.operations (op_id, resultat) values (v_op_id, v_res);
    if not v_admin and v_res ->> 'statut' in ('applique', 'conflit-resolu') then
      v_modifications := v_modifications + 1;
    end if;
    v_resultats := v_resultats || jsonb_build_array(
      v_res || jsonb_build_object('ligne', tri.ligne(v_op ->> 'table', (v_op ->> 'id')::uuid))
    );
  end loop;
  if v_modifications > 0 then
    insert into tri.activite (user_id, heure, nombre)
      values (auth.uid(), date_trunc('hour', now()), v_modifications)
      on conflict (user_id, heure) do update set nombre = tri.activite.nombre + excluded.nombre;
  end if;
  return jsonb_build_object('resultats', v_resultats);
end $$;

revoke execute on function tri.est_efface(jsonb) from public;
revoke execute on function public.admin_supprimer_tournee_definitivement(uuid) from public, anon;
grant execute on function public.admin_supprimer_tournee_definitivement(uuid) to authenticated;
