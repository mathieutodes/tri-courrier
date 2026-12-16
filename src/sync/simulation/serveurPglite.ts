/**
 * Serveur SIMULÉ pour les tests : la VRAIE migration SQL
 * (supabase/migrations/0001_tri_courrier.sql) exécutée dans PostgreSQL en
 * mémoire (PGlite), avec un environnement reproduisant Supabase :
 *  - rôles `anon` et `authenticated` ;
 *  - `auth.uid()` lu depuis les « claims » du jeton (comme Supabase) ;
 *  - droits accordés PAR DÉFAUT par Supabase aux nouvelles fonctions du
 *    schéma public (pour vérifier que la migration les retire bien).
 * Aucun serveur distant. Données fictives uniquement.
 */
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import migration from '../../../supabase/migrations/0001_tri_courrier.sql?raw';
import migration0016 from '../../../supabase/migrations/0016_role_rouleur.sql?raw';

const ENVIRONNEMENT_SUPABASE = `
  create schema extensions;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public to anon, authenticated;
  alter default privileges in schema public grant execute on functions to anon, authenticated;
  create schema auth;
  grant usage on schema auth to anon, authenticated;
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(current_setting('request.jwt.claims', true)::jsonb ->> 'sub', '')::uuid
  $$;
`;

const REINITIALISATION = `
  truncate tri.destinataires, tri.boites, tri.journal_retraits, tri.rues, tri.tournees, tri.pierres_tombales, tri.conflits,
           tri.operations, tri.suppressions, tri.autorisations_suppression, tri.appareils,
           tri.tentatives restart identity cascade;
  alter sequence tri.seq_modifications restart;
  truncate tri.invitations, tri.activite;
  update tri.config set
    admin_hash = null, generation = 1, corbeille_jours = 30, seuil_suppressions = 20,
    seuil_pourcentage = 10, seuil_pourcentage_minimum = 5, fenetre_suppressions = '24 hours',
    max_echecs_appareil = 5, fenetre_echecs = '15 minutes', max_echecs_global = 100,
    fenetre_echecs_global = '1 hour', validite_jeton_suppression = '10 minutes',
    duree_inactivite_max = '90 days', duree_session_admin = '12 hours', max_echecs_admin = 5,
    fenetre_echecs_admin = '15 minutes', max_echecs_admin_global = 20,
    fenetre_echecs_admin_global = '1 hour', duree_invitation = '15 minutes',
    seuil_alerte_modifications = 200, fenetre_alerte_modifications = '1 hour', max_retraits_jour = 40;
`;

/** Mot de passe administrateur FICTIF (tests et mode simulé uniquement). */
export const MOT_DE_PASSE_ADMIN_TEST = 'admin-fictif-2027-tri-courrier';

export class ErreurSql extends Error {
  readonly detail: string | undefined;
  readonly code: string | undefined;
  constructor(message: string, detail?: string, code?: string) {
    super(message);
    this.code = code;
    this.name = 'ErreurSql';
    this.detail = detail;
  }
}

const FONCTIONS = new Set([
  'inscrire_appareil',
  'etat_acces',
  'tournees_pour_inscription',
  'inscrire_appareil_tournee',
  'tournees_a_choisir',
  'choisir_tournee',
  'admin_affecter_tournee',
  'changements_depuis_v3',
  'changements_depuis_v4',
  'admin_ouvrir_session',
  'admin_fermer_session',
  'admin_creer_invitation',
  'admin_invitation_utilisee',
  'admin_appareils',
  'admin_revoquer_appareil',
  'admin_revoquer_tous',
  'admin_alertes',
  'admin_supprimer_tournee_definitivement',
  'changements_depuis',
  'changements_depuis_v2',
  'autoriser_suppression_massive',
  'appliquer_operations',
  'conflits_depuis',
  'conflits_presents',
  'admin_supprimer_conflits',
  'corbeille',
  'restaurer',
  'admin_fusionner_destinataires',
  'admin_annuler_fusion_destinataires',
  'admin_fusions_destinataires',
  'admin_creer_invitation_role',
  'admin_definir_role',
]);

type Requete = (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>;

export interface ServeurPglite {
  pg: PGlite;
  /** Appel d'une fonction publique, comme le ferait l'API Supabase (RPC). */
  rpc(session: string | null, fonction: string, args?: unknown[], role?: 'authenticated' | 'anon'): Promise<unknown>;
  /** Requête SQL brute sous un rôle client (tests d'accès direct). */
  requeteClient(session: string | null, sql: string, role?: 'authenticated' | 'anon'): Promise<unknown[]>;
  /** Administration (éditeur SQL Supabase). */
  admin(sql: string, params?: unknown[]): Promise<Record<string, unknown>[]>;
  reinitialiser(): Promise<void>;
}

let instance: Promise<PGlite> | null = null;

async function demarrer(): Promise<PGlite> {
  const pg = await PGlite.create({ extensions: { pgcrypto } });
  await pg.exec(ENVIRONNEMENT_SUPABASE);
  await pg.exec(migration);
  return pg;
}

function versErreur(e: unknown): ErreurSql {
  const err = e as { message?: string; detail?: string; code?: string };
  return new ErreurSql(err.message ?? String(e), err.detail, err.code);
}

/** Serveur partagé par un fichier de test (réinitialisé entre les tests). */
export async function serveurDeTest(): Promise<ServeurPglite> {
  instance ??= demarrer();
  return envelopper(await instance);
}

/**
 * Serveur simulé DANS LE NAVIGATEUR (mode de test, développement uniquement),
 * persistant dans IndexedDB : il survit aux rechargements de la page.
 * Mot de passe administrateur de test : `MOT_DE_PASSE_ADMIN_TEST`. Un seul
 * appareil (pas de partage réel).
 */
export async function ouvrirServeurNavigateur(dataDir = 'idb://tri-courrier-serveur-simule-v2'): Promise<ServeurPglite> {
  const pg = await PGlite.create({ dataDir, extensions: { pgcrypto } });
  const deja = (await pg.query<{ ok: boolean }>(`select to_regclass('tri.config') is not null as ok`)).rows[0].ok;
  if (!deja) {
    await pg.exec(ENVIRONNEMENT_SUPABASE);
    await pg.exec(migration);
    await pg.query(`select tri.definir_mot_de_passe_admin($1)`, [MOT_DE_PASSE_ADMIN_TEST]);
  } else {
    // Serveur simulé créé par une version antérieure : migration additive, rejouable.
    await pg.exec(migration0016);
  }
  return envelopper(pg);
}

function envelopper(pg: PGlite): ServeurPglite {
  async function sousRole<T>(
    session: string | null,
    role: 'authenticated' | 'anon',
    travail: (q: Requete) => Promise<T>,
  ): Promise<T> {
    try {
      return await pg.transaction(async (tx) => {
        const claims = session ? { sub: session, role } : { role };
        await tx.query(`select set_config('request.jwt.claims', $1, true)`, [JSON.stringify(claims)]);
        await tx.query(`set local role ${role === 'anon' ? 'anon' : 'authenticated'}`);
        return travail((sql, params) => tx.query(sql, params) as Promise<{ rows: Record<string, unknown>[] }>);
      });
    } catch (e) {
      throw versErreur(e);
    }
  }

  return {
    pg,
    rpc(session, fonction, args = [], role = 'authenticated') {
      if (!FONCTIONS.has(fonction)) throw new Error(`Fonction inconnue : ${fonction}`);
      const params = args.map((_, i) => `$${i + 1}`).join(', ');
      return sousRole(session, role, async (q) => {
        // Comme PostgREST (Supabase) : une fonction déclarée STABLE ou
        // IMMUTABLE est exécutée dans une transaction en LECTURE SEULE.
        const [v] = (
          await q(
            `select p.provolatile from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = $1`,
            [fonction],
          )
        ).rows;
        if (v && v.provolatile !== 'v') await q('set transaction read only');
        const r = await q(`select public.${fonction}(${params}) as r`, args);
        return r.rows[0].r;
      });
    },
    requeteClient(session, sql, role = 'authenticated') {
      return sousRole(session, role, async (q) => (await q(sql)).rows);
    },
    async admin(sql, params) {
      try {
        return (await pg.query(sql, params)).rows as Record<string, unknown>[];
      } catch (e) {
        throw versErreur(e);
      }
    },
    async reinitialiser() {
      await pg.exec(REINITIALISATION);
      await pg.query(`select tri.definir_mot_de_passe_admin($1)`, [MOT_DE_PASSE_ADMIN_TEST]);
    },
  };
}
