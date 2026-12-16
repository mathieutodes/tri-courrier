-- =============================================================================
-- Tri Courrier — schéma serveur (Supabase / PostgreSQL), migration 0001.
--
-- Modèle d'accès : AUCUN compte, AUCUN identifiant pour les facteurs.
--  - Chaque téléphone ouvre une session ANONYME Supabase (invisible), puis
--    est INSCRIT une seule fois par l'administrateur, via un lien individuel
--    à usage unique et de courte durée (`public.inscrire_appareil`).
--  - L'ADMINISTRATEUR ouvre une session de 12 h avec un mot de passe unique,
--    stocké haché (`tri.definir_mot_de_passe_admin`, éditeur SQL uniquement).
--  - Permissions vérifiées ICI, opération par opération (y compris pour les
--    opérations envoyées après une période hors connexion) : les facteurs
--    lisent, créent et modifient les destinataires de LEUR tournée ; seules les sessions
--    administrateur suppriment, gèrent tournées et rues, restaurent.
--
-- Principe de REFUS PAR DÉFAUT :
--  - toutes les données sont dans le schéma privé `tri`, NON exposé par l'API
--    Supabase, RLS activé SANS aucune règle, aucun droit accordé ;
--  - les seules entrées possibles sont les fonctions `public.*` ci-dessous
--    (SECURITY DEFINER), réservées au rôle `authenticated`, qui vérifient
--    l'autorisation de l'appareil À CHAQUE APPEL ;
--  - métadonnées (version, séquence, horodatages) générées par le serveur ;
--  - contrôles de version, de suppression massive et d'intégrité imposés
--    ici : une requête directe ne peut pas les contourner.
-- =============================================================================

create extension if not exists pgcrypto with schema extensions;

create schema if not exists tri;
revoke all on schema tri from public;
-- Aucune fonction du schéma privé n'est exécutable par défaut.
alter default privileges in schema tri revoke execute on functions from public;

-- -----------------------------------------------------------------------------
-- Configuration (une seule ligne). Modifiable uniquement depuis l'éditeur SQL
-- de Supabase (aucun droit pour les clients). Exemple :
--   update tri.config set corbeille_jours = 60;
-- -----------------------------------------------------------------------------
create table tri.config (
  id boolean primary key default true check (id),
  -- Mot de passe administrateur (hachage bcrypt), jamais en clair.
  admin_hash text,
  -- Incrémentée pour révoquer d'un coup tous les téléphones.
  generation integer not null default 1,
  duree_session_admin interval not null default '12 hours',
  max_echecs_admin integer not null default 5,
  fenetre_echecs_admin interval not null default '15 minutes',
  max_echecs_admin_global integer not null default 20,
  fenetre_echecs_admin_global interval not null default '1 hour',
  duree_invitation interval not null default '15 minutes',
  -- Alerte (non bloquante) : modifications anormalement nombreuses d'un téléphone.
  seuil_alerte_modifications integer not null default 200,
  fenetre_alerte_modifications interval not null default '1 hour',
  corbeille_jours integer not null default 30 check (corbeille_jours between 1 and 3650),
  seuil_suppressions integer not null default 20 check (seuil_suppressions >= 1),
  seuil_pourcentage numeric not null default 10 check (seuil_pourcentage > 0 and seuil_pourcentage <= 100),
  -- La règle des 10 % ne s'applique qu'à partir de ce nombre de suppressions
  -- (sinon, dans une petite tournée, chaque suppression serait « massive »).
  seuil_pourcentage_minimum integer not null default 5 check (seuil_pourcentage_minimum >= 1),
  fenetre_suppressions interval not null default '24 hours',
  max_echecs_appareil integer not null default 5,
  fenetre_echecs interval not null default '15 minutes',
  max_echecs_global integer not null default 100,
  fenetre_echecs_global interval not null default '1 hour',
  validite_jeton_suppression interval not null default '10 minutes',
  -- Un appareil qui n'a pas contacté le serveur depuis cette durée perd son
  -- autorisation (téléphone perdu ou abandonné) : il faudra le réinscrire.
  duree_inactivite_max interval not null default '90 days',
  -- Retraits d'occupants par un facteur (contrôle d'adresse) : plafond par
  -- téléphone et par 24 h (protection contre les suppressions abusives).
  max_retraits_jour integer not null default 40
);
insert into tri.config default values;

-- Téléphones inscrits (session anonyme Supabase). Aucune donnée personnelle :
-- `libelle` est un repère choisi par l'administrateur (« Téléphone 3 »).
create table tri.appareils (
  user_id uuid primary key,
  libelle text check (libelle is null or length(libelle) <= 60),
  generation integer not null,
  autorise_le timestamptz not null default now(),
  dernier_acces timestamptz not null default now(),
  revoque_le timestamptz,
  -- Session administrateur ouverte sur ce téléphone jusqu'à cette date.
  admin_jusqua timestamptz,
  -- Tournée du facteur (NULL : pas encore choisie, aucune donnée accessible).
  -- Sans clé étrangère : une tournée supprimée laisse le téléphone SANS accès,
  -- jusqu'à un nouveau choix ; une tournée restaurée lui est rendue.
  tournee_id uuid
);

-- Liens d'inscription : seul le HACHAGE du jeton est conservé ; usage unique.
create table tri.invitations (
  jeton_hash text primary key,
  libelle text check (libelle is null or length(libelle) <= 60),
  cree_le timestamptz not null default now(),
  expire_le timestamptz not null,
  utilise_le timestamptz,
  utilise_par uuid
);

-- Échecs (inscription, mot de passe administrateur) : limitation des tentatives.
create table tri.tentatives (
  id bigserial primary key,
  user_id uuid not null,
  type text not null default 'inscription' check (type in ('inscription', 'admin')),
  le timestamptz not null default now()
);

-- Activité des téléphones (non administrateurs), par heure : alerte en cas de
-- modifications anormalement nombreuses (jamais bloquante).
create table tri.activite (
  user_id uuid not null,
  heure timestamptz not null,
  nombre integer not null,
  primary key (user_id, heure)
);
create index tentatives_le on tri.tentatives (le);
create index tentatives_user on tri.tentatives (user_id, le);

-- Séquence serveur : curseur de synchronisation FIABLE (indépendant de
-- l'horloge des téléphones). Les écritures sont sérialisées (verrou), donc
-- les numéros sont validés dans l'ordre.
create sequence tri.seq_modifications;

-- -----------------------------------------------------------------------------
-- Données
-- -----------------------------------------------------------------------------
create table tri.tournees (
  id uuid primary key,
  nom text not null check (length(btrim(nom)) between 1 and 60),
  nom_normalise text not null,
  cree_le timestamptz not null default now(),
  version bigint not null default 1,
  seq bigint not null,
  modifie_le timestamptz not null default now(),
  supprime_le timestamptz
);
create unique index tournees_nom_actif on tri.tournees (nom_normalise) where supprime_le is null;
create index tournees_seq on tri.tournees (seq);

create table tri.rues (
  id uuid primary key,
  tournee_id uuid not null references tri.tournees (id),
  nom text not null check (length(btrim(nom)) between 1 and 200),
  cree_le timestamptz not null default now(),
  version bigint not null default 1,
  seq bigint not null,
  modifie_le timestamptz not null default now(),
  supprime_le timestamptz,
  -- Cible de la clé étrangère composée des destinataires (cloisonnement).
  unique (id, tournee_id)
);
create index rues_seq on tri.rues (seq);
create index rues_tournee on tri.rues (tournee_id);

-- Boîtes aux lettres PHYSIQUES (contrôle par adresse). Une boîte peut avoir
-- plusieurs occupants (destinataires.boite_id) ou aucun (« boîte vide »).
-- Un destinataire sans boîte reste sa propre boîte : jamais de regroupement
-- automatique.
create table tri.boites (
  id uuid primary key,
  tournee_id uuid not null references tri.tournees (id),
  adresse text not null check (length(btrim(adresse)) between 1 and 300),
  numero_rue integer check (numero_rue is null or numero_rue >= 1),
  rue_id uuid,
  -- Texte libre (1, G, G1, Gauche…). Colonne et logement : aucune dépendance.
  panneau text check (panneau is null or (char_length(panneau) between 1 and 50 and panneau !~ '[[:cntrl:]]')),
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
create index boites_seq on tri.boites (seq);
create index boites_tournee on tri.boites (tournee_id);

-- PLAN DES BOÎTES (facultatif) : ordre PHYSIQUE des boîtes d'une colonne
-- d'un panneau d'une adresse, de haut en bas. Une ligne par colonne ;
-- `emplacements` contient, pour chaque position, la clé d'une boîte
-- (identifiant de boîte, ou « implicite:<destinataire> ») ou null (vide).
-- L'ordre complet d'une colonne est écrit d'un bloc : jamais deux boîtes à la
-- même position, jamais un ordre partiel. Aucune boîte ni aucun destinataire
-- n'est créé, modifié ou supprimé par le plan.
create function tri.emplacements_valides(p jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select jsonb_typeof(p) = 'array' and jsonb_array_length(p) <= 40 and not exists (
    select 1 from jsonb_array_elements(p) e
    where not (jsonb_typeof(e) = 'null'
               or (jsonb_typeof(e) = 'string' and char_length(e #>> '{}') between 1 and 80
                   and (e #>> '{}') !~ '[[:cntrl:]]'))
  )
$$;

create table tri.plan_colonnes (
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
create index plan_colonnes_seq on tri.plan_colonnes (seq);
create index plan_colonnes_tournee on tri.plan_colonnes (tournee_id);

create table tri.destinataires (
  id uuid primary key,
  tournee_id uuid not null references tri.tournees (id),
  nom text not null check (length(btrim(nom)) between 1 and 200),
  prenom text check (prenom is null or length(prenom) <= 200),
  adresse text not null check (length(btrim(adresse)) between 1 and 300),
  numero_rue integer check (numero_rue is null or numero_rue >= 1),
  rue_id uuid,
  colonne integer check (colonne is null or colonne between 1 and 16),
  -- Texte libre (1, G, G1, Gauche…). Colonne et logement : aucune dépendance.
  panneau text check (panneau is null or (char_length(panneau) between 1 and 50 and panneau !~ '[[:cntrl:]]')),
  logement text check (logement is null or length(logement) <= 50),
  -- Statut RFX, indépendant de l'emplacement (voir tri.extraire_statuts).
  rfx boolean not null default false,
  reexpedition boolean not null default false,
  reexpedition_debut date,
  reexpedition_fin date,
  remarque text check (remarque is null or length(remarque) <= 2000),
  -- Boîte aux lettres partagée (facultatif ; jamais attribuée automatiquement).
  boite_id uuid,
  cree_le timestamptz not null default now(),
  version bigint not null default 1,
  seq bigint not null,
  modifie_le timestamptz not null default now(),
  supprime_le timestamptz,
  -- CLOISONNEMENT imposé par la base : la rue d'un destinataire appartient
  -- obligatoirement à SA tournée.
  foreign key (rue_id, tournee_id) references tri.rues (id, tournee_id),
  -- Période de réexpédition : deux dates ou aucune, fin >= début.
  check ((reexpedition_debut is null) = (reexpedition_fin is null)),
  check (reexpedition_fin is null or reexpedition_fin >= reexpedition_debut)
);
create index destinataires_seq on tri.destinataires (seq);
create index destinataires_tournee on tri.destinataires (tournee_id) where supprime_le is null;

-- Boîtes FUSIONNÉES (contrôle d'adresse) : la boîte `source`, retirée, est
-- remplacée par `cible`. Identifiants seulement ; toute saisie tardive visant
-- la source est dirigée vers la cible (jamais de boîte recréée ni d'occupant
-- perdu). Toujours un seul saut (voir tri.appliquer_operation).
create table tri.fusions (
  source uuid primary key,
  cible uuid not null,
  tournee_id uuid not null references tri.tournees (id) on delete cascade,
  le timestamptz not null default now(),
  check (source <> cible)
);

-- Suppressions définitives (après la corbeille) : seul l'identifiant est
-- conservé, pour qu'un téléphone resté longtemps hors connexion ne fasse
-- jamais réapparaître une fiche.
create table tri.pierres_tombales (
  table_nom text not null constraint pierres_tombales_table_nom_check
    check (table_nom in ('tournees', 'rues', 'destinataires', 'boites', 'plan_colonnes')),
  id uuid not null,
  tournee_id uuid,
  seq bigint not null,
  supprime_le timestamptz not null,
  -- 'purge' : fin de la corbeille ; 'effacement' : suppression DÉFINITIVE
  -- d'une tournée par l'administrateur (aucune valeur conservée nulle part).
  motif text not null default 'purge' check (motif in ('purge', 'effacement')),
  primary key (table_nom, id)
);
create index pierres_tombales_seq on tri.pierres_tombales (seq);

-- Historique des conflits et refus (valeurs conservées, consultables).
create table tri.conflits (
  id bigserial primary key,
  le timestamptz not null default now(),
  table_nom text not null,
  enregistrement_id uuid not null,
  tournee_id uuid,
  type text not null check (type in ('meme-champ', 'modification-sur-supprime', 'refus')),
  groupe text,
  valeur_retenue jsonb,
  valeur_ecartee jsonb,
  message text,
  op_id uuid
);

-- Idempotence : chaque opération (identifiant généré par le téléphone) n'est
-- appliquée qu'une fois ; un renvoi retourne le résultat déjà obtenu.
create table tri.operations (
  op_id uuid primary key,
  recu_le timestamptz not null default now(),
  resultat jsonb not null
);

-- Suppressions de destinataires (garde-fou cumulatif sur plusieurs lots).
create table tri.suppressions (
  id bigserial primary key,
  tournee_id uuid not null,
  nombre integer not null,
  autorisee boolean not null,
  le timestamptz not null default now()
);
create index suppressions_tournee on tri.suppressions (tournee_id, le);

-- Journal des retraits d'occupants faits par des facteurs (contrôle d'adresse).
create table tri.journal_retraits (
  id bigserial primary key,
  user_id uuid not null,
  destinataire_id uuid not null,
  boite_id uuid,
  tournee_id uuid,
  le timestamptz not null default now()
);
create index journal_retraits_user on tri.journal_retraits (user_id, le);

-- Autorisations ponctuelles de suppression massive (usage unique, courte durée).
create table tri.autorisations_suppression (
  jeton uuid primary key default gen_random_uuid(),
  tournee_id uuid not null,
  nombre integer not null check (nombre >= 1),
  cree_le timestamptz not null default now(),
  expire_le timestamptz not null,
  utilise_le timestamptz
);

-- Refus par défaut : RLS activé partout, AUCUNE règle, AUCUN droit.
alter table tri.config enable row level security;
alter table tri.appareils enable row level security;
alter table tri.tentatives enable row level security;
alter table tri.tournees enable row level security;
alter table tri.rues enable row level security;
alter table tri.destinataires enable row level security;
alter table tri.pierres_tombales enable row level security;
alter table tri.conflits enable row level security;
alter table tri.operations enable row level security;
alter table tri.suppressions enable row level security;
alter table tri.autorisations_suppression enable row level security;
alter table tri.invitations enable row level security;
alter table tri.boites enable row level security;
alter table tri.plan_colonnes enable row level security;
alter table tri.fusions enable row level security;
alter table tri.journal_retraits enable row level security;
alter table tri.activite enable row level security;

-- -----------------------------------------------------------------------------
-- Métadonnées générées par le serveur (jamais celles envoyées par un client)
-- -----------------------------------------------------------------------------
create function tri.normaliser(p text) returns text
language sql immutable set search_path = '' as $$
  select regexp_replace(
    btrim(
      replace(replace(
        translate(
          lower(coalesce(p, '')),
          'àâäáãåçéèêëîïíìôöóòõùûüúÿñ’‘‛ʼ`',
          'aaaaaaceeeeiiiiooooouuuuyn'''''''''''
        ), 'œ', 'oe'), 'æ', 'ae')
    ), '\s+', ' ', 'g')
$$;

-- Conversion tolérante : un identifiant mal formé ne fait jamais échouer un lot.
create function tri.uuid_ou_null(p text) returns uuid
language plpgsql immutable set search_path = '' as $$
begin
  return p::uuid;
exception when others then
  return null;
end $$;

create function tri.horodater() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.seq := nextval('tri.seq_modifications');
  new.modifie_le := now();
  if tg_op = 'INSERT' then
    new.version := 1;
    new.cree_le := now();
  else
    new.version := old.version + 1;
    new.cree_le := old.cree_le;
  end if;
  return new;
end $$;

create function tri.normaliser_nom_tournee() returns trigger
language plpgsql set search_path = '' as $$
begin
  new.nom := btrim(regexp_replace(new.nom, '\s+', ' ', 'g'));
  new.nom_normalise := tri.normaliser(new.nom);
  return new;
end $$;

create function tri.tournee_immuable() returns trigger
language plpgsql set search_path = '' as $$
begin
  if new.tournee_id is distinct from old.tournee_id then
    raise exception 'changement-de-tournee-interdit';
  end if;
  return new;
end $$;

create trigger tournees_normaliser before insert or update on tri.tournees
  for each row execute function tri.normaliser_nom_tournee();
create trigger tournees_horodater before insert or update on tri.tournees
  for each row execute function tri.horodater();
create trigger rues_horodater before insert or update on tri.rues
  for each row execute function tri.horodater();
create trigger rues_tournee before update on tri.rues
  for each row execute function tri.tournee_immuable();
create trigger destinataires_horodater before insert or update on tri.destinataires
  for each row execute function tri.horodater();
create trigger destinataires_tournee before update on tri.destinataires
  for each row execute function tri.tournee_immuable();
create trigger boites_horodater before insert or update on tri.boites
  for each row execute function tri.horodater();
create trigger boites_tournee before update on tri.boites
  for each row execute function tri.tournee_immuable();
create trigger plan_colonnes_horodater before insert or update on tri.plan_colonnes
  for each row execute function tri.horodater();
create trigger plan_colonnes_tournee before update on tri.plan_colonnes
  for each row execute function tri.tournee_immuable();

-- Cloisonnement : la boîte d'un destinataire appartient à SA tournée. Une
-- boîte fusionnée est remplacée par la boîte conservée (et son emplacement).
create function tri.verifier_boite() returns trigger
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
create trigger destinataires_boite before insert or update on tri.destinataires
  for each row execute function tri.verifier_boite();

-- Mentions RFX (logement) / FSD (panneau) : statuts, jamais des emplacements
-- (règle unique, voir src/utils/emplacement.ts `extraireStatuts`).
create function tri.extraire_statuts() returns trigger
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

create trigger destinataires_statuts before insert or update on tri.destinataires
  for each row execute function tri.extraire_statuts();

-- -----------------------------------------------------------------------------
-- Accès
-- -----------------------------------------------------------------------------
create function tri.config() returns tri.config
language sql stable security definer set search_path = '' as $$
  select * from tri.config
$$;

create function tri.est_autorise() returns boolean
language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null and exists (
    select 1
    from tri.appareils a, tri.config c
    where a.user_id = auth.uid() and a.generation = c.generation and a.revoque_le is null
      and a.dernier_acces > now() - c.duree_inactivite_max
  )
$$;

create function tri.est_admin() returns boolean
language sql stable security definer set search_path = '' as $$
  select tri.est_autorise() and exists (
    select 1 from tri.appareils a, tri.config c
    where a.user_id = auth.uid() and a.admin_jusqua > now() and c.admin_hash is not null
  )
$$;

create function tri.exiger_acces() returns void
language plpgsql security definer set search_path = '' as $$
begin
  if auth.uid() is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  if not tri.est_autorise() then
    raise exception 'acces-refuse' using errcode = '42501';
  end if;
  update tri.appareils set dernier_acces = now()
  where user_id = auth.uid() and dernier_acces < now() - interval '1 hour';
end $$;

create function tri.exiger_admin() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_acces();
  if not tri.est_admin() then
    raise exception 'admin-requis' using errcode = '42501';
  end if;
end $$;

-- -----------------------------------------------------------------------------
-- PÉRIMÈTRE d'un téléphone, décidé ICI seulement (jamais d'après un
-- identifiant envoyé par le téléphone) :
--   'tout'  : session ADMIN valide ;
--   <uuid>  : tournée d'affectation, tant qu'elle existe ;
--   'aucun' : aucune tournée (ou tournée supprimée) -> aucune donnée.
-- -----------------------------------------------------------------------------
create function tri.tournee_affectee() returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from tri.appareils a join tri.tournees t on t.id = a.tournee_id
  where a.user_id = auth.uid() and t.supprime_le is null and tri.est_autorise()
$$;

create function tri.perimetre() returns text
language sql stable security definer set search_path = '' as $$
  select case when tri.est_admin() then 'tout' else coalesce(tri.tournee_affectee()::text, 'aucun') end
$$;

-- Tournée RÉELLE d'un enregistrement (supprimé compris), ou NULL.
create function tri.tournee_reelle(p_table text, p_id uuid) returns uuid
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

-- Liste de choix : identifiants et noms SEULEMENT.
create function tri.liste_tournees() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nom', nom) order by nom), '[]'::jsonb)
  from tri.tournees where supprime_le is null
$$;

-- Limitation des tentatives d'inscription (NULL : autorisé).
create function tri.blocage_inscription() returns text
language sql stable security definer set search_path = '' as $$
  select case
    when (select count(*) from tri.tentatives
          where user_id = auth.uid() and type = 'inscription' and le > now() - c.fenetre_echecs) >= c.max_echecs_appareil
      then 'trop-de-tentatives'
    when (select count(*) from tri.tentatives
          where type = 'inscription' and le > now() - c.fenetre_echecs_global) >= c.max_echecs_global
      then 'verrouillage-temporaire'
  end
  from tri.config c
$$;

-- Inscription d'un téléphone par lien individuel (usage unique, courte
-- durée). Ne lève jamais d'erreur pour un jeton faux (l'échec est compté).
create function public.inscrire_appareil(p_jeton text) returns jsonb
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
  insert into tri.appareils (user_id, libelle, generation) values (v_uid, v_invitation.libelle, v_cfg.generation)
    on conflict (user_id) do update set
      libelle = coalesce(excluded.libelle, tri.appareils.libelle), generation = excluded.generation,
      autorise_le = now(), dernier_acces = now(), revoque_le = null;
  delete from tri.tentatives where user_id = v_uid and type = 'inscription';
  return jsonb_build_object('ok', true);
end $$;

-- Tournées proposées au détenteur d'une invitation VALIDE : l'invitation
-- n'est pas consommée ; un jeton faux est compté comme une tentative.
create function public.tournees_pour_inscription(p_jeton text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_blocage text;
begin
  if auth.uid() is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  v_blocage := tri.blocage_inscription();
  if v_blocage is not null then
    return jsonb_build_object('ok', false, 'raison', v_blocage);
  end if;
  if not exists (
    select 1 from tri.invitations
    where p_jeton is not null and length(p_jeton) <= 200
      and jeton_hash = encode(extensions.digest(p_jeton, 'sha256'), 'hex')
      and utilise_le is null and expire_le > now()
  ) then
    insert into tri.tentatives (user_id, type) values (auth.uid(), 'inscription');
    return jsonb_build_object('ok', false, 'raison', 'lien-invalide');
  end if;
  return jsonb_build_object('ok', true, 'tournees', tri.liste_tournees());
end $$;

-- Inscription ET affectation, en UNE transaction : si la tournée n'existe
-- plus, l'invitation n'est pas consommée.
create function public.inscrire_appareil_tournee(p_jeton text, p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_res jsonb;
begin
  if auth.uid() is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  perform 1 from tri.tournees where id = p_tournee and supprime_le is null for share;
  if not found then
    return jsonb_build_object('ok', false, 'raison', 'tournee-invalide');
  end if;
  v_res := public.inscrire_appareil(p_jeton);
  if (v_res ->> 'ok')::boolean then
    update tri.appareils set tournee_id = p_tournee where user_id = auth.uid();
  end if;
  return v_res;
end $$;

-- Téléphone DÉJÀ inscrit sans tournée (ou dont la tournée a été supprimée) :
-- choix UNIQUE ; ensuite seul l'administrateur peut le changer.
create function public.tournees_a_choisir() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_acces();
  if tri.tournee_affectee() is not null then
    return jsonb_build_object('ok', false, 'raison', 'deja-affecte');
  end if;
  return jsonb_build_object('ok', true, 'tournees', tri.liste_tournees());
end $$;

create function public.choisir_tournee(p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_acces();
  perform 1 from tri.appareils where user_id = auth.uid() for update;
  if tri.tournee_affectee() is not null then
    return jsonb_build_object('ok', false, 'raison', 'deja-affecte');
  end if;
  perform 1 from tri.tournees where id = p_tournee and supprime_le is null for share;
  if not found then
    return jsonb_build_object('ok', false, 'raison', 'tournee-invalide');
  end if;
  update tri.appareils set tournee_id = p_tournee where user_id = auth.uid();
  return jsonb_build_object('ok', true);
end $$;

-- Réaffectation par l'ADMIN, sans réinscription : effet immédiat (même verrou
-- que les écritures). Aucune donnée de tournée n'est modifiée.
create function public.admin_affecter_tournee(p_user_id uuid, p_tournee uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  perform pg_advisory_xact_lock(424242);
  if not exists (select 1 from tri.tournees where id = p_tournee and supprime_le is null) then
    raise exception 'tournee-introuvable';
  end if;
  update tri.appareils set tournee_id = p_tournee where user_id = p_user_id;
  if not found then
    raise exception 'appareil-introuvable';
  end if;
end $$;

create function public.etat_acces() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'session', auth.uid() is not null,
    'autorise', tri.est_autorise(),
    'admin', tri.est_admin(),
    'admin_jusqua', (select admin_jusqua from tri.appareils where user_id = auth.uid() and admin_jusqua > now()),
    'tournee_id', tri.tournee_affectee()
  )
$$;

-- Session administrateur (12 h) : mot de passe vérifié ICI contre son
-- hachage. Le téléphone utilisé est inscrit au passage : c'est la procédure
-- d'initialisation du PREMIER appareil administrateur.
create function public.admin_ouvrir_session(p_mot_de_passe text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := auth.uid();
  v_cfg tri.config := tri.config();
  v_jusqua timestamptz := now() + v_cfg.duree_session_admin;
begin
  if v_uid is null then
    raise exception 'session-requise' using errcode = '28000';
  end if;
  if v_cfg.admin_hash is null then
    return jsonb_build_object('ok', false, 'raison', 'mot-de-passe-non-configure');
  end if;
  if (select count(*) from tri.tentatives
      where user_id = v_uid and type = 'admin' and le > now() - v_cfg.fenetre_echecs_admin) >= v_cfg.max_echecs_admin then
    return jsonb_build_object('ok', false, 'raison', 'trop-de-tentatives');
  end if;
  if (select count(*) from tri.tentatives
      where type = 'admin' and le > now() - v_cfg.fenetre_echecs_admin_global) >= v_cfg.max_echecs_admin_global then
    return jsonb_build_object('ok', false, 'raison', 'verrouillage-temporaire');
  end if;
  if p_mot_de_passe is null or length(p_mot_de_passe) > 200
     or extensions.crypt(p_mot_de_passe, v_cfg.admin_hash) <> v_cfg.admin_hash then
    insert into tri.tentatives (user_id, type) values (v_uid, 'admin');
    return jsonb_build_object('ok', false, 'raison', 'mot-de-passe-invalide');
  end if;
  insert into tri.appareils (user_id, libelle, generation, admin_jusqua)
    values (v_uid, 'Administrateur', v_cfg.generation, v_jusqua)
    on conflict (user_id) do update set
      generation = excluded.generation, admin_jusqua = v_jusqua, revoque_le = null, dernier_acces = now();
  delete from tri.tentatives where user_id = v_uid and type = 'admin';
  return jsonb_build_object('ok', true, 'admin_jusqua', v_jusqua);
end $$;

create function public.admin_fermer_session() returns void
language plpgsql security definer set search_path = '' as $$
begin
  update tri.appareils set admin_jusqua = null where user_id = auth.uid();
end $$;

-- Lien d'inscription individuel : le jeton n'est renvoyé qu'une fois,
-- seul son hachage est conservé.
create function public.admin_creer_invitation(p_libelle text) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_jeton text := encode(extensions.gen_random_bytes(24), 'hex');
  v_expire timestamptz := now() + (tri.config()).duree_invitation;
begin
  perform tri.exiger_admin();
  insert into tri.invitations (jeton_hash, libelle, expire_le)
    values (encode(extensions.digest(v_jeton, 'sha256'), 'hex'), nullif(btrim(p_libelle), ''), v_expire);
  return jsonb_build_object('jeton', v_jeton, 'expire_le', v_expire);
end $$;

-- Cette invitation PRÉCISE a-t-elle servi ? Désignée par l'empreinte SHA-256
-- de son jeton (déjà conservée ici) : le jeton ne circule jamais. ADMIN seul.
create function public.admin_invitation_utilisee(p_empreinte text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  return exists (
    select 1 from tri.invitations i where i.jeton_hash = p_empreinte and i.utilise_le is not null
  );
end $$;

create function public.admin_appareils() returns jsonb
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
      'tournee_id', a.tournee_id, 'tournee_nom', t.nom,
      'tournee_supprimee', a.tournee_id is not null and t.id is null
    ) order by a.autorise_le)
    from tri.appareils a cross join tri.config c
    left join tri.tournees t on t.id = a.tournee_id and t.supprime_le is null
  ), '[]'::jsonb);
end $$;

create function public.admin_revoquer_appareil(p_user_id uuid) returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  -- Jamais le téléphone ADMIN utilisé pour cette action.
  if p_user_id = auth.uid() then
    raise exception 'appareil-actuel';
  end if;
  -- Même verrou que les écritures : plus rien n'est accepté ensuite.
  perform pg_advisory_xact_lock(424242);
  update tri.appareils set revoque_le = coalesce(revoque_le, now()), admin_jusqua = null where user_id = p_user_id;
  if not found then
    raise exception 'appareil-introuvable';
  end if;
end $$;

-- Révoque TOUS les autres téléphones (ex. perte de plusieurs appareils).
create function public.admin_revoquer_tous() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  -- WHERE obligatoire : l'API Supabase refuse un UPDATE sans condition (safeupdate).
  update tri.config set generation = generation + 1 where id;
  update tri.appareils set generation = (select generation from tri.config) where user_id = auth.uid();
end $$;

-- Alertes (non bloquantes) : téléphones aux modifications anormalement nombreuses.
create function public.admin_alertes() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg tri.config := tri.config();
begin
  perform tri.exiger_admin();
  return coalesce((
    select jsonb_agg(jsonb_build_object('user_id', x.user_id, 'libelle', a.libelle, 'nombre', x.n) order by x.n desc)
    from (
      select user_id, sum(nombre)::int as n from tri.activite
      where heure > now() - v_cfg.fenetre_alerte_modifications - interval '1 hour'
      group by user_id
      having sum(nombre) >= v_cfg.seuil_alerte_modifications
    ) x left join tri.appareils a on a.user_id = x.user_id
  ), '[]'::jsonb);
end $$;

-- ADMINISTRATION (éditeur SQL Supabase uniquement, aucun droit client) :
--   select tri.definir_mot_de_passe_admin('mot de passe choisi');
-- Aucune longueur minimale imposée (choix validé) ; mot de passe non vide,
-- 200 caractères au plus. Toujours haché en bcrypt (coût 12), jamais stocké
-- en clair ; tentatives limitées et session de 12 h inchangées.
-- Toutes les sessions administrateur ouvertes sont fermées.
create function tri.definir_mot_de_passe_admin(p_nouveau text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_nouveau is null or btrim(p_nouveau) = '' or length(p_nouveau) > 200 then
    raise exception 'Le mot de passe administrateur ne peut pas être vide (200 caractères au plus).';
  end if;
  update tri.config set admin_hash = extensions.crypt(p_nouveau, extensions.gen_salt('bf', 12)) where id;
  update tri.appareils set admin_jusqua = null where admin_jusqua is not null;
  delete from tri.tentatives where type = 'admin';
end $$;

-- -----------------------------------------------------------------------------
-- Représentation des lignes
-- -----------------------------------------------------------------------------
-- Groupes de champs traités ATOMIQUEMENT (fusion / conflit par groupe).
create function tri.groupes(p_table text) returns jsonb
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

create function tri.sous_ensemble(p_ligne jsonb, p_champs jsonb) returns jsonb
language sql immutable set search_path = '' as $$
  select coalesce(jsonb_object_agg(c, p_ligne -> c), '{}'::jsonb)
  from jsonb_array_elements_text(p_champs) c
$$;

-- Ligne telle que transmise aux téléphones. Une ligne supprimée ne transporte
-- plus aucune donnée personnelle (identifiant, tournée, version seulement).
create function tri.ligne(p_table text, p_id uuid) returns jsonb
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

-- -----------------------------------------------------------------------------
-- Lecture incrémentale (curseur serveur)
-- -----------------------------------------------------------------------------
-- Pas STABLE : PostgREST exécuterait la fonction en LECTURE SEULE, or
-- `tri.exiger_acces()` met à jour la date de dernier accès de l'appareil.
-- Lecture commune : `p_tournee` NULL = toutes (ADMIN). Le périmètre est
-- TOUJOURS fourni par `tri.perimetre()`, jamais par le téléphone.
-- `p_plans` : plan des boîtes, transmis UNIQUEMENT aux versions qui le
-- connaissent (changements_depuis_v4) ; les autres ne reçoivent jamais
-- cette table (elles la prendraient pour des destinataires).
create function tri.changements(p_curseur bigint, p_limite integer, p_boites boolean, p_tournee uuid, p_plans boolean) returns jsonb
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

create function tri.changements(p_curseur bigint, p_limite integer, p_boites boolean, p_tournee uuid) returns jsonb
language sql security definer set search_path = '' as $$
  select tri.changements(p_curseur, p_limite, p_boites, p_tournee, false)
$$;

-- Anciennes versions de l'application : même périmètre. Sans tournée, une
-- erreur SANS verrouillage ('tournee-requise') : ces versions gardent leurs
-- modifications en attente jusqu'à leur mise à jour automatique.
create function tri.changements_ancienne_version(p_curseur bigint, p_limite integer, p_boites boolean) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  if v_perimetre = 'aucun' then
    raise exception 'tournee-requise';
  end if;
  return tri.changements(p_curseur, p_limite, p_boites, case when v_perimetre <> 'tout' then v_perimetre::uuid end);
end $$;

create function public.changements_depuis(p_curseur bigint, p_limite integer default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return tri.changements_ancienne_version(p_curseur, p_limite, false);
end $$;

-- Version 2 (application avec contrôle d'adresse) : inclut les boîtes aux
-- lettres. `changements_depuis` (sans boîtes) reste servie aux téléphones
-- pas encore mis à jour, qui ne connaissent pas cette table.
create function public.changements_depuis_v2(p_curseur bigint, p_limite integer default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return tri.changements_ancienne_version(p_curseur, p_limite, true);
end $$;

-- Version 3 : le téléphone annonce le périmètre qu'il CROIT avoir. S'il a
-- changé, aucune donnée n'est transmise : le nouveau périmètre est indiqué,
-- le téléphone sécurise ses modifications puis nettoie ses données locales.
create function public.changements_depuis_v3(p_curseur bigint, p_limite integer, p_perimetre text) returns jsonb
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
  return v_res || tri.changements(p_curseur, p_limite, true, case when v_perimetre <> 'tout' then v_perimetre::uuid end);
end $$;

-- Version 4 : version 3 + PLAN DES BOÎTES (table plan_colonnes).
create function public.changements_depuis_v4(p_curseur bigint, p_limite integer, p_perimetre text) returns jsonb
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

-- -----------------------------------------------------------------------------
-- Garde-fou contre les suppressions massives (imposé par le serveur)
-- -----------------------------------------------------------------------------
create function public.autoriser_suppression_massive(p_tournee uuid, p_nombre integer) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg tri.config := tri.config();
  v_jeton uuid;
  v_expire timestamptz := now() + v_cfg.validite_jeton_suppression;
begin
  perform tri.exiger_admin();
  if p_nombre is null or p_nombre < 1 then
    raise exception 'nombre-invalide';
  end if;
  if not exists (select 1 from tri.tournees where id = p_tournee and supprime_le is null) then
    raise exception 'tournee-introuvable';
  end if;
  insert into tri.autorisations_suppression (tournee_id, nombre, expire_le)
    values (p_tournee, p_nombre, v_expire) returning jeton into v_jeton;
  return jsonb_build_object('jeton', v_jeton, 'expire_le', v_expire);
end $$;

-- Lève 'suppression-massive' (détail JSON) si le lot, cumulé aux suppressions
-- récentes de la tournée, atteint le seuil sans autorisation valide.
create function tri.controler_suppressions(p_ops jsonb, p_jetons jsonb) returns void
language plpgsql security definer set search_path = '' as $$
declare
  v_cfg tri.config := tri.config();
  v_par_tournee jsonb := '{}'::jsonb;
  v_op jsonb;
  v_tournee uuid;
  v_n integer;
  k text;
  v_cumul integer;
  v_actifs integer;
  v_total integer;
  v_depuis timestamptz;
  v_jeton uuid;
begin
  for v_op in select * from jsonb_array_elements(p_ops) loop
    continue when v_op ->> 'type' <> 'supprimer';
    continue when tri.uuid_ou_null(v_op ->> 'op_id') is null or tri.uuid_ou_null(v_op ->> 'id') is null;
    continue when exists (select 1 from tri.operations where op_id = (v_op ->> 'op_id')::uuid);
    if v_op ->> 'table' = 'destinataires' then
      select tournee_id into v_tournee from tri.destinataires
        where id = (v_op ->> 'id')::uuid and supprime_le is null;
      v_n := case when v_tournee is null then 0 else 1 end;
    elsif v_op ->> 'table' = 'tournees' then
      v_tournee := (v_op ->> 'id')::uuid;
      select count(*) into v_n from tri.destinataires where tournee_id = v_tournee and supprime_le is null;
    else
      continue;
    end if;
    continue when v_tournee is null or v_n = 0;
    v_par_tournee := jsonb_set(
      v_par_tournee, array[v_tournee::text],
      to_jsonb(coalesce((v_par_tournee ->> v_tournee::text)::integer, 0) + v_n)
    );
  end loop;

  for k, v_n in select key, value::integer from jsonb_each_text(v_par_tournee) loop
    v_tournee := k::uuid;
    select max(utilise_le) into v_depuis from tri.autorisations_suppression
      where tournee_id = v_tournee and utilise_le is not null;
    v_depuis := greatest(now() - v_cfg.fenetre_suppressions, coalesce(v_depuis, '-infinity'));
    select coalesce(sum(nombre), 0) into v_cumul from tri.suppressions
      where tournee_id = v_tournee and le > v_depuis;
    select count(*) into v_actifs from tri.destinataires where tournee_id = v_tournee and supprime_le is null;
    v_total := v_cumul + v_n;
    if v_total >= v_cfg.seuil_suppressions
       or (v_total >= v_cfg.seuil_pourcentage_minimum
           and v_total * 100.0 >= v_cfg.seuil_pourcentage * (v_actifs + v_cumul)) then
      select a.jeton into v_jeton from tri.autorisations_suppression a
        where a.tournee_id = v_tournee and a.utilise_le is null and a.expire_le > now()
          and a.nombre >= v_n
          and a.jeton in (select (j #>> '{}')::uuid from jsonb_array_elements(coalesce(p_jetons, '[]'::jsonb)) j)
        limit 1;
      if v_jeton is null then
        raise exception 'suppression-massive'
          using detail = jsonb_build_object('tournee_id', v_tournee, 'nombre', v_n, 'cumul', v_cumul)::text;
      end if;
      update tri.autorisations_suppression set utilise_le = now() where jeton = v_jeton;
      insert into tri.suppressions (tournee_id, nombre, autorisee) values (v_tournee, v_n, true);
    else
      insert into tri.suppressions (tournee_id, nombre, autorisee) values (v_tournee, v_n, false);
    end if;
  end loop;
end $$;

-- -----------------------------------------------------------------------------
-- Application d'une opération (création, modification, suppression)
-- -----------------------------------------------------------------------------
create function tri.appliquer_operation(p_op jsonb) returns jsonb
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

-- Lot d'opérations : UNE transaction, écritures sérialisées (curseur fiable),
-- garde-fou de suppression massive, idempotence par opération.
-- Retrait d'un occupant par un facteur : uniquement la suppression d'UN
-- destinataire actif rattaché à la boîte indiquée (un destinataire sans
-- boîte forme sa propre boîte, désignée par son identifiant), sous le
-- plafond journalier.
create function tri.retrait_autorise(p_op jsonb) returns boolean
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

-- Vrai si l'opération vise une fiche effacée, ou une tournée effacée.
create function tri.est_efface(p_op jsonb) returns boolean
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

-- SUPPRESSION DÉFINITIVE d'une tournée (ADMIN) : tournée, rues, destinataires
-- et données associées (historique des conflits, garde-fous) EFFACÉS sans
-- corbeille ni copie. Seuls des identifiants subsistent (pierres tombales
-- « effacement ») pour que les téléphones, y compris hors connexion,
-- l'appliquent à leur prochaine synchronisation et ne la recréent jamais.
-- La dernière tournée active ne peut pas être supprimée.
create function public.admin_supprimer_tournee_definitivement(p_tournee uuid) returns jsonb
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

create function public.appliquer_operations(p_lot jsonb) returns jsonb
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

-- -----------------------------------------------------------------------------
-- Historique des conflits, corbeille, restauration
-- -----------------------------------------------------------------------------
create function public.conflits_depuis(p_id bigint) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  return coalesce((
    select jsonb_agg(to_jsonb(c) order by c.id) from (
      select * from tri.conflits
      where id > coalesce(p_id, 0) and (v_perimetre = 'tout' or tournee_id::text = v_perimetre)
      order by id limit 500
    ) c
  ), '[]'::jsonb);
end $$;

-- Anomalies encore présentes sur le serveur (dans le périmètre de l'appelant) :
-- une anomalie supprimée par l'administrateur disparaît de tous les téléphones.
create function public.conflits_presents(p_ids bigint[]) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_perimetre text;
begin
  perform tri.exiger_acces();
  v_perimetre := tri.perimetre();
  return coalesce((
    select jsonb_agg(c.id) from tri.conflits c
    where c.id = any(p_ids) and (v_perimetre = 'tout' or c.tournee_id::text = v_perimetre)
  ), '[]'::jsonb);
end $$;

-- ADMIN : suppression en masse d'anomalies DÉSIGNÉES (jamais « tout » à
-- l'aveugle : une anomalie arrivée entre-temps est conservée). Aucune fiche,
-- rue, boîte ni tournée n'est modifiée. Liste vide : simple contrôle du droit.
create function public.admin_supprimer_conflits(p_ids bigint[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
begin
  perform tri.exiger_admin();
  delete from tri.conflits where id = any(p_ids);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

create function public.corbeille(p_tournee uuid) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  return coalesce((
    select jsonb_agg(to_jsonb(d) order by d.supprime_le desc)
    from tri.destinataires d
    where d.tournee_id = p_tournee and d.supprime_le is not null
  ), '[]'::jsonb);
end $$;

create function public.restaurer(p_table text, p_id uuid) returns jsonb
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

-- Purge de la corbeille (planifiée, voir 0002) : au-delà de la durée de
-- conservation, la fiche est effacée et seule une pierre tombale subsiste.
create function tri.purger() returns jsonb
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

-- -----------------------------------------------------------------------------
-- RÔLE ROULEUR (contenu de la migration 0016, identique) : toutes les
-- tournées, droits d'un facteur, aucun droit d'administration.
-- -----------------------------------------------------------------------------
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

-- -----------------------------------------------------------------------------
-- Droits : uniquement les fonctions publiques ci-dessous, uniquement pour le
-- rôle `authenticated` (sessions anonymes Supabase comprises). Supabase
-- accorde par défaut l'exécution des nouvelles fonctions à `anon` : retiré.
-- -----------------------------------------------------------------------------
revoke all on all tables in schema tri from public;
revoke all on all sequences in schema tri from public;
revoke execute on all functions in schema tri from public;

do $$
declare
  f text;
begin
  foreach f in array array[
    'public.inscrire_appareil(text)',
    'public.etat_acces()',
    'public.inscrire_appareil_tournee(text, uuid)',
    'public.tournees_pour_inscription(text)',
    'public.tournees_a_choisir()',
    'public.choisir_tournee(uuid)',
    'public.admin_affecter_tournee(uuid, uuid)',
    'public.changements_depuis_v3(bigint, integer, text)',
    'public.changements_depuis_v4(bigint, integer, text)',
    'public.admin_ouvrir_session(text)',
    'public.admin_fermer_session()',
    'public.admin_creer_invitation(text)',
    'public.admin_invitation_utilisee(text)',
    'public.admin_appareils()',
    'public.admin_revoquer_appareil(uuid)',
    'public.admin_revoquer_tous()',
    'public.admin_alertes()',
    'public.admin_supprimer_tournee_definitivement(uuid)',
    'public.changements_depuis(bigint, integer)',
    'public.changements_depuis_v2(bigint, integer)',
    'public.autoriser_suppression_massive(uuid, integer)',
    'public.appliquer_operations(jsonb)',
    'public.conflits_depuis(bigint)',
    'public.conflits_presents(bigint[])',
    'public.admin_supprimer_conflits(bigint[])',
    'public.corbeille(uuid)',
    'public.restaurer(text, uuid)',
    'public.admin_fusionner_destinataires(jsonb)',
    'public.admin_annuler_fusion_destinataires(uuid, boolean)',
    'public.admin_fusions_destinataires(uuid)',
    'public.admin_creer_invitation_role(text, text)',
    'public.admin_definir_role(uuid, text, uuid)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;
