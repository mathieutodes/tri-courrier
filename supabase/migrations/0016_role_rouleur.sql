-- =============================================================================
-- Tri Courrier — migration 0016 : rôle ROULEUR.
--
-- Trois rôles, décidés ICI (jamais d'après une valeur envoyée par le téléphone) :
--  * FACTEUR (inchangé) : UNE tournée d'affectation ;
--  * ROULEUR : TOUTES les tournées existantes et futures, avec EXACTEMENT les
--    droits métier d'un facteur (aucune suppression générique, aucune gestion
--    de tournée, de rue, de téléphone, de corbeille ni de fusion) ;
--  * ADMIN (inchangé) : session de 12 h ouverte par mot de passe.
-- Le rouleur n'est PAS un administrateur : son périmètre est 'rouleur', jamais
-- 'tout', et toutes les fonctions ADMIN (tri.exiger_admin) le refusent.
--
-- ADDITIVE, idempotente (rejouable), non destructive :
--  * deux colonnes nouvelles, valeur par défaut 'facteur' : tous les
--    téléphones et toutes les invitations existants gardent leurs droits ;
--  * fonctions remplacées à l'identique, plus le cas du rouleur ;
--  * nouvelles fonctions ADMIN : invitation avec rôle, changement de rôle.
-- Aucun destinataire, aucune adresse, aucun panneau, aucune boîte, aucun plan
-- et aucune tournée n'est lu ni modifié par la migration.
-- =============================================================================
begin;

alter table tri.appareils add column if not exists role text not null default 'facteur';
alter table tri.invitations add column if not exists role text not null default 'facteur';
do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'appareils_role_valide') then
    alter table tri.appareils add constraint appareils_role_valide check (role in ('facteur', 'rouleur'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'invitations_role_valide') then
    alter table tri.invitations add constraint invitations_role_valide check (role in ('facteur', 'rouleur'));
  end if;
end $$;

-- Téléphone ROULEUR autorisé (inscrit, non révoqué, actif).
create or replace function tri.est_rouleur() returns boolean
language sql stable security definer set search_path = '' as $$
  select tri.est_autorise() and exists (
    select 1 from tri.appareils a where a.user_id = auth.uid() and a.role = 'rouleur'
  )
$$;

-- Tournée d'affectation d'un FACTEUR (un rouleur n'en a pas).
create or replace function tri.tournee_affectee() returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from tri.appareils a join tri.tournees t on t.id = a.tournee_id
  where a.user_id = auth.uid() and a.role <> 'rouleur' and t.supprime_le is null and tri.est_autorise()
$$;

-- PÉRIMÈTRE d'un téléphone :
--   'tout'    : session ADMIN valide ;
--   'rouleur' : téléphone ROULEUR (toutes les tournées existantes, droits de facteur) ;
--   <uuid>    : tournée d'affectation d'un facteur, tant qu'elle existe ;
--   'aucun'   : aucune tournée -> aucune donnée.
create or replace function tri.perimetre() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when tri.est_admin() then 'tout'
    when tri.est_rouleur() then 'rouleur'
    else coalesce(tri.tournee_affectee()::text, 'aucun')
  end
$$;

-- Filtre de LECTURE d'un périmètre : NULL = toutes les tournées.
create or replace function tri.tournee_du_perimetre(p_perimetre text) returns uuid
language sql stable set search_path = '' as $$
  select case when p_perimetre in ('tout', 'rouleur') then null else tri.uuid_ou_null(p_perimetre) end
$$;

-- Une tournée est-elle dans ce périmètre (écritures, anomalies) ?
create or replace function tri.dans_perimetre(p_perimetre text, p_tournee uuid) returns boolean
language sql stable security definer set search_path = '' as $$
  select case
    when p_perimetre = 'tout' then true
    when p_tournee is null then false
    when p_perimetre = 'rouleur' then exists (
      select 1 from tri.tournees t where t.id = p_tournee and t.supprime_le is null)
    else p_tournee::text = p_perimetre
  end
$$;

-- Versions 1 et 2 de l'application : même lecture (un rouleur lit tout).
create or replace function tri.changements_ancienne_version(p_curseur bigint, p_limite integer, p_boites boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  if v_perimetre = 'aucun' then
    raise exception 'tournee-requise';
  end if;
  return tri.changements(p_curseur, p_limite, p_boites, tri.tournee_du_perimetre(v_perimetre));
end $$;

-- Version 3 : ne connaît pas le rôle rouleur. Erreur SANS verrouillage ni
-- effacement : le téléphone garde tout jusqu'à sa mise à jour automatique.
create or replace function public.changements_depuis_v3(p_curseur bigint, p_limite integer, p_perimetre text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
  v_res jsonb;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  if v_perimetre = 'rouleur' then
    raise exception 'mise-a-jour-requise';
  end if;
  v_res := jsonb_build_object(
    'perimetre', v_perimetre,
    'tournee', (select jsonb_build_object('id', id, 'nom', nom, 'cree_le', cree_le)
                from tri.tournees where id = tri.tournee_affectee())
  );
  if v_perimetre = 'aucun' or p_perimetre is distinct from v_perimetre then
    return v_res || jsonb_build_object(
      'changement_perimetre', true,
      'effacee', exists (select 1 from tri.pierres_tombales
                         where table_nom = 'tournees' and motif = 'effacement' and id = tri.uuid_ou_null(p_perimetre)),
      'changements', '[]'::jsonb, 'curseur', p_curseur, 'termine', true
    );
  end if;
  return v_res || tri.changements(p_curseur, p_limite, true, tri.tournee_du_perimetre(v_perimetre));
end $$;

-- Version 4 (+ rôle du téléphone, ignoré par les versions qui ne le lisent pas).
create or replace function public.changements_depuis_v4(p_curseur bigint, p_limite integer, p_perimetre text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
  v_res jsonb;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  v_res := jsonb_build_object(
    'perimetre', v_perimetre,
    'role', (select role from tri.appareils where user_id = auth.uid()),
    'tournee', (select jsonb_build_object('id', id, 'nom', nom, 'cree_le', cree_le)
                from tri.tournees where id = tri.tournee_affectee())
  );
  if v_perimetre = 'aucun' or p_perimetre is distinct from v_perimetre then
    return v_res || jsonb_build_object(
      'changement_perimetre', true,
      -- Ancienne tournée EFFACÉE définitivement : rien ne doit en rester.
      'effacee', exists (select 1 from tri.pierres_tombales
                         where table_nom = 'tournees' and motif = 'effacement' and id = tri.uuid_ou_null(p_perimetre)),
      'changements', '[]'::jsonb, 'curseur', p_curseur, 'termine', true
    );
  end if;
  return v_res || tri.changements(p_curseur, p_limite, true, tri.tournee_du_perimetre(v_perimetre), true);
end $$;

-- Écritures : périmètre du rouleur (voir tri.dans_perimetre). Fonction
-- identique à la migration 0014, sauf la règle de visibilité.
create or replace function public.appliquer_operations(p_lot jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ops jsonb := coalesce(p_lot -> 'operations', '[]'::jsonb);
  v_op jsonb;
  v_res jsonb;
  v_resultats jsonb := '[]'::jsonb;
  v_op_id uuid;
  v_admin boolean;
  v_perimetre text;
  v_tournee uuid;
  v_visible boolean;
  v_retrait boolean;
  v_fusion boolean;
  v_creation_rue boolean;
  v_modifications integer := 0;
begin
  perform tri.exiger_acces();
  if jsonb_typeof(v_ops) <> 'array' or jsonb_array_length(v_ops) > 500 then
    raise exception 'lot-invalide';
  end if;
  perform pg_advisory_xact_lock(424242);
  -- Périmètre lu APRÈS le verrou : une réaffectation s'applique immédiatement.
  v_perimetre := tri.perimetre();
  v_admin := v_perimetre = 'tout';
  if v_perimetre = 'aucun' then
    -- Lot entier refusé sans rien enregistrer : le téléphone le conserve.
    raise exception 'tournee-requise';
  end if;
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
       or coalesce(v_op ->> 'table', '') not in ('tournees', 'rues', 'destinataires', 'boites', 'plan_colonnes') then
      v_resultats := v_resultats || jsonb_build_array(jsonb_build_object(
        'op_id', v_op ->> 'op_id', 'statut', 'refuse', 'message', 'operation-invalide', 'ligne', null
      ));
      continue;
    end if;
    -- Tournée RÉELLE de la fiche ; à défaut (création), celle annoncée.
    v_tournee := coalesce(
      tri.tournee_reelle(v_op ->> 'table', (v_op ->> 'id')::uuid),
      case when v_op ->> 'type' = 'creer' and v_op ->> 'table' <> 'tournees'
           then tri.uuid_ou_null(v_op -> 'valeurs' ->> 'tournee_id') end
    );
    -- ROULEUR : toute tournée EXISTANTE (non supprimée), avec les droits d'un
    -- facteur ; jamais une tournée en corbeille ni une tournée inconnue.
    v_visible := v_admin or tri.dans_perimetre(v_perimetre, v_tournee);
    select resultat into v_res from tri.operations where op_id = v_op_id;
    if found then
      if not v_visible then
        -- Déjà traitée avant un changement de tournée : rien n'est révélé.
        v_resultats := v_resultats || jsonb_build_array(jsonb_build_object(
          'op_id', v_op_id, 'statut', 'refuse', 'message', 'tournee-non-autorisee', 'rejoue', true, 'ligne', null
        ));
        continue;
      end if;
      if not v_admin then
        v_res := v_res - 'conflits';
      end if;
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
        v_res || jsonb_build_object('ligne', case when v_visible then tri.ligne(v_op ->> 'table', (v_op ->> 'id')::uuid) end)
      );
      continue;
    end if;
    -- ISOLATION : un facteur n'agit que dans SA tournée (un rouleur, dans une
    -- tournée existante). Rien n'est appliqué
    -- ni révélé ; sa saisie est conservée UNE fois pour l'administrateur
    -- (aucune perte silencieuse après une réaffectation).
    if not v_visible then
      if not exists (select 1 from tri.conflits where op_id = v_op_id and message = 'tournee-non-autorisee') then
        insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
          values (v_op ->> 'table', (v_op ->> 'id')::uuid, v_tournee, 'refus', v_op, 'tournee-non-autorisee', v_op_id);
      end if;
      v_resultats := v_resultats || jsonb_build_array(jsonb_build_object(
        'op_id', v_op_id, 'statut', 'refuse', 'message', 'tournee-non-autorisee', 'ligne', null
      ));
      continue;
    end if;
    -- PERMISSIONS, vérifiées au moment de l'application (même pour une
    -- opération préparée hors connexion pendant une session admin expirée
    -- depuis) : suppressions, tournées et rues réservées à l'administrateur.
    -- Le refus n'est PAS mémorisé comme définitif : l'opération pourra être
    -- renvoyée depuis une session administrateur valide.
    -- Exception volontaire : RETRAIT d'un occupant de SA boîte par un
    -- facteur (contrôle d'adresse), plafonné et journalisé.
    v_retrait := not v_admin and tri.retrait_autorise(v_op);
    -- Seconde exception : FUSION de deux boîtes de SA tournée (aucun
    -- destinataire supprimé ; contrôles dans tri.appliquer_operation).
    v_fusion := v_op ->> 'type' = 'supprimer' and v_op ->> 'table' = 'boites'
      and tri.uuid_ou_null(v_op ->> 'fusion_vers') is not null;
    -- Troisième exception (AJOUT RAPIDE) : CRÉATION d'une rue dans SA
    -- tournée (visibilité vérifiée plus haut). Renommage et suppression des
    -- rues restent réservés à l'administrateur.
    v_creation_rue := v_op ->> 'type' = 'creer' and v_op ->> 'table' = 'rues';
    if not v_admin and not v_retrait and not v_fusion and not v_creation_rue
       and (v_op ->> 'type' = 'supprimer' or v_op ->> 'table' in ('tournees', 'rues')) then
      insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
        values (v_op ->> 'table', (v_op ->> 'id')::uuid, v_tournee, 'refus', v_op, 'admin-requis', v_op_id);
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
                v_tournee, 'refus', v_op, sqlerrm, v_op_id);
    end;
    v_res := v_res || jsonb_build_object('op_id', v_op_id);
    insert into tri.operations (op_id, resultat) values (v_op_id, v_res);
    if v_retrait and v_res ->> 'statut' = 'applique' then
      insert into tri.journal_retraits (user_id, destinataire_id, boite_id, tournee_id)
        values (auth.uid(), (v_op ->> 'id')::uuid, tri.uuid_ou_null(v_op ->> 'retrait_boite'),
                (select tournee_id from tri.destinataires where id = (v_op ->> 'id')::uuid));
    end if;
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

create or replace function public.conflits_depuis(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  return coalesce((
    select jsonb_agg(to_jsonb(c) order by c.id) from (
      select * from tri.conflits
      where id > coalesce(p_id, 0) and tri.dans_perimetre(v_perimetre, tournee_id)
      order by id limit 500
    ) c
  ), '[]'::jsonb);
end $$;

create or replace function public.conflits_presents(p_ids bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  return coalesce((
    select jsonb_agg(c.id) from tri.conflits c
    where c.id = any(p_ids) and tri.dans_perimetre(v_perimetre, c.tournee_id)
  ), '[]'::jsonb);
end $$;

-- -----------------------------------------------------------------------------
-- INSCRIPTION : le rôle vient de l'INVITATION créée par l'administrateur,
-- jamais du téléphone. Même lien, mêmes protections, même durée de validité.
-- -----------------------------------------------------------------------------
create or replace function public.inscrire_appareil(p_jeton text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg tri.config := tri.config();
  v_invitation tri.invitations;
begin
  if v_uid is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  if (select count(*) from tri.tentatives
      where user_id = v_uid and type = 'inscription' and le > now() - v_cfg.fenetre_echecs) >= v_cfg.max_echecs_appareil then
    return jsonb_build_object('ok', false, 'raison', 'trop-de-tentatives');
  end if;
  if (select count(*) from tri.tentatives
      where type = 'inscription' and le > now() - v_cfg.fenetre_echecs_global) >= v_cfg.max_echecs_global then
    return jsonb_build_object('ok', false, 'raison', 'verrouillage-temporaire');
  end if;
  select * into v_invitation from tri.invitations
    where p_jeton is not null and length(p_jeton) <= 200
      and jeton_hash = encode(extensions.digest(p_jeton, 'sha256'), 'hex')
    for update;
  if v_invitation.jeton_hash is null or v_invitation.utilise_le is not null or v_invitation.expire_le <= now() then
    insert into tri.tentatives (user_id, type) values (v_uid, 'inscription');
    return jsonb_build_object('ok', false, 'raison', 'lien-invalide');
  end if;
  update tri.invitations set utilise_le = now(), utilise_par = v_uid where jeton_hash = v_invitation.jeton_hash;
  insert into tri.appareils (user_id, libelle, generation, role)
    values (v_uid, v_invitation.libelle, v_cfg.generation, v_invitation.role)
    on conflict (user_id) do update set
      libelle = coalesce(excluded.libelle, tri.appareils.libelle), generation = excluded.generation,
      autorise_le = now(), dernier_acces = now(), revoque_le = null, role = excluded.role;
  delete from tri.tentatives where user_id = v_uid and type = 'inscription';
  return jsonb_build_object('ok', true);
end $$;

-- Rôle d'une invitation VALIDE (non consommée), ou NULL.
create or replace function tri.role_invitation(p_jeton text) returns text
language sql stable security definer set search_path = '' as $$
  select role from tri.invitations
  where p_jeton is not null and length(p_jeton) <= 200
    and jeton_hash = encode(extensions.digest(p_jeton, 'sha256'), 'hex')
    and utilise_le is null and expire_le > now()
$$;

-- Tournées proposées et RÔLE de l'invitation (non consommée). Un rouleur
-- n'a aucune tournée à choisir.
create or replace function public.tournees_pour_inscription(p_jeton text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_blocage text;
  v_role text;
begin
  if auth.uid() is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  v_blocage := tri.blocage_inscription();
  if v_blocage is not null then
    return jsonb_build_object('ok', false, 'raison', v_blocage);
  end if;
  v_role := tri.role_invitation(p_jeton);
  if v_role is null then
    insert into tri.tentatives (user_id, type) values (auth.uid(), 'inscription');
    return jsonb_build_object('ok', false, 'raison', 'lien-invalide');
  end if;
  return jsonb_build_object('ok', true, 'role', v_role, 'tournees', tri.liste_tournees());
end $$;

-- Inscription ET affectation, en UNE transaction. Invitation FACTEUR : la
-- tournée est obligatoire (si elle n'existe plus, l'invitation n'est pas
-- consommée). Invitation ROULEUR : aucune tournée (valeur envoyée ignorée).
create or replace function public.inscrire_appareil_tournee(p_jeton text, p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_res jsonb;
  v_rouleur boolean;
begin
  if auth.uid() is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  v_rouleur := coalesce(tri.role_invitation(p_jeton) = 'rouleur', false);
  if not v_rouleur then
    perform 1 from tri.tournees where id = p_tournee and supprime_le is null for share;
    if not found then
      return jsonb_build_object('ok', false, 'raison', 'tournee-invalide');
    end if;
  end if;
  v_res := public.inscrire_appareil(p_jeton);
  if (v_res ->> 'ok')::boolean and not v_rouleur then
    update tri.appareils set tournee_id = p_tournee where user_id = auth.uid();
  end if;
  return v_res;
end $$;

-- Choix unique de la tournée d'un FACTEUR ; jamais pour un rouleur.
create or replace function public.tournees_a_choisir() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_acces();
  if tri.est_rouleur() or tri.tournee_affectee() is not null then
    return jsonb_build_object('ok', false, 'raison', 'deja-affecte');
  end if;
  return jsonb_build_object('ok', true, 'tournees', tri.liste_tournees());
end $$;

create or replace function public.choisir_tournee(p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_acces();
  perform 1 from tri.appareils where user_id = auth.uid() for update;
  if tri.est_rouleur() or tri.tournee_affectee() is not null then
    return jsonb_build_object('ok', false, 'raison', 'deja-affecte');
  end if;
  perform 1 from tri.tournees where id = p_tournee and supprime_le is null for share;
  if not found then
    return jsonb_build_object('ok', false, 'raison', 'tournee-invalide');
  end if;
  update tri.appareils set tournee_id = p_tournee where user_id = auth.uid();
  return jsonb_build_object('ok', true);
end $$;

-- -----------------------------------------------------------------------------
-- ADMINISTRATION des rôles (session ADMIN vérifiée ICI).
-- -----------------------------------------------------------------------------
create or replace function public.admin_creer_invitation_role(p_libelle text, p_role text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_jeton text := encode(extensions.gen_random_bytes(24), 'hex');
  v_expire timestamptz := now() + (tri.config()).duree_invitation;
begin
  perform tri.exiger_admin();
  if p_role is null or p_role not in ('facteur', 'rouleur') then
    raise exception 'role-invalide';
  end if;
  insert into tri.invitations (jeton_hash, libelle, expire_le, role)
    values (encode(extensions.digest(v_jeton, 'sha256'), 'hex'), nullif(btrim(p_libelle), ''), v_expire, p_role);
  return jsonb_build_object('jeton', v_jeton, 'expire_le', v_expire, 'role', p_role);
end $$;

-- Changement de rôle SANS réinscription : nom, inscription et session
-- conservés ; effet immédiat (même verrou que les écritures). FACTEUR : une
-- tournée existante est obligatoire. Aucune donnée de tournée n'est modifiée.
create or replace function public.admin_definir_role(p_user_id uuid, p_role text, p_tournee uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  perform pg_advisory_xact_lock(424242);
  if p_role is null or p_role not in ('facteur', 'rouleur') then
    raise exception 'role-invalide';
  end if;
  if p_role = 'facteur' and not exists (select 1 from tri.tournees where id = p_tournee and supprime_le is null) then
    raise exception 'tournee-introuvable';
  end if;
  if p_role = 'rouleur' then
    update tri.appareils set role = 'rouleur' where user_id = p_user_id;
  else
    update tri.appareils set role = 'facteur', tournee_id = p_tournee where user_id = p_user_id;
  end if;
  if not found then
    raise exception 'appareil-introuvable';
  end if;
end $$;

create or replace function public.admin_appareils() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'user_id', a.user_id, 'libelle', a.libelle, 'autorise_le', a.autorise_le,
      'dernier_acces', a.dernier_acces, 'admin', coalesce(a.admin_jusqua > now(), false),
      'revoque', a.revoque_le is not null or a.generation <> c.generation,
      'actuel', a.user_id = auth.uid(),
      'inactif', a.dernier_acces <= now() - c.duree_inactivite_max,
      'role', a.role,
      'tournee_id', a.tournee_id, 'tournee_nom', t.nom,
      'tournee_supprimee', a.tournee_id is not null and t.id is null
    ) order by a.autorise_le)
    from tri.appareils a cross join tri.config c
    left join tri.tournees t on t.id = a.tournee_id and t.supprime_le is null
  ), '[]'::jsonb);
end $$;

-- Droits : fonctions internes inaccessibles aux clients ; fonctions publiques
-- réservées au rôle `authenticated`.
revoke execute on all functions in schema tri from public;
do $$
declare
  f text;
begin
  foreach f in array array[
    'public.inscrire_appareil(text)',
    'public.tournees_pour_inscription(text)',
    'public.inscrire_appareil_tournee(text, uuid)',
    'public.tournees_a_choisir()',
    'public.choisir_tournee(uuid)',
    'public.changements_depuis_v3(bigint, integer, text)',
    'public.changements_depuis_v4(bigint, integer, text)',
    'public.appliquer_operations(jsonb)',
    'public.conflits_depuis(bigint)',
    'public.conflits_presents(bigint[])',
    'public.admin_appareils()',
    'public.admin_creer_invitation_role(text, text)',
    'public.admin_definir_role(uuid, text, uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
