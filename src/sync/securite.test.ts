import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CODE_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';

/**
 * Vérifications de SÉCURITÉ (en complément de serveur.sql.test.ts) :
 * contournement du code commun, fonctions privilégiées, garde-fous,
 * secrets et données personnelles dans le code et les journaux.
 */

let s: ServeurPglite;
const TEL = '11111111-1111-4111-8111-111111111111';
const INTRUS = '99999999-9999-4999-8999-999999999999';
const T = 'aaaaaaaa-0000-4000-8000-000000000001';

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  expect(await s.rpc(TEL, 'valider_code', [CODE_TEST])).toEqual({ ok: true });
  await s.rpc(TEL, 'appliquer_operations', [
    JSON.stringify({ operations: [{ op_id: 'cccccccc-0000-4000-8000-000000000001', type: 'creer', table: 'tournees', id: T, valeurs: { id: T, nom: 'Tournée 21' } }] }),
  ]);
});

describe('Contournement du code commun et des fonctions privilégiées', () => {
  it.each([
    'select tri.purger()',
    `select tri.definir_code('pirate-pirate-pirate')`,
    `select tri.appliquer_operation('{}'::jsonb)`,
    `select tri.controler_suppressions('[]'::jsonb, '[]'::jsonb)`,
    `select tri.ligne('tournees', gen_random_uuid())`,
    'select tri.est_autorise()',
    'select tri.exiger_acces()',
    'select * from tri.appareils',
    `insert into tri.appareils (user_id, generation) values ('${INTRUS}', 1)`,
    'delete from tri.destinataires',
    'update tri.config set seuil_suppressions = 100000',
    'truncate tri.tournees',
  ])('« %s » est refusé même pour un appareil autorisé', async (sql) => {
    await expect(s.requeteClient(TEL, sql)).rejects.toThrow(/permission denied/);
  });

  it('un appareil non autorisé ne peut ni lire, ni écrire, ni obtenir un jeton de suppression', async () => {
    await expect(s.rpc(INTRUS, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(INTRUS, 'autoriser_suppression_massive', [T, 1])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(INTRUS, 'restaurer', ['tournees', T])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(INTRUS, 'corbeille', [T])).rejects.toThrow('acces-refuse');
  });

  it('le rôle anon n’a accès à aucune fonction', async () => {
    for (const f of ['valider_code', 'etat_acces', 'changements_depuis', 'conflits_depuis']) {
      const args = f === 'valider_code' ? [CODE_TEST] : f === 'etat_acces' ? [] : [0, 10];
      await expect(s.rpc(null, f, f === 'conflits_depuis' ? [0] : args, 'anon')).rejects.toThrow(/permission denied/);
    }
  });

  it('garde-fou : un jeton inventé ou destiné à une autre tournée est refusé', async () => {
    const ops = Array.from({ length: 20 }, (_, i) => ({
      op_id: `cccccccc-0000-4000-8000-0000000001${String(i).padStart(2, '0')}`,
      type: 'creer',
      table: 'destinataires',
      id: `dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`,
      valeurs: { id: `dddddddd-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`, tournee_id: T, nom: 'FICTIF', adresse: '1 Rue Test', colonne: 1 },
    }));
    await s.rpc(TEL, 'appliquer_operations', [JSON.stringify({ operations: ops })]);
    const suppressions = ops.map((o, i) => ({ op_id: `eeeeeeee-0000-4000-8000-0000000000${String(i).padStart(2, '0')}`, type: 'supprimer', table: 'destinataires', id: o.id }));
    await expect(
      s.rpc(TEL, 'appliquer_operations', [JSON.stringify({ operations: suppressions, jetons_suppression: ['ffffffff-0000-4000-8000-000000000000'] })]),
    ).rejects.toThrow('suppression-massive');
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is not null')).toEqual([{ n: 0 }]);
  });

  it('une opération mal formée est refusée seule, sans bloquer le lot', async () => {
    const r = (await s.rpc(TEL, 'appliquer_operations', [
      JSON.stringify({
        operations: [
          { op_id: 'pas-un-uuid', type: 'creer', table: 'destinataires', id: 'id-ancien', valeurs: {} },
          { op_id: 'cccccccc-0000-4000-8000-000000000999', type: 'creer', table: 'inconnue', id: T, valeurs: {} },
          { op_id: 'cccccccc-0000-4000-8000-000000000998', type: 'modifier', table: 'tournees', id: T, avant: { nom: 'Tournée 21' }, apres: { nom: 'Tournée 21 bis' } },
        ],
      }),
    ])) as { resultats: { statut: string; message?: string }[] };
    expect(r.resultats.map((x) => x.statut)).toEqual(['refuse', 'refuse', 'applique']);
    expect(r.resultats[0].message).toBe('operation-invalide');
  });
});

// ---------- Code source : secrets, journaux ----------

function fichiersSource(dir: string): string[] {
  return readdirSync(dir).flatMap((nom) => {
    const chemin = join(dir, nom);
    if (statSync(chemin).isDirectory()) {
      // Code de test / simulation (développement uniquement, jamais publié).
      return nom === 'simulation' || nom === 'test' ? [] : fichiersSource(chemin);
    }
    return /\.(ts|tsx)$/.test(nom) && !/\.test\.tsx?$/.test(nom) && nom !== 'testSupport.ts' ? [chemin] : [];
  });
}

describe('Code de l’application', () => {
  const sources = fichiersSource(join(process.cwd(), 'src')).map((f) => ({ f, texte: readFileSync(f, 'utf8') }));

  it('aucun secret : ni clé service_role, ni jeton, ni code d’accès', () => {
    for (const { f, texte } of sources) {
      expect(texte, f).not.toMatch(/service_role|sb_secret_|eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{10,}/);
      expect(texte, f).not.toContain(CODE_TEST);
    }
  });

  it('aucun journal technique (console) susceptible d’exposer des données', () => {
    for (const { f, texte } of sources) {
      expect(texte, f).not.toMatch(/\bconsole\.(log|info|debug|warn|error|table)\s*\(/);
    }
  });

  it('seules les variables publiques VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY / VITE_SYNC_MODE sont lues', () => {
    const lues = new Set(sources.flatMap(({ texte }) => [...texte.matchAll(/VITE_[A-Z_]+/g)].map((m) => m[0])));
    expect([...lues].sort()).toEqual(['VITE_SUPABASE_ANON_KEY', 'VITE_SUPABASE_URL', 'VITE_SYNC_MODE']);
  });
});
