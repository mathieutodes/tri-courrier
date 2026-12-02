-- =============================================================================
-- Tri Courrier — migration 0008 : fusion de boîtes aux lettres, pour un serveur
-- déjà installé. Idempotente : UNE table ajoutée (vide), trois fonctions
-- remplacées (mêmes droits). Aucune donnée ni aucun appareil modifié.
-- =============================================================================
begin;

-- Boîtes FUSIONNÉES (contrôle d'adresse) : la boîte `source`, retirée, est
-- remplacée par `cible`. Identifiants seulement ; toute saisie tardive visant
-- la source est dirigée vers la cible (jamais de boîte recréée ni d'occupant
-- perdu). Toujours un seul saut (voir tri.appliquer_operation).
create table if not exists tri.fusions (
  source uuid primary key,
  cible uuid not null,
  tournee_id uuid not null references tri.tournees (id) on delete cascade,
  le timestamptz not null default now(),
  check (source <> cible)
);
alter table tri.fusions enable row level security;
revoke all on tri.fusions from public, anon, authenticated;

create or replace function tri.verifier_boite() returns trigger
language plpgsql set search_path = '' as $$
declare
  v_cible tri.boites;
begin
  if new.boite_id is not null then
    select b.* into v_cible from tri.fusions f join tri.boites b on b.id = f.cible
      where f.source = new.boite_id and f.tournee_id = new.tournee_id;
    if found then
      new.boite_id := v_cible.id;
      new.panneau := v_cible.panneau;
      new.colonne := v_cible.colonne;
      new.logement := v_cible.logement;
    end if;
  end if;
  if new.boite_id is not null and exists (
    select 1 from tri.boites b where b.id = new.boite_id and b.tournee_id <> new.tournee_id
  ) then
    raise exception 'boite-hors-tournee';
  end if;
  return new;
end $$;

create or replace function tri.appliquer_operation(p_op jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_table text := p_op ->> 'table';
  v_type text := p_op ->> 'type';
  v_id uuid := (p_op ->> 'id')::uuid;
  v_op_id uuid := (p_op ->> 'op_id')::uuid;
  v_actuel jsonb;
  v_groupes jsonb := tri.groupes(v_table);
  v_apres jsonb := coalesce(p_op -> 'apres', '{}'::jsonb);
  v_avant jsonb := coalesce(p_op -> 'avant', '{}'::jsonb);
  v_valeurs jsonb := coalesce(p_op -> 'valeurs', '{}'::jsonb);
  v_patch jsonb := '{}'::jsonb;
  v_conflits jsonb := '[]'::jsonb;
  v_groupe text;
  v_champs jsonb;
  v_cur jsonb;
  v_av jsonb;
  v_ap jsonb;
  v_tournee uuid;
  v_cible uuid;
  v_maintenant timestamptz := now();
begin
  if v_groupes is null or v_type not in ('creer', 'modifier', 'supprimer') or v_id is null or v_op_id is null then
    raise exception 'operation-invalide';
  end if;

  if v_table = 'tournees' then
    select to_jsonb(t) into v_actuel from tri.tournees t where id = v_id for update;
  elsif v_table = 'rues' then
    select to_jsonb(r) into v_actuel from tri.rues r where id = v_id for update;
  elsif v_table = 'boites' then
    select to_jsonb(b) into v_actuel from tri.boites b where id = v_id for update;
  else
    select to_jsonb(d) into v_actuel from tri.destinataires d where id = v_id for update;
  end if;
  v_tournee := coalesce((v_actuel ->> 'tournee_id')::uuid, (v_valeurs ->> 'tournee_id')::uuid, v_id);

  -- ---- Création (idempotente ; jamais de réapparition) ----
  if v_type = 'creer' then
    if exists (select 1 from tri.pierres_tombales where table_nom = v_table and id = v_id) then
      raise exception 'supprime-definitivement';
    end if;
    if v_actuel is not null then
      if v_actuel ->> 'supprime_le' is not null then
        insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
          values (v_table, v_id, v_tournee, 'modification-sur-supprime', v_valeurs, 'Création d’une fiche déjà supprimée', v_op_id);
        return jsonb_build_object('statut', 'refuse-supprime');
      end if;
      return jsonb_build_object('statut', 'deja-applique');
    end if;
    if v_table <> 'tournees' and not exists (
      select 1 from tri.tournees where id = (v_valeurs ->> 'tournee_id')::uuid and supprime_le is null
    ) then
      raise exception 'tournee-introuvable-ou-supprimee';
    end if;
    if v_table = 'tournees' then
      insert into tri.tournees (id, nom, nom_normalise, seq) values (v_id, v_valeurs ->> 'nom', '', 0);
    elsif v_table = 'rues' then
      insert into tri.rues (id, tournee_id, nom, seq)
        values (v_id, (v_valeurs ->> 'tournee_id')::uuid, v_valeurs ->> 'nom', 0);
    elsif v_table = 'boites' then
      insert into tri.boites (
        id, tournee_id, adresse, numero_rue, rue_id, panneau, colonne, logement, etat, verifie_le, signature,
        controle_complet_le, nb_ajoutes, nb_modifies, nb_retires, seq
      )
      select v_id, b.tournee_id, b.adresse, b.numero_rue, b.rue_id, b.panneau, b.colonne, b.logement,
             coalesce(b.etat, 'a-verifier'), b.verifie_le, b.signature, b.controle_complet_le,
             coalesce(b.nb_ajoutes, 0), coalesce(b.nb_modifies, 0), coalesce(b.nb_retires, 0), 0
      from jsonb_populate_record(null::tri.boites, v_valeurs) b;
    else
      insert into tri.destinataires (
        id, tournee_id, nom, prenom, adresse, numero_rue, rue_id, colonne, panneau, logement,
        reexpedition, reexpedition_debut, reexpedition_fin, remarque, boite_id, seq
      )
      select v_id, r.tournee_id, r.nom, r.prenom, r.adresse, r.numero_rue, r.rue_id, r.colonne, r.panneau,
             r.logement, coalesce(r.reexpedition, false), r.reexpedition_debut, r.reexpedition_fin, r.remarque,
             r.boite_id, 0
      from jsonb_populate_record(null::tri.destinataires, v_valeurs) r;
    end if;
    return jsonb_build_object('statut', 'applique');
  end if;

  -- ---- Suppression (logique, cascade pour une tournée) ----
  if v_type = 'supprimer' then
    if v_actuel is null then
      if exists (select 1 from tri.pierres_tombales where table_nom = v_table and id = v_id) then
        return jsonb_build_object('statut', 'deja-applique');
      end if;
      raise exception 'introuvable';
    end if;
    if v_actuel ->> 'supprime_le' is not null then
      return jsonb_build_object('statut', 'deja-applique');
    end if;
    if v_table = 'tournees' then
      update tri.destinataires set supprime_le = v_maintenant where tournee_id = v_id and supprime_le is null;
      update tri.boites set supprime_le = v_maintenant where tournee_id = v_id and supprime_le is null;
      update tri.rues set supprime_le = v_maintenant where tournee_id = v_id and supprime_le is null;
      update tri.tournees set supprime_le = v_maintenant where id = v_id;
    elsif v_table = 'rues' then
      update tri.rues set supprime_le = v_maintenant where id = v_id;
    elsif v_table = 'boites' then
      if p_op ->> 'fusion_vers' is not null then
        -- FUSION : tous les occupants passent dans la boîte conservée, même
        -- ceux que le téléphone ne connaissait pas encore.
        v_cible := tri.uuid_ou_null(p_op ->> 'fusion_vers');
        v_cible := coalesce((select cible from tri.fusions where source = v_cible), v_cible);
        if v_cible = v_id then
          -- Fusion inverse déjà faite ailleurs : CETTE boîte est la conservée.
          return jsonb_build_object('statut', 'deja-applique');
        end if;
        if not exists (
          select 1 from tri.boites b
          where b.id = v_cible and b.tournee_id = v_tournee and b.supprime_le is null
            and tri.normaliser(normalize(b.adresse, NFC)) = tri.normaliser(normalize(v_actuel ->> 'adresse', NFC))
        ) then
          raise exception 'fusion-impossible';
        end if;
        update tri.fusions set cible = v_cible where cible = v_id;
        insert into tri.fusions (source, cible, tournee_id) values (v_id, v_cible, v_tournee)
          on conflict (source) do update set cible = excluded.cible, le = now();
        -- Boîte et emplacement remplacés par le déclencheur tri.verifier_boite.
        update tri.destinataires set boite_id = v_id where boite_id = v_id and supprime_le is null;
      end if;
      update tri.boites set supprime_le = v_maintenant where id = v_id;
    else
      update tri.destinataires set supprime_le = v_maintenant where id = v_id;
    end if;
    return jsonb_build_object('statut', 'applique');
  end if;

  -- ---- Modification : fusion par groupe de champs ----
  if v_actuel is null then
    raise exception 'introuvable';
  end if;
  if v_actuel ->> 'supprime_le' is not null then
    -- La suppression gagne : la modification n'est pas appliquée, mais ses
    -- valeurs sont conservées dans l'historique (aucune perte silencieuse).
    insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
      values (v_table, v_id, v_tournee, 'modification-sur-supprime', v_apres, 'Modification d’une fiche supprimée entre-temps', v_op_id);
    return jsonb_build_object('statut', 'refuse-supprime');
  end if;
  if v_apres ? 'tournee_id' and (v_apres ->> 'tournee_id')::uuid is distinct from v_tournee then
    raise exception 'changement-de-tournee-interdit';
  end if;

  for v_groupe, v_champs in select key, value from jsonb_each(v_groupes) loop
    continue when not exists (select 1 from jsonb_array_elements_text(v_champs) c where v_apres ? c);
    v_cur := tri.sous_ensemble(v_actuel, v_champs);
    -- Valeurs normalisées par le type réel des colonnes (ex. dates).
    if v_table = 'destinataires' then
      v_ap := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.destinataires, v_actuel || v_apres)), v_champs);
      v_av := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.destinataires, v_actuel || v_avant)), v_champs);
    elsif v_table = 'boites' then
      v_ap := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.boites, v_actuel || v_apres)), v_champs);
      v_av := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.boites, v_actuel || v_avant)), v_champs);
    else
      v_ap := tri.sous_ensemble(v_actuel || v_apres, v_champs);
      v_av := tri.sous_ensemble(v_actuel || v_avant, v_champs);
    end if;
    continue when v_cur = v_ap;            -- déjà la bonne valeur
    if v_cur <> v_av then
      -- Même groupe modifié des deux côtés : règle déterministe, la dernière
      -- modification REÇUE PAR LE SERVEUR gagne ; l'autre est conservée.
      insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, groupe, valeur_retenue, valeur_ecartee, op_id)
        values (v_table, v_id, v_tournee, 'meme-champ', v_groupe, v_ap, v_cur, v_op_id);
      v_conflits := v_conflits || jsonb_build_array(jsonb_build_object('groupe', v_groupe, 'retenue', v_ap, 'ecartee', v_cur));
    end if;
    v_patch := v_patch || v_ap;
  end loop;

  if v_patch <> '{}'::jsonb then
    if v_table = 'tournees' then
      update tri.tournees set nom = v_patch ->> 'nom' where id = v_id;
    elsif v_table = 'rues' then
      update tri.rues set nom = v_patch ->> 'nom' where id = v_id;
    elsif v_table = 'boites' then
      update tri.boites b set
        adresse = r.adresse, numero_rue = r.numero_rue, rue_id = r.rue_id, panneau = r.panneau,
        colonne = r.colonne, logement = r.logement, etat = r.etat, verifie_le = r.verifie_le,
        signature = r.signature, controle_complet_le = r.controle_complet_le, nb_ajoutes = r.nb_ajoutes,
        nb_modifies = r.nb_modifies, nb_retires = r.nb_retires
      from jsonb_populate_record(null::tri.boites, v_actuel || v_patch) r
      where b.id = v_id;
    else
      update tri.destinataires d set
        nom = r.nom, prenom = r.prenom, adresse = r.adresse, numero_rue = r.numero_rue, rue_id = r.rue_id,
        colonne = r.colonne, panneau = r.panneau, logement = r.logement, reexpedition = r.reexpedition,
        reexpedition_debut = r.reexpedition_debut, reexpedition_fin = r.reexpedition_fin, remarque = r.remarque,
        boite_id = r.boite_id
      from jsonb_populate_record(null::tri.destinataires, v_actuel || v_patch) r
      where d.id = v_id;
    end if;
  end if;
  return jsonb_build_object(
    'statut', case when jsonb_array_length(v_conflits) > 0 then 'conflit-resolu' else 'applique' end,
    'conflits', v_conflits
  );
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
  v_perimetre text;
  v_tournee uuid;
  v_visible boolean;
  v_retrait boolean;
  v_fusion boolean;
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
       or coalesce(v_op ->> 'table', '') not in ('tournees', 'rues', 'destinataires', 'boites') then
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
    v_visible := v_admin or coalesce(v_tournee::text = v_perimetre, false);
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
    -- ISOLATION : un facteur n'agit que dans SA tournée. Rien n'est appliqué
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
    if not v_admin and not v_retrait and not v_fusion and (v_op ->> 'type' = 'supprimer' or v_op ->> 'table' in ('tournees', 'rues')) then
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

revoke execute on function tri.verifier_boite() from public;
revoke execute on function tri.appliquer_operation(jsonb) from public;
revoke execute on function public.appliquer_operations(jsonb) from public, anon;
grant execute on function public.appliquer_operations(jsonb) to authenticated;

commit;
