/**
 * Mode de synchronisation, déterminé au démarrage :
 *  - `local` (par défaut) : aucune configuration Supabase -> l'application
 *    fonctionne exactement comme avant, 100 % sur l'appareil ;
 *  - `supabase` : URL (https) ET clé « anon » fournies au build
 *    (VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY) ;
 *  - `simule` : DÉVELOPPEMENT UNIQUEMENT (VITE_SYNC_MODE=simule) — serveur
 *    simulé dans le navigateur, pour tester les écrans sans serveur réel.
 */
export type ModeSync = 'local' | 'supabase' | 'simule';

export interface Configuration {
  mode: ModeSync;
  supabase?: { url: string; cleAnon: string };
}

export function lireConfiguration(env: Record<string, unknown> = import.meta.env): Configuration {
  if (env.DEV === true && env.VITE_SYNC_MODE === 'simule') return { mode: 'simule' };
  const url = String(env.VITE_SUPABASE_URL ?? '').trim();
  const cleAnon = String(env.VITE_SUPABASE_ANON_KEY ?? '').trim();
  if (url !== '' && cleAnon !== '' && /^https:\/\/[^\s/]+/.test(url)) {
    return { mode: 'supabase', supabase: { url, cleAnon } };
  }
  return { mode: 'local' };
}
