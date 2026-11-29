-- =============================================================================
-- Tri Courrier — migration 0002 : tâches planifiées PROPRES À SUPABASE.
-- Non exécutée dans les tests locaux (dépend du schéma `auth` et de pg_cron
-- fournis par Supabase). À appliquer après 0001, lors de l'étape d'intégration.
-- =============================================================================

create extension if not exists pg_cron;

-- Sessions anonymes jamais autorisées (ou révoquées) depuis plus de 7 jours :
-- supprimées (aucune donnée personnelle n'y est attachée).
create function tri.purger_sessions_anonymes() returns integer
language plpgsql security definer set search_path = '' as $$
declare
  n integer;
begin
  delete from auth.users u
  where u.is_anonymous
    and u.created_at < now() - interval '7 days'
    and not exists (select 1 from tri.appareils a where a.user_id = u.id);
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function tri.purger_sessions_anonymes() from public;

-- Corbeille (durée : tri.config.corbeille_jours) et nettoyages : chaque nuit.
select cron.schedule('tri-purge-corbeille', '17 3 * * *', $$ select tri.purger(); $$);
select cron.schedule('tri-purge-sessions-anonymes', '37 3 * * *', $$ select tri.purger_sessions_anonymes(); $$);
