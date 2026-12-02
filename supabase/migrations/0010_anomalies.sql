-- =============================================================================
-- Tri Courrier — migration 0010 : suppression en masse des anomalies (ADMIN) et
-- correction des UPDATE sans condition, refusés par l'API Supabase
-- (« UPDATE requires a WHERE clause »). Idempotente. Ne modifie AUCUNE donnée.
-- =============================================================================
begin;

create or replace function public.admin_revoquer_tous() returns void
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  -- WHERE obligatoire : l'API Supabase refuse un UPDATE sans condition (safeupdate).
  update tri.config set generation = generation + 1 where id;
  update tri.appareils set generation = (select generation from tri.config) where user_id = auth.uid();
end $$;

create or replace function tri.definir_mot_de_passe_admin(p_nouveau text) returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_nouveau is null or btrim(p_nouveau) = '' or length(p_nouveau) > 200 then
    raise exception 'Le mot de passe administrateur ne peut pas être vide (200 caractères au plus).';
  end if;
  update tri.config set admin_hash = extensions.crypt(p_nouveau, extensions.gen_salt('bf', 12)) where id;
  update tri.appareils set admin_jusqua = null where admin_jusqua is not null;
  delete from tri.tentatives where type = 'admin';
end $$;

-- Anomalies encore présentes sur le serveur (dans le périmètre de l'appelant) :
-- une anomalie supprimée par l'administrateur disparaît de tous les téléphones.
create or replace function public.conflits_presents(p_ids bigint[]) returns jsonb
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
create or replace function public.admin_supprimer_conflits(p_ids bigint[]) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  v_n integer;
begin
  perform tri.exiger_admin();
  delete from tri.conflits where id = any(p_ids);
  get diagnostics v_n = row_count;
  return v_n;
end $$;

revoke execute on function tri.definir_mot_de_passe_admin(text) from public;
revoke execute on function public.conflits_presents(bigint[]) from public, anon;
revoke execute on function public.admin_supprimer_conflits(bigint[]) from public, anon;
grant execute on function public.conflits_presents(bigint[]) to authenticated;
grant execute on function public.admin_supprimer_conflits(bigint[]) to authenticated;

commit;
