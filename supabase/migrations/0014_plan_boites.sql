-- =============================================================================
-- Tri Courrier — migration 0014 : PLAN DES BOÎTES AUX LETTRES (facultatif).
-- ADDITIVE, idempotente (rejouable sans effet indésirable), non destructive :
--  * nouvelle table tri.plan_colonnes (aucune table existante modifiée, hormis
--    la liste des tables admises par la contrainte des pierres tombales,
--    élargie) ;
--  * fonctions remplacées par des versions qui traitent EN PLUS cette table ;
--    leur comportement pour les tables existantes est inchangé ;
--  * nouvelle lecture changements_depuis_v4 ; v1, v2 et v3 (anciennes
--    versions de l'application) ne transmettent JAMAIS le plan.
-- Aucune donnée existante n'est lue, modifiée ou supprimée. Aucun plan n'est
-- créé automatiquement.
-- =============================================================================
begin;

-- PLAN DES BOÎTES (facultatif) : ordre PHYSIQUE des boîtes d'une colonne
-- d'un panneau d'une adresse, de haut en bas. Une ligne par colonne ;
-- `emplacements` contient, pour chaque position, la clé d'une boîte
-- (identifiant de boîte, ou « implicite:<destinataire> ») ou null (vide).
-- L'ordre complet d'une colonne est écrit d'un bloc : jamais deux boîtes à la
-- même position, jamais un ordre partiel. Aucune boîte ni aucun destinataire
-- n'est créé, modifié ou supprimé par le plan.
create or replace function tri.emplacements_valides(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'array' and jsonb_array_length(p) <= 40 and not exists (
    select 1 from jsonb_array_elements(p) e
    where not (jsonb_typeof(e) = 'null'
               or (jsonb_typeof(e) = 'string' and char_length(e #>> '{}') between 1 and 80
                   and (e #>> '{}') !~ '[[:cntrl:]]'))
  )
$$;

create table if not exists tri.plan_colonnes (
  id uuid primary key,
  tournee_id uuid not null references tri.tournees (id),
  adresse text not null check (length(btrim(adresse)) between 1 and 300),
  panneau text check (panneau is null or (char_length(panneau) between 1 and 50 and panneau !~ '[[:cntrl:]]')),
  colonne integer not null check (colonne between 1 and 16),
  designation text check (designation is null or (char_length(designation) between 1 and 60 and designation !~ '[[:cntrl:]]')),
  emplacements jsonb not null default '[]'::jsonb check (tri.emplacements_valides(emplacements)),
  cree_le timestamptz not null default now(),
  version bigint not null default 1,
  seq bigint not null,
  modifie_le timestamptz not null default now(),
  supprime_le timestamptz
);
create index if not exists plan_colonnes_seq on tri.plan_colonnes (seq);
create index if not exists plan_colonnes_tournee on tri.plan_colonnes (tournee_id);

alter table tri.plan_colonnes enable row level security;
revoke all on tri.plan_colonnes from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on tri.plan_colonnes from anon, authenticated';
  end if;
end $$;
revoke execute on function tri.emplacements_valides(jsonb) from public;

drop trigger if exists plan_colonnes_horodater on tri.plan_colonnes;
drop trigger if exists plan_colonnes_tournee on tri.plan_colonnes;
create trigger plan_colonnes_horodater before insert or update on tri.plan_colonnes
  for each row execute function tri.horodater();
create trigger plan_colonnes_tournee before update on tri.plan_colonnes
  for each row execute function tri.tournee_immuable();

alter table tri.pierres_tombales drop constraint if exists pierres_tombales_table_nom_check;
alter table tri.pierres_tombales add constraint pierres_tombales_table_nom_check
  check (table_nom in ('tournees', 'rues', 'destinataires', 'boites', 'plan_colonnes'));

create or replace function tri.tournee_reelle(p_table text, p_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(
    case p_table
      when 'tournees' then (select id from tri.tournees where id = p_id)
      when 'rues' then (select tournee_id from tri.rues where id = p_id)
      when 'destinataires' then (select tournee_id from tri.destinataires where id = p_id)
      when 'boites' then (select tournee_id from tri.boites where id = p_id)
      when 'plan_colonnes' then (select tournee_id from tri.plan_colonnes where id = p_id)
    end,
    (select tournee_id from tri.pierres_tombales where table_nom = p_table and id = p_id)
  )
$$;

create or replace function tri.groupes(p_table text) returns jsonb
language sql immutable set search_path = '' as $$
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
    when 'plan_colonnes' then '{
      "adresse": ["adresse"],
      "emplacement": ["panneau", "colonne"],
      "designation": ["designation"],
      "emplacements": ["emplacements"]
    }'::jsonb
  end
$$;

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

create or replace function tri.changements(p_curseur bigint, p_limite integer, p_boites boolean, p_tournee uuid, p_plans boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_limite integer := least(greatest(coalesce(p_limite, 500), 1), 1000);
  v_lignes jsonb;
  v_n integer;
  v_curseur bigint;
begin
  with ch as (
    select 'tournees' as t, id, seq from tri.tournees where seq > p_curseur and (p_tournee is null or id = p_tournee)
    union all select 'rues', id, seq from tri.rues where seq > p_curseur and (p_tournee is null or tournee_id = p_tournee)
    union all select 'destinataires', id, seq from tri.destinataires
      where seq > p_curseur and (p_tournee is null or tournee_id = p_tournee)
    union all select 'boites', id, seq from tri.boites
      where p_boites and seq > p_curseur and (p_tournee is null or tournee_id = p_tournee)
    union all select 'plan_colonnes', id, seq from tri.plan_colonnes
      where p_plans and seq > p_curseur and (p_tournee is null or tournee_id = p_tournee)
    union all select table_nom, id, seq from tri.pierres_tombales
      where seq > p_curseur and (p_boites or table_nom <> 'boites') and (p_plans or table_nom <> 'plan_colonnes')
        and (p_tournee is null or tournee_id = p_tournee)
  ), page as (
    select * from ch order by seq limit v_limite
  )
  select coalesce(jsonb_agg(jsonb_build_object('table', t, 'ligne', tri.ligne(t, id)) order by seq), '[]'::jsonb),
         count(*), max(seq)
    into v_lignes, v_n, v_curseur
  from page;
  return jsonb_build_object(
    'changements', v_lignes,
    'curseur', coalesce(v_curseur, p_curseur),
    'termine', v_n < v_limite
  );
end $$;

create or replace function tri.changements(p_curseur bigint, p_limite integer, p_boites boolean, p_tournee uuid) returns jsonb
language sql security definer set search_path = '' as $$
  select tri.changements(p_curseur, p_limite, p_boites, p_tournee, false)
$$;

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
  return v_res || tri.changements(p_curseur, p_limite, true, case when v_perimetre <> 'tout' then v_perimetre::uuid end, true);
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
  elsif v_table = 'plan_colonnes' then
    select to_jsonb(p) into v_actuel from tri.plan_colonnes p where id = v_id for update;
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
      if v_table = 'plan_colonnes' then
        -- Même colonne créée sur deux téléphones (identifiant déterministe) :
        -- traitée comme une modification de l'ordre complet. La dernière
        -- reçue par le serveur gagne ; l'autre est conservée (anomalies).
        v_champs := '["designation", "emplacements"]'::jsonb;
        v_cur := tri.sous_ensemble(v_actuel, v_champs);
        v_ap := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.plan_colonnes, v_actuel || v_valeurs)), v_champs);
        if v_ap <> v_cur then
          insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, groupe, valeur_retenue, valeur_ecartee, op_id)
            values (v_table, v_id, v_tournee, 'meme-champ', 'emplacements', v_ap, v_cur, v_op_id);
          update tri.plan_colonnes
            set designation = v_ap ->> 'designation', emplacements = coalesce(v_ap -> 'emplacements', '[]'::jsonb)
            where id = v_id;
          return jsonb_build_object('statut', 'conflit-resolu', 'conflits', jsonb_build_array(
            jsonb_build_object('groupe', 'emplacements', 'retenue', v_ap, 'ecartee', v_cur)));
        end if;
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
    elsif v_table = 'plan_colonnes' then
      insert into tri.plan_colonnes (id, tournee_id, adresse, panneau, colonne, designation, emplacements, seq)
      select v_id, p.tournee_id, p.adresse, p.panneau, p.colonne, p.designation, coalesce(p.emplacements, '[]'::jsonb), 0
      from jsonb_populate_record(null::tri.plan_colonnes, v_valeurs) p;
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
      update tri.plan_colonnes set supprime_le = v_maintenant where tournee_id = v_id and supprime_le is null;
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
    elsif v_table = 'plan_colonnes' then
      update tri.plan_colonnes set supprime_le = v_maintenant where id = v_id;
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
    elsif v_table = 'plan_colonnes' then
      v_ap := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.plan_colonnes, v_actuel || v_apres)), v_champs);
      v_av := tri.sous_ensemble(to_jsonb(jsonb_populate_record(null::tri.plan_colonnes, v_actuel || v_avant)), v_champs);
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
    elsif v_table = 'plan_colonnes' then
      update tri.plan_colonnes p set
        adresse = r.adresse, panneau = r.panneau, colonne = r.colonne, designation = r.designation,
        emplacements = coalesce(r.emplacements, '[]'::jsonb)
      from jsonb_populate_record(null::tri.plan_colonnes, v_actuel || v_patch) r
      where p.id = v_id;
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
    union all select 'boites', id, tournee_id, 0, now(), 'effacement' from tri.boites where tournee_id = p_tournee
    union all select 'plan_colonnes', id, tournee_id, 0, now(), 'effacement' from tri.plan_colonnes where tournee_id = p_tournee
    union all select 'tournees', id, id, 0, now(), 'effacement' from tri.tournees where id = p_tournee
    on conflict (table_nom, id) do nothing;
  -- Toutes les pierres tombales de la tournée (y compris d'anciennes purges)
  -- deviennent des effacements, avec un nouveau numéro de séquence : chaque
  -- téléphone les reçoit à sa prochaine synchronisation (fiches d'abord).
  update tri.pierres_tombales p
    set motif = 'effacement', supprime_le = now(), seq = nextval('tri.seq_modifications')
    from (select table_nom, id from tri.pierres_tombales where tournee_id = p_tournee
          order by case table_nom when 'plan_colonnes' then 0 when 'destinataires' then 0 when 'boites' then 1 when 'rues' then 2 else 3 end) o
    where p.table_nom = o.table_nom and p.id = o.id;
  delete from tri.destinataires where tournee_id = p_tournee;
  delete from tri.boites where tournee_id = p_tournee;
  delete from tri.plan_colonnes where tournee_id = p_tournee;
  delete from tri.rues where tournee_id = p_tournee;
  delete from tri.journal_retraits where tournee_id = p_tournee;
  delete from tri.tournees where id = p_tournee;
  delete from tri.conflits where tournee_id = p_tournee;
  delete from tri.suppressions where tournee_id = p_tournee;
  delete from tri.autorisations_suppression where tournee_id = p_tournee;
  return jsonb_build_object('statut', 'efface', 'nom', v_nom, 'destinataires', v_n);
end $$;

create or replace function public.restaurer(p_table text, p_id uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_supprime timestamptz;
begin
  perform tri.exiger_admin();
  perform pg_advisory_xact_lock(424242);
  if p_table = 'destinataires' then
    select supprime_le into v_supprime from tri.destinataires where id = p_id;
    if v_supprime is null then raise exception 'non-supprime'; end if;
    if exists (select 1 from tri.destinataires d join tri.tournees t on t.id = d.tournee_id
               where d.id = p_id and t.supprime_le is not null) then
      raise exception 'tournee-supprimee';
    end if;
    update tri.destinataires set supprime_le = null where id = p_id;
  elsif p_table = 'rues' then
    select supprime_le into v_supprime from tri.rues where id = p_id;
    if v_supprime is null then raise exception 'non-supprime'; end if;
    update tri.rues set supprime_le = null where id = p_id;
  elsif p_table = 'tournees' then
    select supprime_le into v_supprime from tri.tournees where id = p_id;
    if v_supprime is null then raise exception 'non-supprime'; end if;
    update tri.tournees set supprime_le = null where id = p_id;   -- échoue si le nom est repris
    -- Restaure ce qui a été supprimé AVEC la tournée (même instant).
    update tri.rues set supprime_le = null where tournee_id = p_id and supprime_le = v_supprime;
    update tri.destinataires set supprime_le = null where tournee_id = p_id and supprime_le = v_supprime;
    update tri.boites set supprime_le = null where tournee_id = p_id and supprime_le = v_supprime;
    update tri.plan_colonnes set supprime_le = null where tournee_id = p_id and supprime_le = v_supprime;
  else
    raise exception 'table-inconnue';
  end if;
  return tri.ligne(p_table, p_id);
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

revoke execute on function tri.changements(bigint, integer, boolean, uuid, boolean) from public;
revoke execute on function public.changements_depuis_v4(bigint, integer, text) from public;
do $$
begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke execute on function public.changements_depuis_v4(bigint, integer, text) from anon';
    execute 'revoke execute on function tri.changements(bigint, integer, boolean, uuid, boolean) from anon, authenticated';
  end if;
  if exists (select 1 from pg_roles where rolname = 'authenticated') then
    execute 'grant execute on function public.changements_depuis_v4(bigint, integer, text) to authenticated';
  end if;
end $$;

commit;
