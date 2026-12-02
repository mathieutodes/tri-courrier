-- =============================================================================
-- Tri Courrier — migration 0007 : retrait d'accès d'un téléphone, pour un
-- serveur déjà installé. Idempotente : UNE fonction remplacée (mêmes droits,
-- ADMIN seul) ; aucune donnée ni aucun appareil modifié.
--  - le téléphone ADMIN utilisé ne peut pas se retirer lui-même ;
--  - un appareil inconnu est signalé ; un second retrait garde la date du premier.
-- =============================================================================

create or replace function public.admin_revoquer_appareil(p_user_id uuid) returns void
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

revoke execute on function public.admin_revoquer_appareil(uuid) from public, anon;
grant execute on function public.admin_revoquer_appareil(uuid) to authenticated;
