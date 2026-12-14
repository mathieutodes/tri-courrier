-- =============================================================================
-- Tri Courrier — migration 0013 : AJOUT RAPIDE, création de rue par un facteur.
-- Additive, idempotente (rejouable sans effet indésirable). Un téléphone de
-- facteur peut CRÉER une rue dans SA tournée (et uniquement la sienne :
-- l'isolation des tournées est vérifiée avant, comme pour toute opération),
-- afin d'enregistrer les destinataires d'une adresse nouvelle. Renommer ou
-- supprimer une rue, créer ou modifier une tournée restent réservés à
-- l'administrateur. Aucune donnée existante n'est lue ni modifiée.
-- =============================================================================
begin;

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

revoke execute on function public.appliquer_operations(jsonb) from public, anon;
grant execute on function public.appliquer_operations(jsonb) to authenticated;

commit;
