-- =============================================================================
-- Tri Courrier — migration 0012 : STATUT RFX indépendant, mentions RFX / FSD.
-- Additive, idempotente (rejouable sans effet indésirable) :
--  1. copie de sécurité de tri.destinataires (une seule fois, jamais écrasée) ;
--  2. colonne destinataires.rfx (booléen, faux par défaut) ;
--  3. groupe de synchronisation « rfx » à part : un téléphone à l'ancienne
--     version ne l'envoie jamais, donc ne l'écrase jamais ;
--  4. règle unique (déclencheur) : logement « RFX » -> rfx activé, logement
--     vidé ; panneau « FSD » -> réexpédition activée (dates conservées, jamais
--     inventées), panneau vidé. Casse et espaces indifférents ; « RFX2 »,
--     « RFX A » ne comptent pas. S'applique aussi aux envois d'anciens
--     téléphones ;
--  5. migration des fiches existantes par ce même déclencheur. Aucune fiche
--     supprimée, aucun autre champ modifié, aucun doublon fusionné.
-- =============================================================================
begin;

do $$
begin
  perform pg_advisory_xact_lock(424242);
  if to_regclass('tri.sauvegarde_0012_destinataires') is null then
    create table tri.sauvegarde_0012_destinataires as
      select now() as sauvegarde_le, d.* from tri.destinataires d;
  end if;
end $$;
alter table tri.sauvegarde_0012_destinataires enable row level security;
revoke all on tri.sauvegarde_0012_destinataires from public, anon, authenticated;

alter table tri.destinataires add column if not exists rfx boolean not null default false;

create or replace function tri.groupes(p_table text) returns jsonb
language sql immutable set search_path = '' as $g$
  select case p_table
    when 'tournees' then '{"nom": ["nom"]}'::jsonb
    when 'rues' then '{"nom": ["nom"]}'::jsonb
    when 'destinataires' then '{
      "nom": ["nom"],
      "prenom": ["prenom"],
      "adresse": ["adresse", "numero_rue", "rue_id"],
      "localisation": ["colonne", "panneau", "logement"],
      "rfx": ["rfx"],
      "reexpedition": ["reexpedition", "reexpedition_debut", "reexpedition_fin"],
      "remarque": ["remarque"],
      "boite": ["boite_id"]
    }'::jsonb
    when 'boites' then '{
      "adresse": ["adresse", "numero_rue", "rue_id"],
      "localisation": ["colonne", "panneau", "logement"],
      "verification": ["etat", "verifie_le", "signature", "nb_ajoutes", "nb_modifies", "nb_retires"],
      "controle": ["controle_complet_le"]
    }'::jsonb
  end
$g$;

-- Mentions RFX (logement) / FSD (panneau) : statuts, jamais des emplacements.
create or replace function tri.extraire_statuts() returns trigger
language plpgsql set search_path = '' as $$
begin
  if upper(btrim(new.logement)) = 'RFX' then
    new.rfx := true;
    new.logement := null;
  end if;
  if upper(btrim(new.panneau)) = 'FSD' then
    new.reexpedition := true;
    new.panneau := null;
  end if;
  return new;
end $$;
revoke execute on function tri.extraire_statuts() from public;

drop trigger if exists destinataires_statuts on tri.destinataires;
create trigger destinataires_statuts before insert or update on tri.destinataires
  for each row execute function tri.extraire_statuts();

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
        id, tournee_id, nom, prenom, adresse, numero_rue, rue_id, colonne, panneau, logement, rfx,
        reexpedition, reexpedition_debut, reexpedition_fin, remarque, boite_id, seq
      )
      select v_id, r.tournee_id, r.nom, r.prenom, r.adresse, r.numero_rue, r.rue_id, r.colonne, r.panneau,
             r.logement, coalesce(r.rfx, false), coalesce(r.reexpedition, false), r.reexpedition_debut,
             r.reexpedition_fin, r.remarque, r.boite_id, 0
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
        colonne = r.colonne, panneau = r.panneau, logement = r.logement, rfx = coalesce(r.rfx, false),
        reexpedition = r.reexpedition,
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


revoke execute on function tri.appliquer_operation(jsonb) from public;

-- Fiches existantes : converties par le déclencheur ci-dessus (rejouable :
-- plus rien ne correspond ensuite). Les réexpéditions ainsi activées mais
-- dont la période est déjà terminée sont signalées (notice), jamais modifiées.
do $$
declare
  v_expirees integer;
  v_n integer;
begin
  select count(*) into v_expirees from tri.destinataires
    where upper(btrim(panneau)) = 'FSD' and reexpedition_fin is not null and reexpedition_fin < current_date;
  update tri.destinataires set logement = logement
    where upper(btrim(logement)) = 'RFX' or upper(btrim(panneau)) = 'FSD';
  get diagnostics v_n = row_count;
  raise notice 'migration 0012 : % fiche(s) migrée(s), % réexpédition(s) expirée(s) à vérifier', v_n, v_expirees;
end $$;

commit;
