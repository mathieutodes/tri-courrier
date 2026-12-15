-- =============================================================================
-- Tri Courrier — migration 0015 : FUSION DES DOUBLONS DE DESTINATAIRES (ADMIN).
-- ADDITIVE, idempotente (rejouable sans effet indésirable), non destructive :
--  * nouvelle table tri.fusions_destinataires (historique, annulation) ;
--  * nouvelles fonctions ADMIN (droit vérifié par le serveur) : fusion,
--    annulation, historique ;
--  * déclencheur sur tri.conflits : message plus précis pour une
--    modification tardive d'une fiche fusionnée (rien d'autre ne change) ;
--  * tri.purger : purge EN PLUS l'historique des fusions avec la corbeille ;
--  * tri.ligne : une fiche retirée par fusion indique la fiche conservée
--    (champ supplémentaire, ignoré par les anciennes versions).
-- Aucune donnée existante n'est lue, modifiée ou supprimée par la migration.
-- Aucune fusion n'est faite automatiquement.
-- =============================================================================
begin;

-- -----------------------------------------------------------------------------
-- FUSION DE DESTINATAIRES EN DOUBLE (ADMIN uniquement, opération serveur).
-- Une fusion = UNE transaction : la fiche conservée (identifiant existant)
-- reçoit les valeurs finales validées par l'ADMIN, PUIS les fiches
-- redondantes passent à la corbeille (jamais effacées : annulation possible
-- pendant la durée de la corbeille, 30 jours au plus). Refusée si une fiche a
-- changé depuis l'aperçu. Jamais entre deux tournées. Aucune boîte, aucun
-- plan et aucun autre occupant n'est modifié.
-- -----------------------------------------------------------------------------
create table if not exists tri.fusions_destinataires (
  id uuid primary key,
  tournee_id uuid not null references tri.tournees (id) on delete cascade,
  conserve uuid not null,
  retires uuid[] not null check (cardinality(retires) between 1 and 50),
  -- Lignes complètes AVANT la fusion (fiche conservée et fiches retirées).
  originaux jsonb not null,
  -- Ligne conservée APRÈS la fusion (détection des modifications ultérieures).
  apres jsonb not null default '{}'::jsonb,
  le timestamptz not null default now(),
  par uuid,
  annulee_le timestamptz,
  annulation jsonb
);
create index if not exists fusions_destinataires_tournee on tri.fusions_destinataires (tournee_id, le desc);
create index if not exists fusions_destinataires_retires on tri.fusions_destinataires using gin (retires);
alter table tri.fusions_destinataires enable row level security;

-- Champs d'un destinataire comparés et fusionnés (jamais id ni tournée).
create or replace function tri.champs_destinataire() returns jsonb
language sql immutable set search_path = '' as $$
  select '["nom", "prenom", "adresse", "numero_rue", "rue_id", "colonne", "panneau", "logement", "rfx",
           "reexpedition", "reexpedition_debut", "reexpedition_fin", "remarque", "boite_id"]'::jsonb
$$;

create or replace function tri.fusionner_destinataires(p jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid := tri.uuid_ou_null(p ->> 'id');
  v_conserve uuid := tri.uuid_ou_null(p ->> 'conserve');
  v_retires uuid[];
  v_tous uuid[];
  v_lignes jsonb := '{}'::jsonb;
  v_ligne tri.destinataires;
  v_avant jsonb := coalesce(p -> 'avant', '{}'::jsonb);
  v_final jsonb := p -> 'final';
  v_champs jsonb := tri.champs_destinataire();
  v_modifiees jsonb := '[]'::jsonb;
  v_tournee uuid;
  v_patch jsonb;
  v_x text;
  v_n integer := 0;
begin
  if v_id is null or v_conserve is null or jsonb_typeof(p -> 'retires') is distinct from 'array'
     or jsonb_typeof(v_final) is distinct from 'object' or jsonb_typeof(v_avant) is distinct from 'object' then
    raise exception 'fusion-invalide';
  end if;
  -- Idempotence : un renvoi (réseau coupé après validation) ne refait rien.
  if exists (select 1 from tri.fusions_destinataires where id = v_id) then
    return jsonb_build_object('id', v_id, 'statut', 'deja-applique');
  end if;
  select array_agg(distinct tri.uuid_ou_null(x)) into v_retires from jsonb_array_elements_text(p -> 'retires') x;
  if v_retires is null or array_position(v_retires, null) is not null or v_conserve = any (v_retires)
     or cardinality(v_retires) > 50 then
    raise exception 'fusion-invalide';
  end if;
  v_tous := v_conserve || v_retires;

  for v_ligne in select * from tri.destinataires where id = any (v_tous) order by id for update loop
    v_n := v_n + 1;
    v_lignes := v_lignes || jsonb_build_object(v_ligne.id::text, to_jsonb(v_ligne));
  end loop;
  if v_n <> cardinality(v_tous) then
    return jsonb_build_object('id', v_id, 'statut', 'introuvable');
  end if;
  v_tournee := (v_lignes -> v_conserve::text ->> 'tournee_id')::uuid;
  if exists (select 1 from jsonb_each(v_lignes) e where (e.value ->> 'tournee_id')::uuid <> v_tournee) then
    raise exception 'tournees-differentes';
  end if;
  if not exists (select 1 from tri.tournees where id = v_tournee and supprime_le is null) then
    raise exception 'tournee-introuvable-ou-supprimee';
  end if;

  -- Aucune fiche modifiée, supprimée ou fusionnée depuis l'aperçu.
  foreach v_x in array v_tous::text[] loop
    if v_lignes -> v_x ->> 'supprime_le' is not null or not (v_avant ? v_x)
       or tri.sous_ensemble(v_lignes -> v_x, v_champs) <> tri.sous_ensemble(
            to_jsonb(jsonb_populate_record(null::tri.destinataires, (v_lignes -> v_x) || (v_avant -> v_x))), v_champs) then
      v_modifiees := v_modifiees || to_jsonb(v_x);
    end if;
  end loop;
  if jsonb_array_length(v_modifiees) > 0 then
    return jsonb_build_object('id', v_id, 'statut', 'modifie', 'modifiees', v_modifiees);
  end if;

  -- Valeurs finales : uniquement les champs fusionnables.
  v_patch := tri.sous_ensemble(
    to_jsonb(jsonb_populate_record(null::tri.destinataires, (v_lignes -> v_conserve::text)
      || (select coalesce(jsonb_object_agg(e.key, e.value), '{}'::jsonb) from jsonb_each(v_final) e where v_champs ? e.key))),
    v_champs);
  if v_patch ->> 'boite_id' is not null and not exists (
    select 1 from tri.boites b where b.id = (v_patch ->> 'boite_id')::uuid and b.tournee_id = v_tournee and b.supprime_le is null
  ) then
    raise exception 'boite-invalide';
  end if;

  -- Historique d'abord, puis la fiche finale, puis seulement le retrait.
  insert into tri.fusions_destinataires (id, tournee_id, conserve, retires, originaux, par)
    values (v_id, v_tournee, v_conserve, v_retires, v_lignes, auth.uid());
  update tri.destinataires d set
    nom = r.nom, prenom = r.prenom, adresse = r.adresse, numero_rue = r.numero_rue, rue_id = r.rue_id,
    colonne = r.colonne, panneau = r.panneau, logement = r.logement, rfx = coalesce(r.rfx, false),
    reexpedition = coalesce(r.reexpedition, false), reexpedition_debut = r.reexpedition_debut,
    reexpedition_fin = r.reexpedition_fin, remarque = r.remarque, boite_id = r.boite_id
  from jsonb_populate_record(null::tri.destinataires, (v_lignes -> v_conserve::text) || v_patch) r
  where d.id = v_conserve;
  update tri.destinataires set supprime_le = now() where id = any (v_retires) and supprime_le is null;
  update tri.fusions_destinataires f set apres = to_jsonb(d) from tri.destinataires d
    where f.id = v_id and d.id = v_conserve;
  return jsonb_build_object('id', v_id, 'statut', 'applique', 'conserve', v_conserve, 'retires', to_jsonb(v_retires));
end $$;

-- Lot de fusions : chacune est atomique et indépendante (une fiche modifiée
-- entre-temps n'empêche pas les autres groupes).
create or replace function public.admin_fusionner_destinataires(p_fusions jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_f jsonb;
  v_r jsonb;
  v_res jsonb := '[]'::jsonb;
begin
  perform tri.exiger_admin();
  if jsonb_typeof(p_fusions) is distinct from 'array' or jsonb_array_length(p_fusions) > 200 then
    raise exception 'lot-invalide';
  end if;
  for v_f in select value from jsonb_array_elements(p_fusions) loop
    begin
      v_r := tri.fusionner_destinataires(v_f);
    exception when others then
      v_r := jsonb_build_object('id', v_f ->> 'id', 'statut', 'erreur', 'message', sqlerrm);
    end;
    v_res := v_res || jsonb_build_array(v_r);
  end loop;
  return v_res;
end $$;

-- ANNULATION (30 jours au plus, dans la limite de la corbeille). Fiches
-- retirées restaurées ; fiche conservée remise dans son état d'origine,
-- SAUF les groupes de champs modifiés depuis la fusion : jamais écrasés.
-- Sans `p_conserver_recentes`, ces modifications sont d'abord signalées.
create or replace function public.admin_annuler_fusion_destinataires(p_id uuid, p_conserver_recentes boolean)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_h tri.fusions_destinataires;
  v_cur jsonb;
  v_orig jsonb;
  v_patch jsonb := '{}'::jsonb;
  v_recents jsonb := '[]'::jsonb;
  v_groupe text;
  v_champs jsonb;
  v_jours integer := least(30, (tri.config()).corbeille_jours);
begin
  perform tri.exiger_admin();
  select * into v_h from tri.fusions_destinataires where id = p_id for update;
  if not found then
    return jsonb_build_object('statut', 'introuvable');
  end if;
  if v_h.annulee_le is not null then
    return jsonb_build_object('statut', 'deja-annulee');
  end if;
  if v_h.le < now() - make_interval(days => v_jours) then
    return jsonb_build_object('statut', 'delai-depasse');
  end if;
  perform 1 from tri.destinataires where id = any (v_h.conserve || v_h.retires) order by id for update;
  if (select count(*) from tri.destinataires where id = any (v_h.retires)) <> cardinality(v_h.retires) then
    return jsonb_build_object('statut', 'retiree-effacee');
  end if;
  select to_jsonb(d) into v_cur from tri.destinataires d where id = v_h.conserve;
  if v_cur is null or v_cur ->> 'supprime_le' is not null then
    return jsonb_build_object('statut', 'conservee-supprimee');
  end if;
  v_orig := v_h.originaux -> v_h.conserve::text;
  for v_groupe, v_champs in select key, value from jsonb_each(tri.groupes('destinataires')) loop
    if tri.sous_ensemble(v_cur, v_champs) <> tri.sous_ensemble(v_h.apres, v_champs) then
      v_recents := v_recents || to_jsonb(v_groupe);
    else
      v_patch := v_patch || tri.sous_ensemble(v_orig, v_champs);
    end if;
  end loop;
  if jsonb_array_length(v_recents) > 0 and not coalesce(p_conserver_recentes, false) then
    return jsonb_build_object('statut', 'modifie-depuis', 'groupes', v_recents);
  end if;
  -- Boîte d'origine disparue entre-temps : rattachement actuel conservé.
  if v_patch ? 'boite_id' and v_patch ->> 'boite_id' is not null and not exists (
    select 1 from tri.boites b where b.id = (v_patch ->> 'boite_id')::uuid and b.supprime_le is null
  ) then
    v_patch := v_patch - 'boite_id';
  end if;
  if v_patch <> '{}'::jsonb then
    update tri.destinataires d set
      nom = r.nom, prenom = r.prenom, adresse = r.adresse, numero_rue = r.numero_rue, rue_id = r.rue_id,
      colonne = r.colonne, panneau = r.panneau, logement = r.logement, rfx = coalesce(r.rfx, false),
      reexpedition = coalesce(r.reexpedition, false), reexpedition_debut = r.reexpedition_debut,
      reexpedition_fin = r.reexpedition_fin, remarque = r.remarque, boite_id = r.boite_id
    from jsonb_populate_record(null::tri.destinataires, v_cur || v_patch) r
    where d.id = v_h.conserve;
  end if;
  update tri.destinataires set supprime_le = null where id = any (v_h.retires) and supprime_le is not null;
  update tri.fusions_destinataires
    set annulee_le = now(), annulation = jsonb_build_object('par', auth.uid(), 'groupes_conserves', v_recents)
    where id = p_id;
  return jsonb_build_object('statut', 'annulee', 'groupes_conserves', v_recents);
end $$;

-- Historique des fusions (30 derniers jours), d'une tournée ou de toutes.
create or replace function public.admin_fusions_destinataires(p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_jours integer := least(30, (tri.config()).corbeille_jours);
begin
  perform tri.exiger_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'id', f.id, 'tournee_id', f.tournee_id, 'le', f.le, 'conserve', f.conserve, 'retires', to_jsonb(f.retires),
      'originaux', f.originaux, 'apres', f.apres, 'annulee_le', f.annulee_le,
      'annulable', f.annulee_le is null and f.le >= now() - make_interval(days => v_jours)
    ) order by f.le desc)
    from tri.fusions_destinataires f
    where (p_tournee is null or f.tournee_id = p_tournee)
      and f.le >= now() - make_interval(days => greatest(v_jours, (tri.config()).corbeille_jours))
  ), '[]'::jsonb);
end $$;

-- Modification hors connexion arrivée APRÈS une fusion sur une fiche
-- retirée : déjà refusée et conservée dans les anomalies (jamais appliquée,
-- jamais de fiche recréée) ; le message désigne la fiche conservée.
create or replace function tri.conflit_fusion() returns trigger
language plpgsql security definer set search_path = '' as $$
declare
  v_nom text;
begin
  if new.table_nom = 'destinataires' and new.type = 'modification-sur-supprime' then
    select btrim(coalesce(d.nom, '') || ' ' || coalesce(d.prenom, '')) into v_nom
    from tri.fusions_destinataires f left join tri.destinataires d on d.id = f.conserve
    where new.enregistrement_id = any (f.retires) and f.annulee_le is null
    order by f.le desc limit 1;
    if found then
      new.message := 'Fiche fusionnée dans « ' || coalesce(nullif(v_nom, ''), 'la fiche conservée')
        || ' » : modification non appliquée, valeurs conservées ici.';
    end if;
  end if;
  return new;
end $$;
drop trigger if exists conflits_fusion on tri.conflits;
create trigger conflits_fusion before insert on tri.conflits
  for each row execute function tri.conflit_fusion();

-- Lecture d'une ligne : identique, plus l'indication « fusionne_dans » pour
-- une fiche retirée par une fusion (champ ignoré par les anciennes versions).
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
  elsif p_table = 'plan_colonnes' then
    select to_jsonb(p) into v from tri.plan_colonnes p where id = p_id;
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
    -- Fiche retirée par une FUSION de doublons : la fiche conservée est
    -- indiquée (message d'anomalie précis ; ignoré par les anciennes versions).
    return jsonb_build_object(
      'id', v -> 'id', 'tournee_id', coalesce(v -> 'tournee_id', v -> 'id'),
      'version', v -> 'version', 'seq', v -> 'seq', 'supprime', true
    ) || case when p_table = 'destinataires' then coalesce((
      select jsonb_build_object('fusionne_dans', f.conserve) from tri.fusions_destinataires f
      where p_id = any (f.retires) and f.annulee_le is null order by f.le desc limit 1
    ), '{}'::jsonb) else '{}'::jsonb end;
  end if;
  -- Panneau entier SANS zéro initial transmis comme un nombre (anciennes
  -- versions) ; tout autre texte (« 02 », « G1 », « Gauche ») tel quel.
  if v ->> 'panneau' ~ '^[1-9][0-9]{0,14}$' then
    v := jsonb_set(v, '{panneau}', to_jsonb((v ->> 'panneau')::bigint));
  end if;
  return (v - 'supprime_le') || jsonb_build_object('supprime', false);
end $$;

create or replace function tri.purger() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg tri.config := tri.config();
  v_limite timestamptz := now() - make_interval(days => v_cfg.corbeille_jours);
  v_d integer;
  v_r integer;
  v_t integer;
begin
  perform pg_advisory_xact_lock(424242);
  insert into tri.pierres_tombales (table_nom, id, tournee_id, seq, supprime_le)
    select 'destinataires', id, tournee_id, seq, supprime_le from tri.destinataires
    where supprime_le < v_limite on conflict do nothing;
  delete from tri.destinataires where supprime_le < v_limite;
  get diagnostics v_d = row_count;
  insert into tri.pierres_tombales (table_nom, id, tournee_id, seq, supprime_le)
    select 'boites', b.id, b.tournee_id, b.seq, b.supprime_le from tri.boites b
    where b.supprime_le < v_limite on conflict do nothing;
  delete from tri.boites where supprime_le < v_limite;
  insert into tri.pierres_tombales (table_nom, id, tournee_id, seq, supprime_le)
    select 'plan_colonnes', p.id, p.tournee_id, p.seq, p.supprime_le from tri.plan_colonnes p
    where p.supprime_le < v_limite on conflict do nothing;
  delete from tri.plan_colonnes where supprime_le < v_limite;
  insert into tri.pierres_tombales (table_nom, id, tournee_id, seq, supprime_le)
    select 'rues', r.id, r.tournee_id, r.seq, r.supprime_le from tri.rues r
    where r.supprime_le < v_limite and not exists (select 1 from tri.destinataires d where d.rue_id = r.id)
    on conflict do nothing;
  delete from tri.rues r where r.supprime_le < v_limite and not exists (select 1 from tri.destinataires d where d.rue_id = r.id);
  get diagnostics v_r = row_count;
  insert into tri.pierres_tombales (table_nom, id, tournee_id, seq, supprime_le)
    select 'tournees', t.id, t.id, t.seq, t.supprime_le from tri.tournees t
    where t.supprime_le < v_limite
      and not exists (select 1 from tri.rues r where r.tournee_id = t.id)
      and not exists (select 1 from tri.destinataires d where d.tournee_id = t.id)
      and not exists (select 1 from tri.boites b where b.tournee_id = t.id)
      and not exists (select 1 from tri.plan_colonnes p where p.tournee_id = t.id)
    on conflict do nothing;
  delete from tri.tournees t where t.supprime_le < v_limite
    and not exists (select 1 from tri.rues r where r.tournee_id = t.id)
    and not exists (select 1 from tri.destinataires d where d.tournee_id = t.id)
    and not exists (select 1 from tri.boites b where b.tournee_id = t.id)
    and not exists (select 1 from tri.plan_colonnes p where p.tournee_id = t.id);
  get diagnostics v_t = row_count;
  delete from tri.conflits where le < v_limite;
  -- Historique des fusions : conservé tant que l'annulation reste possible.
  delete from tri.fusions_destinataires where le < v_limite;
  delete from tri.operations where recu_le < v_limite;
  delete from tri.suppressions where le < now() - v_cfg.fenetre_suppressions * 2;
  delete from tri.autorisations_suppression where expire_le < now() - interval '1 day';
  delete from tri.tentatives where le < now() - interval '1 day';
  delete from tri.journal_retraits where le < v_limite;
  delete from tri.invitations where expire_le < now() - interval '1 day';
  delete from tri.activite where heure < now() - interval '7 days';
  delete from tri.appareils a using tri.config c where a.generation <> c.generation;
  return jsonb_build_object('destinataires', v_d, 'rues', v_r, 'tournees', v_t);
end $$;

revoke execute on function tri.champs_destinataire() from public;
revoke execute on function tri.fusionner_destinataires(jsonb) from public;
revoke execute on function tri.conflit_fusion() from public;
revoke all on tri.fusions_destinataires from public;
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.admin_fusionner_destinataires(jsonb)',
    'public.admin_annuler_fusion_destinataires(uuid, boolean)',
    'public.admin_fusions_destinataires(uuid)'
  ] loop
    execute format('revoke execute on function %s from public', f);
    if exists (select 1 from pg_roles where rolname = 'anon') then
      execute format('revoke execute on function %s from anon', f);
      execute 'revoke all on tri.fusions_destinataires from anon, authenticated';
      execute 'revoke execute on function tri.fusionner_destinataires(jsonb) from anon, authenticated';
      execute 'revoke execute on function tri.champs_destinataire() from anon, authenticated';
      execute 'revoke execute on function tri.conflit_fusion() from anon, authenticated';
    end if;
    if exists (select 1 from pg_roles where rolname = 'authenticated') then
      execute format('grant execute on function %s to authenticated', f);
    end if;
  end loop;
end $$;

commit;
