-- =============================================================================
-- Tri Courrier — migration 0004 : MISE À JOUR PAR ADRESSE (boîtes aux lettres)
-- pour un serveur déjà installé (0001 première version + 0003).
--  - table tri.boites (boîtes physiques, éventuellement vides) ;
--  - destinataires.boite_id (occupants d'une même boîte ; jamais automatique) ;
--  - retrait d'UN occupant par un facteur : contrôlé, plafonné, journalisé.
-- STRICTEMENT ADDITIVE et idempotente : aucune donnée existante modifiée.
-- =============================================================================

alter table tri.config add column if not exists max_retraits_jour integer not null default 40;
alter table tri.destinataires add column if not exists boite_id uuid;


create table if not exists tri.boites (
  id uuid primary key,
  tournee_id uuid not null references tri.tournees (id),
  adresse text not null check (length(btrim(adresse)) between 1 and 300),
  numero_rue integer check (numero_rue is null or numero_rue >= 1),
  rue_id uuid,
  panneau integer check (panneau is null or panneau >= 1),
  colonne integer check (colonne is null or colonne between 1 and 16),
  logement text check (logement is null or length(logement) <= 50),
  etat text not null default 'a-verifier' check (etat in ('a-verifier', 'confirme', 'modifie')),
  verifie_le timestamptz,
  signature text check (signature is null or length(signature) <= 100),
  controle_complet_le timestamptz,
  nb_ajoutes integer not null default 0 check (nb_ajoutes >= 0),
  nb_modifies integer not null default 0 check (nb_modifies >= 0),
  nb_retires integer not null default 0 check (nb_retires >= 0),
  cree_le timestamptz not null default now(),
  version bigint not null default 1,
  seq bigint not null,
  modifie_le timestamptz not null default now(),
  supprime_le timestamptz,
  unique (id, tournee_id),
  foreign key (rue_id, tournee_id) references tri.rues (id, tournee_id)
);


create index if not exists boites_seq on tri.boites (seq);
create index if not exists boites_tournee on tri.boites (tournee_id);


create table if not exists tri.journal_retraits (
  id bigserial primary key,
  user_id uuid not null,
  destinataire_id uuid not null,
  boite_id uuid,
  tournee_id uuid,
  le timestamptz not null default now()
);


create index if not exists journal_retraits_user on tri.journal_retraits (user_id, le);
alter table tri.boites enable row level security;
alter table tri.journal_retraits enable row level security;
revoke all on tri.boites, tri.journal_retraits from public, anon, authenticated;

alter table tri.pierres_tombales drop constraint if exists pierres_tombales_table_nom_check;
alter table tri.pierres_tombales add constraint pierres_tombales_table_nom_check
  check (table_nom in ('tournees', 'rues', 'destinataires', 'boites'));


create or replace function tri.verifier_boite() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.boite_id is not null and exists (
    select 1 from tri.boites b where b.id = new.boite_id and b.tournee_id <> new.tournee_id
  ) then
    raise exception 'boite-hors-tournee';
  end if;
  return new;
end $$;

drop trigger if exists boites_horodater on tri.boites;
create trigger boites_horodater before insert or update on tri.boites
  for each row execute function tri.horodater();
drop trigger if exists boites_tournee on tri.boites;
create trigger boites_tournee before update on tri.boites
  for each row execute function tri.tournee_immuable();
drop trigger if exists destinataires_boite on tri.destinataires;
create trigger destinataires_boite before insert or update on tri.destinataires
  for each row execute function tri.verifier_boite();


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

create or replace function public.changements_depuis(p_curseur bigint, p_limite integer default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_limite integer := least(greatest(coalesce(p_limite, 500), 1), 1000);
  v_lignes jsonb;
  v_n integer;
  v_curseur bigint;
begin
  perform tri.exiger_acces();
  with ch as (
    select 'tournees' as t, id, seq from tri.tournees where seq > p_curseur
    union all select 'rues', id, seq from tri.rues where seq > p_curseur
    union all select 'destinataires', id, seq from tri.destinataires where seq > p_curseur
    union all select table_nom, id, seq from tri.pierres_tombales where seq > p_curseur and table_nom <> 'boites'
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

create or replace function public.changements_depuis_v2(p_curseur bigint, p_limite integer default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_limite integer := least(greatest(coalesce(p_limite, 500), 1), 1000);
  v_lignes jsonb;
  v_n integer;
  v_curseur bigint;
begin
  perform tri.exiger_acces();
  with ch as (
    select 'tournees' as t, id, seq from tri.tournees where seq > p_curseur
    union all select 'rues', id, seq from tri.rues where seq > p_curseur
    union all select 'destinataires', id, seq from tri.destinataires where seq > p_curseur
    union all select 'boites', id, seq from tri.boites where seq > p_curseur
    union all select table_nom, id, seq from tri.pierres_tombales where seq > p_curseur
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

create or replace function tri.retrait_autorise(p_op jsonb) returns boolean
language sql stable security definer set search_path = '' as $$
  select p_op ->> 'type' = 'supprimer'
    and p_op ->> 'table' = 'destinataires'
    and tri.uuid_ou_null(p_op ->> 'retrait_boite') is not null
    and exists (
      select 1 from tri.destinataires d
      where d.id = tri.uuid_ou_null(p_op ->> 'id') and d.supprime_le is null
        and (d.boite_id = tri.uuid_ou_null(p_op ->> 'retrait_boite')
             or (d.boite_id is null and d.id = tri.uuid_ou_null(p_op ->> 'retrait_boite')))
    )
    and (select count(*) from tri.journal_retraits j
         where j.user_id = auth.uid() and j.le > now() - interval '24 hours') < (tri.config()).max_retraits_jour
$$;

create or replace function public.appliquer_operations(p_lot jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_ops jsonb := coalesce(p_lot -> 'operations', '[]'::jsonb);
  v_op jsonb;
  v_res jsonb;
  v_resultats jsonb := '[]'::jsonb;
  v_op_id uuid;
  v_admin boolean;
  v_retrait boolean;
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
       or coalesce(v_op ->> 'table', '') not in ('tournees', 'rues', 'destinataires', 'boites') then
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
    -- Exception volontaire : RETRAIT d'un occupant de SA boîte par un
    -- facteur (contrôle d'adresse), plafonné et journalisé.
    v_retrait := not v_admin and tri.retrait_autorise(v_op);
    if not v_admin and not v_retrait and (v_op ->> 'type' = 'supprimer' or v_op ->> 'table' in ('tournees', 'rues')) then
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
    union all select 'tournees', id, id, 0, now(), 'effacement' from tri.tournees where id = p_tournee
    on conflict (table_nom, id) do nothing;
  -- Toutes les pierres tombales de la tournée (y compris d'anciennes purges)
  -- deviennent des effacements, avec un nouveau numéro de séquence : chaque
  -- téléphone les reçoit à sa prochaine synchronisation (fiches d'abord).
  update tri.pierres_tombales p
    set motif = 'effacement', supprime_le = now(), seq = nextval('tri.seq_modifications')
    from (select table_nom, id from tri.pierres_tombales where tournee_id = p_tournee
          order by case table_nom when 'destinataires' then 0 when 'boites' then 1 when 'rues' then 2 else 3 end) o
    where p.table_nom = o.table_nom and p.id = o.id;
  delete from tri.destinataires where tournee_id = p_tournee;
  delete from tri.boites where tournee_id = p_tournee;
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
    on conflict do nothing;
  delete from tri.tournees t where t.supprime_le < v_limite
    and not exists (select 1 from tri.rues r where r.tournee_id = t.id)
    and not exists (select 1 from tri.destinataires d where d.tournee_id = t.id)
    and not exists (select 1 from tri.boites b where b.tournee_id = t.id);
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

revoke execute on function tri.verifier_boite() from public;
revoke execute on function tri.retrait_autorise(jsonb) from public;
revoke execute on function public.changements_depuis_v2(bigint, integer) from public, anon;
grant execute on function public.changements_depuis_v2(bigint, integer) to authenticated;
