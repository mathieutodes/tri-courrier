-- =============================================================================
-- Tri Courrier — migration 0005 : statut d'une invitation (ADMIN), pour un
-- serveur déjà installé. STRICTEMENT ADDITIVE et idempotente : une fonction de
-- lecture ; aucune donnée, fonction ou permission existante modifiée.
-- =============================================================================

-- Cette invitation PRÉCISE a-t-elle servi ? Désignée par l'empreinte SHA-256
-- de son jeton (déjà conservée ici) : le jeton ne circule jamais. ADMIN seul.
create or replace function public.admin_invitation_utilisee(p_empreinte text) returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  perform tri.exiger_admin();
  return exists (
    select 1 from tri.invitations i where i.jeton_hash = p_empreinte and i.utilise_le is not null
  );
end $$;

revoke execute on function public.admin_invitation_utilisee(text) from public, anon;
grant execute on function public.admin_invitation_utilisee(text) to authenticated;
