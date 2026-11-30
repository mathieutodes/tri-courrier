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
  truncate tri.destinataires, tri.rues, tri.tournees, tri.pierres_tombales, tri.conflits,
           tri.operations, tri.suppressions, tri.autorisations_suppression, tri.appareils,
           tri.tentatives restart identity cascade;
  alter sequence tri.seq_modifications restart;
  update tri.config set
    code_hash = null, generation = 0, corbeille_jours = 30, seuil_suppressions = 20,
    seuil_pourcentage = 10, seuil_pourcentage_minimum = 5, fenetre_suppressions = '24 hours',
    max_echecs_appareil = 5, fenetre_echecs = '15 minutes', max_echecs_global = 100,
    fenetre_echecs_global = '1 hour', validite_jeton_suppression = '10 minutes',
    duree_inactivite_max = '90 days';
`;

export const CODE_TEST = 'code-commun-fictif-2027';

export class ErreurSql extends Error {
  readonly detail: string | undefined;
  constructor(message: string, detail?: string) {
    super(message);
    this.name = 'ErreurSql';
    this.detail = detail;
  }
}

const FONCTIONS = new Set([
  'valider_code',
  'etat_acces',
  'changements_depuis',
  'autoriser_suppression_massive',
  'appliquer_operations',
  'conflits_depuis',
  'corbeille',
  'restaurer',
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
  const err = e as { message?: string; detail?: string };
  return new ErreurSql(err.message ?? String(e), err.detail);
}

/** Serveur partagé par un fichier de test (réinitialisé entre les tests). */
export async function serveurDeTest(): Promise<ServeurPglite> {
  instance ??= demarrer();
  return envelopper(await instance);
}

/**
 * Serveur simulé DANS LE NAVIGATEUR (mode de test, développement uniquement),
 * persistant dans IndexedDB : il survit aux rechargements de la page.
 * Code commun de test : `CODE_TEST`. Un seul appareil (pas de partage réel).
 */
export async function ouvrirServeurNavigateur(dataDir = 'idb://tri-courrier-serveur-simule'): Promise<ServeurPglite> {
  const pg = await PGlite.create({ dataDir, extensions: { pgcrypto } });
  const deja = (await pg.query<{ ok: boolean }>(`select to_regclass('tri.config') is not null as ok`)).rows[0].ok;
  if (!deja) {
    await pg.exec(ENVIRONNEMENT_SUPABASE);
    await pg.exec(migration);
    await pg.query(`select tri.definir_code($1)`, [CODE_TEST]);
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
      await pg.query(`select tri.definir_code($1)`, [CODE_TEST]);
    },
  };
}
