-- =============================================================================
-- Tri Courrier — migration 0006 : chaque téléphone de facteur est affecté à
-- UNE tournée, isolation imposée par le serveur. Pour un serveur installé.
-- ADDITIVE et idempotente : une colonne facultative et des fonctions ; aucune
-- donnée, aucun appareil ni aucun droit ADMIN modifié. Aucun téléphone n'est
-- affecté d'office : les facteurs déjà inscrits choisissent leur tournée.
-- =============================================================================

begin;

alter table tri.appareils add column if not exists tournee_id uuid;

-- -----------------------------------------------------------------------------
-- PÉRIMÈTRE d'un téléphone, décidé ICI seulement (jamais d'après un
-- identifiant envoyé par le téléphone) :
--   'tout'  : session ADMIN valide ;
--   <uuid>  : tournée d'affectation, tant qu'elle existe ;
--   'aucun' : aucune tournée (ou tournée supprimée) -> aucune donnée.
-- -----------------------------------------------------------------------------
create or replace function tri.tournee_affectee() returns uuid
language sql stable security definer set search_path = '' as $$
  select t.id from tri.appareils a join tri.tournees t on t.id = a.tournee_id
  where a.user_id = auth.uid() and t.supprime_le is null and tri.est_autorise()
$$;

create or replace function tri.perimetre() returns text
language sql stable security definer set search_path = '' as $$
  select case when tri.est_admin() then 'tout' else coalesce(tri.tournee_affectee()::text, 'aucun') end
$$;

-- Tournée RÉELLE d'un enregistrement (supprimé compris), ou NULL.
create or replace function tri.tournee_reelle(p_table text, p_id uuid) returns uuid
language sql stable security definer set search_path = '' as $$
  select coalesce(
    case p_table
      when 'tournees' then (select id from tri.tournees where id = p_id)
      when 'rues' then (select tournee_id from tri.rues where id = p_id)
      when 'destinataires' then (select tournee_id from tri.destinataires where id = p_id)
      when 'boites' then (select tournee_id from tri.boites where id = p_id)
    end,
    (select tournee_id from tri.pierres_tombales where table_nom = p_table and id = p_id)
  )
$$;

-- Liste de choix : identifiants et noms SEULEMENT.
create or replace function tri.liste_tournees() returns jsonb
language sql stable security definer set search_path = '' as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'nom', nom) order by nom), '[]'::jsonb)
  from tri.tournees where supprime_le is null
$$;

-- Limitation des tentatives d'inscription (NULL : autorisé).
create or replace function tri.blocage_inscription() returns text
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

-- Tournées proposées au détenteur d'une invitation VALIDE : l'invitation
-- n'est pas consommée ; un jeton faux est compté comme une tentative.
create or replace function public.tournees_pour_inscription(p_jeton text) returns jsonb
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
create or replace function public.inscrire_appareil_tournee(p_jeton text, p_tournee uuid) returns jsonb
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
create or replace function public.tournees_a_choisir() returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_acces();
  if tri.tournee_affectee() is not null then
    return jsonb_build_object('ok', false, 'raison', 'deja-affecte');
  end if;
  return jsonb_build_object('ok', true, 'tournees', tri.liste_tournees());
end $$;

create or replace function public.choisir_tournee(p_tournee uuid) returns jsonb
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
create or replace function public.admin_affecter_tournee(p_user_id uuid, p_tournee uuid) returns void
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

create or replace function public.etat_acces() returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'session', auth.uid() is not null,
    'autorise', tri.est_autorise(),
    'admin', tri.est_admin(),
    'admin_jusqua', (select admin_jusqua from tri.appareils where user_id = auth.uid() and admin_jusqua > now()),
    'tournee_id', tri.tournee_affectee()
  )
$$;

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
      'tournee_id', a.tournee_id, 'tournee_nom', t.nom,
      'tournee_supprimee', a.tournee_id is not null and t.id is null
    ) order by a.autorise_le)
    from tri.appareils a cross join tri.config c
    left join tri.tournees t on t.id = a.tournee_id and t.supprime_le is null
  ), '[]'::jsonb);
end $$;

-- Lecture commune : `p_tournee` NULL = toutes (ADMIN). Le périmètre est
-- TOUJOURS fourni par `tri.perimetre()`, jamais par le téléphone.
create or replace function tri.changements(p_curseur bigint, p_limite integer, p_boites boolean, p_tournee uuid) returns jsonb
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
    union all select table_nom, id, seq from tri.pierres_tombales
      where seq > p_curseur and (p_boites or table_nom <> 'boites') and (p_tournee is null or tournee_id = p_tournee)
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

-- Anciennes versions de l'application : même périmètre. Sans tournée, une
-- erreur SANS verrouillage ('tournee-requise') : ces versions gardent leurs
-- modifications en attente jusqu'à leur mise à jour automatique.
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
  return tri.changements(p_curseur, p_limite, p_boites, case when v_perimetre <> 'tout' then v_perimetre::uuid end);
end $$;

create or replace function public.changements_depuis(p_curseur bigint, p_limite integer default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return tri.changements_ancienne_version(p_curseur, p_limite, false);
end $$;

create or replace function public.changements_depuis_v2(p_curseur bigint, p_limite integer default 500) returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  return tri.changements_ancienne_version(p_curseur, p_limite, true);
end $$;

-- Version 3 : le téléphone annonce le périmètre qu'il CROIT avoir. S'il a
-- changé, aucune donnée n'est transmise : le nouveau périmètre est indiqué,
-- le téléphone sécurise ses modifications puis nettoie ses données locales.
create or replace function public.changements_depuis_v3(p_curseur bigint, p_limite integer, p_perimetre text) returns jsonb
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
    if not v_admin and not v_retrait and (v_op ->> 'type' = 'supprimer' or v_op ->> 'table' in ('tournees', 'rues')) then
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
      where id > coalesce(p_id, 0) and (v_perimetre = 'tout' or tournee_id::text = v_perimetre)
      order by id limit 500
    ) c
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
    'public.etat_acces()',
    'public.admin_appareils()',
    'public.changements_depuis(bigint, integer)',
    'public.changements_depuis_v2(bigint, integer)',
    'public.appliquer_operations(jsonb)',
    'public.conflits_depuis(bigint)',
    'public.inscrire_appareil_tournee(text, uuid)',
    'public.tournees_pour_inscription(text)',
    'public.tournees_a_choisir()',
    'public.choisir_tournee(uuid)',
    'public.admin_affecter_tournee(uuid, uuid)',
    'public.changements_depuis_v3(bigint, integer, text)'
  ] loop
    execute format('revoke execute on function %s from public, anon', f);
    execute format('grant execute on function %s to authenticated', f);
  end loop;
end $$;

commit;
