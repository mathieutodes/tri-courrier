import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { CODE_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';

/**
 * Tests du SCHÉMA SQL réel (PostgreSQL en mémoire). Chaque « téléphone » est
 * une session anonyme Supabase simulée (identifiant UUID). Données fictives.
 */

let s: ServeurPglite;
const TEL1 = '11111111-1111-4111-8111-111111111111';
const TEL2 = '22222222-2222-4222-8222-222222222222';
const INTRUS = '99999999-9999-4999-8999-999999999999';
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const R1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const R2 = 'bbbbbbbb-0000-4000-8000-000000000002';

let compteur = 0;
const opId = () => `cccccccc-0000-4000-8000-${String(++compteur).padStart(12, '0')}`;
const destId = (n: number) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Resultat = { op_id: string; statut: string; ligne: Record<string, unknown> | null; conflits?: unknown[]; message?: string };

async function lot(session: string, operations: unknown[], jetons?: string[]): Promise<Resultat[]> {
  const r = (await s.rpc(session, 'appliquer_operations', [
    JSON.stringify({ operations, jetons_suppression: jetons ?? [] }),
  ])) as { resultats: Resultat[] };
  return r.resultats;
}

const creerTournee = (id: string, nom: string) => ({ op_id: opId(), type: 'creer', table: 'tournees', id, valeurs: { id, nom } });
const creerRue = (id: string, tournee_id: string, nom: string) => ({ op_id: opId(), type: 'creer', table: 'rues', id, valeurs: { id, tournee_id, nom } });
const creerDest = (id: string, tournee_id: string, extra: Record<string, unknown> = {}) => ({
  op_id: opId(),
  type: 'creer',
  table: 'destinataires',
  id,
  valeurs: { id, tournee_id, nom: 'FICTIF', prenom: null, adresse: '1 Rue Test', numero_rue: 1, rue_id: null, colonne: 3, panneau: null, logement: null, reexpedition: false, reexpedition_debut: null, reexpedition_fin: null, remarque: null, ...extra },
});
const modifier = (table: string, id: string, avant: Record<string, unknown>, apres: Record<string, unknown>) => ({ op_id: opId(), type: 'modifier', table, id, avant, apres });
const supprimer = (table: string, id: string) => ({ op_id: opId(), type: 'supprimer', table, id });

async function autoriser(...sessions: string[]) {
  for (const t of sessions) expect(await s.rpc(t, 'valider_code', [CODE_TEST])).toEqual({ ok: true });
}

async function preparerBase() {
  await autoriser(TEL1, TEL2);
  await lot(TEL1, [creerTournee(T1, 'Tournée 21'), creerTournee(T2, 'Tournée 22'), creerRue(R1, T1, 'Rue Alpha'), creerRue(R2, T2, 'Rue Bravo')]);
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
});

describe('Accès : refus par défaut', () => {
  it('sans authentification (rôle anon) : aucune fonction, aucune table', async () => {
    await expect(s.rpc(null, 'changements_depuis', [0, 10], 'anon')).rejects.toThrow(/permission denied/);
    await expect(s.rpc(null, 'valider_code', [CODE_TEST], 'anon')).rejects.toThrow(/permission denied/);
    await expect(s.requeteClient(null, 'select * from tri.destinataires', 'anon')).rejects.toThrow(/permission denied/);
  });

  it('session sans identité : refusée', async () => {
    await expect(s.rpc(null, 'changements_depuis', [0, 10])).rejects.toThrow('session-requise');
    await expect(s.rpc(null, 'valider_code', [CODE_TEST])).rejects.toThrow('session-requise');
  });

  it('session anonyme non autorisée (sans code) : aucune donnée', async () => {
    await preparerBase();
    await expect(s.rpc(INTRUS, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(lot(INTRUS, [creerTournee(destId(1), 'Pirate')])).rejects.toThrow('acces-refuse');
    expect(await s.rpc(INTRUS, 'etat_acces')).toEqual({ session: true, autorise: false });
  });

  it('accès direct aux tables impossible, même autorisé', async () => {
    await preparerBase();
    for (const sql of [
      'select * from tri.destinataires',
      'select * from tri.config',
      "insert into tri.tournees (id, nom, nom_normalise, seq) values (gen_random_uuid(), 'X', 'x', 1)",
      'update tri.appareils set generation = 999',
      'select tri.definir_code($$nouveau-code-pirate$$)',
    ]) {
      await expect(s.requeteClient(TEL1, sql)).rejects.toThrow(/permission denied/);
    }
  });

  it('code invalide : refus, essais restants, puis blocage de l’appareil', async () => {
    for (let i = 4; i >= 0; i--) {
      expect(await s.rpc(INTRUS, 'valider_code', ['mauvais-code'])).toEqual({ ok: false, raison: 'code-invalide', essais_restants: i });
    }
    // Même le BON code est refusé pendant le blocage.
    expect(await s.rpc(INTRUS, 'valider_code', [CODE_TEST])).toEqual({ ok: false, raison: 'trop-de-tentatives' });
    expect(await s.rpc(INTRUS, 'etat_acces')).toEqual({ session: true, autorise: false });
  });

  it('limite globale : de nombreuses sessions différentes ne peuvent pas essayer indéfiniment', async () => {
    await s.admin('update tri.config set max_echecs_global = 3');
    for (let i = 1; i <= 3; i++) await s.rpc(destId(i), 'valider_code', ['mauvais']);
    expect(await s.rpc(destId(10), 'valider_code', [CODE_TEST])).toEqual({ ok: false, raison: 'verrouillage-temporaire' });
  });

  it('renouvellement du code : toutes les sessions sont révoquées immédiatement', async () => {
    await preparerBase();
    await s.admin(`select tri.definir_code('nouveau-code-commun-2028')`);
    await expect(s.rpc(TEL1, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    expect(await s.rpc(TEL1, 'valider_code', [CODE_TEST])).toMatchObject({ ok: false, raison: 'code-invalide' });
    expect(await s.rpc(TEL1, 'valider_code', ['nouveau-code-commun-2028'])).toEqual({ ok: true });
    await expect(s.rpc(TEL1, 'changements_depuis', [0, 10])).resolves.toBeDefined();
  });

  it('appareil inactif depuis plus de 90 jours : autorisation expirée, code redemandé', async () => {
    await preparerBase();
    await s.admin(`update tri.appareils set dernier_acces = now() - interval '91 days' where user_id = $1`, [TEL1]);
    await expect(s.rpc(TEL1, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(TEL2, 'changements_depuis', [0, 10])).resolves.toBeDefined();
    expect(await s.rpc(TEL1, 'valider_code', [CODE_TEST])).toEqual({ ok: true });
    await expect(s.rpc(TEL1, 'changements_depuis', [0, 10])).resolves.toBeDefined();
  });

  it('code trop court refusé à la configuration ; le code n’est stocké que haché', async () => {
    await expect(s.admin(`select tri.definir_code('court')`)).rejects.toThrow(/entre 12 et 200/);
    const [cfg] = await s.admin('select code_hash from tri.config');
    expect(String(cfg.code_hash)).toMatch(/^\$2a\$10\$/);
    expect(String(cfg.code_hash)).not.toContain(CODE_TEST);
  });
});

describe('Métadonnées et versions générées par le serveur', () => {
  it('version, séquence et horodatage imposés, quelles que soient les valeurs envoyées', async () => {
    await preparerBase();
    const id = destId(1);
    const [r] = await lot(TEL1, [creerDest(id, T1, { version: 999, seq: 1, cree_le: '2000-01-01', supprime_le: '2000-01-01' })]);
    expect(r.statut).toBe('applique');
    expect(r.ligne).toMatchObject({ version: 1, supprime: false });
    expect(Number(r.ligne!.seq)).toBeGreaterThan(4);
    expect(String(r.ligne!.cree_le)).not.toContain('2000');
    const [m] = await lot(TEL1, [modifier('destinataires', id, { remarque: null }, { remarque: 'Note', version: 50 })]);
    expect(m.ligne).toMatchObject({ version: 2, remarque: 'Note' });
  });

  it('curseur serveur : changements renvoyés dans l’ordre, par pages, sans doublon ni oubli', async () => {
    await preparerBase();
    await lot(TEL1, Array.from({ length: 7 }, (_, i) => creerDest(destId(i + 1), T1)));
    const vus: string[] = [];
    let curseur = 0;
    for (;;) {
      const page = (await s.rpc(TEL2, 'changements_depuis', [curseur, 3])) as { changements: { ligne: { id: string } }[]; curseur: number; termine: boolean };
      vus.push(...page.changements.map((c) => c.ligne.id));
      curseur = page.curseur;
      if (page.termine) break;
    }
    expect(vus).toHaveLength(11);
    expect(new Set(vus).size).toBe(11);
  });
});

describe('Fusion des modifications', () => {
  beforeEach(async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1, { remarque: 'Origine', colonne: 3 })]);
  });

  it('champs différents modifiés par deux téléphones : les deux sont conservés', async () => {
    await lot(TEL1, [modifier('destinataires', destId(1), { remarque: 'Origine' }, { remarque: 'Tel1' })]);
    const [r] = await lot(TEL2, [modifier('destinataires', destId(1), { colonne: 3, panneau: null, logement: null }, { colonne: 5, panneau: null, logement: null })]);
    expect(r.statut).toBe('applique');
    expect(r.ligne).toMatchObject({ remarque: 'Tel1', colonne: 5 });
  });

  it('même champ : le dernier reçu gagne, l’autre valeur est conservée dans l’historique', async () => {
    await lot(TEL1, [modifier('destinataires', destId(1), { remarque: 'Origine' }, { remarque: 'Tel1' })]);
    const [r] = await lot(TEL2, [modifier('destinataires', destId(1), { remarque: 'Origine' }, { remarque: 'Tel2' })]);
    expect(r.statut).toBe('conflit-resolu');
    expect(r.ligne).toMatchObject({ remarque: 'Tel2' });
    const conflits = (await s.rpc(TEL1, 'conflits_depuis', [0])) as Record<string, unknown>[];
    expect(conflits).toEqual([
      expect.objectContaining({ type: 'meme-champ', groupe: 'remarque', valeur_retenue: { remarque: 'Tel2' }, valeur_ecartee: { remarque: 'Tel1' } }),
    ]);
  });

  it('groupe réexpédition traité atomiquement (jamais une date d’un téléphone et l’autre de l’autre)', async () => {
    const avant = { reexpedition: false, reexpedition_debut: null, reexpedition_fin: null };
    await lot(TEL1, [modifier('destinataires', destId(1), avant, { reexpedition: true, reexpedition_debut: '2027-01-01', reexpedition_fin: '2027-06-30' })]);
    const [r] = await lot(TEL2, [modifier('destinataires', destId(1), avant, { reexpedition: true, reexpedition_debut: '2027-03-01', reexpedition_fin: '2027-03-31' })]);
    expect(r.ligne).toMatchObject({ reexpedition_debut: '2027-03-01', reexpedition_fin: '2027-03-31' });
  });

  it('période incohérente refusée par le serveur (fin avant début)', async () => {
    const [r] = await lot(TEL1, [modifier('destinataires', destId(1), { reexpedition: false, reexpedition_debut: null, reexpedition_fin: null }, { reexpedition: true, reexpedition_debut: '2027-06-30', reexpedition_fin: '2027-01-01' })]);
    expect(r.statut).toBe('refuse');
    expect(r.ligne).toMatchObject({ reexpedition_debut: null });
  });
});

describe('Cloisonnement des tournées imposé par la base', () => {
  beforeEach(preparerBase);

  it('un destinataire ne peut pas pointer vers une rue d’une autre tournée', async () => {
    const [r] = await lot(TEL1, [creerDest(destId(1), T1, { rue_id: R2 })]);
    expect(r.statut).toBe('refuse');
    expect(r.message).toMatch(/foreign key|violates/);
    await lot(TEL1, [creerDest(destId(2), T1, { rue_id: R1 })]);
    const [m] = await lot(TEL1, [modifier('destinataires', destId(2), { adresse: '1 Rue Test', numero_rue: 1, rue_id: R1 }, { adresse: '8 Rue Bravo', numero_rue: 8, rue_id: R2 })]);
    expect(m.statut).toBe('refuse');
  });

  it('un destinataire ne change jamais de tournée', async () => {
    await lot(TEL1, [creerDest(destId(1), T1)]);
    const [r] = await lot(TEL1, [modifier('destinataires', destId(1), {}, { tournee_id: T2 })]);
    expect(r.statut).toBe('refuse');
    expect(r.message).toMatch(/changement-de-tournee-interdit/);
  });

  it('noms de tournée uniques (casse et accents ignorés)', async () => {
    const [r] = await lot(TEL1, [creerTournee(destId(50), 'TOURNEE 21')]);
    expect(r.statut).toBe('refuse');
  });
});

describe('Suppressions : logiques, sans réapparition', () => {
  beforeEach(async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1)]);
  });

  it('modification arrivée après une suppression : refusée, valeurs conservées, jamais de réapparition', async () => {
    await lot(TEL1, [supprimer('destinataires', destId(1))]);
    const [r] = await lot(TEL2, [modifier('destinataires', destId(1), { remarque: null }, { remarque: 'Tardive' })]);
    expect(r.statut).toBe('refuse-supprime');
    expect(r.ligne).toMatchObject({ id: destId(1), supprime: true });
    expect(r.ligne).not.toHaveProperty('nom'); // plus aucune donnée personnelle transmise
    const conflits = (await s.rpc(TEL1, 'conflits_depuis', [0])) as Record<string, unknown>[];
    expect(conflits[0]).toMatchObject({ type: 'modification-sur-supprime', valeur_ecartee: { remarque: 'Tardive' } });
    // Recréation avec le même identifiant : refusée.
    const [c] = await lot(TEL2, [creerDest(destId(1), T1)]);
    expect(c.statut).toBe('refuse-supprime');
  });

  it('corbeille : restauration possible ; après la durée de conservation, pierre tombale définitive', async () => {
    await lot(TEL1, [supprimer('destinataires', destId(1))]);
    expect((await s.rpc(TEL1, 'corbeille', [T1])) as unknown[]).toHaveLength(1);
    expect(await s.rpc(TEL1, 'restaurer', ['destinataires', destId(1)])).toMatchObject({ supprime: false, nom: 'FICTIF' });

    await lot(TEL1, [supprimer('destinataires', destId(1))]);
    await s.admin(`update tri.destinataires set supprime_le = now() - interval '31 days' where id = $1`, [destId(1)]);
    expect(await s.admin('select tri.purger() as r')).toEqual([{ r: { destinataires: 1, rues: 0, tournees: 0 } }]);
    expect(await s.admin('select count(*)::int as n from tri.destinataires')).toEqual([{ n: 0 }]);
    // Un téléphone resté hors connexion apprend quand même la suppression…
    const page = (await s.rpc(TEL2, 'changements_depuis', [0, 100])) as { changements: { ligne: Record<string, unknown> }[] };
    expect(page.changements.find((c) => c.ligne.id === destId(1))?.ligne).toMatchObject({ supprime: true, definitif: true });
    // … et ne peut pas la faire réapparaître.
    const [c] = await lot(TEL2, [creerDest(destId(1), T1)]);
    expect(c).toMatchObject({ statut: 'refuse', message: 'supprime-definitivement' });
  });

  it('suppression d’une tournée : cascade logique, restauration de l’ensemble', async () => {
    await lot(TEL1, [supprimer('tournees', T1)]);
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is null and tournee_id = $1', [T1])).toEqual([{ n: 0 }]);
    await s.rpc(TEL1, 'restaurer', ['tournees', T1]);
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is null and tournee_id = $1', [T1])).toEqual([{ n: 1 }]);
    expect(await s.admin('select count(*)::int as n from tri.rues where supprime_le is null and tournee_id = $1', [T1])).toEqual([{ n: 1 }]);
  });
});

describe('Garde-fou des suppressions massives (serveur)', () => {
  beforeEach(async () => {
    await preparerBase();
    await lot(TEL1, Array.from({ length: 30 }, (_, i) => creerDest(destId(i + 1), T1)));
  });

  const suppressions = (de: number, a: number) => Array.from({ length: a - de + 1 }, (_, i) => supprimer('destinataires', destId(de + i)));

  it('règle des 10 % : seulement à partir du minimum configuré (5 par défaut)', async () => {
    expect((await lot(TEL1, suppressions(1, 3))).every((r) => r.statut === 'applique')).toBe(true); // 3/30 < 5
    await expect(lot(TEL1, suppressions(4, 5))).rejects.toThrow('suppression-massive'); // cumul 5 = 10 % de 30
  });

  it('dès 10 % (3/30 avec minimum à 1) : lot refusé sans autorisation, puis accepté avec un jeton à usage unique', async () => {
    await s.admin('update tri.config set seuil_pourcentage_minimum = 1');
    await expect(lot(TEL1, suppressions(1, 3))).rejects.toThrow('suppression-massive');
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is not null')).toEqual([{ n: 0 }]);
    const { jeton } = (await s.rpc(TEL1, 'autoriser_suppression_massive', [T1, 3])) as { jeton: string };
    expect((await lot(TEL1, suppressions(1, 3), [jeton])).every((r) => r.statut === 'applique')).toBe(true);
    await expect(lot(TEL1, suppressions(4, 6), [jeton])).rejects.toThrow('suppression-massive'); // jeton déjà utilisé
  });

  it('cumul sur plusieurs petits lots et plusieurs téléphones', async () => {
    await s.admin('update tri.config set seuil_pourcentage = 100');
    for (let i = 0; i < 4; i++) {
      await lot(i % 2 ? TEL2 : TEL1, suppressions(i * 4 + 1, i * 4 + 4)); // 16 suppressions acceptées
    }
    await expect(lot(TEL1, suppressions(17, 20))).rejects.toThrow('suppression-massive'); // 16 + 4 = 20
    const err = await lot(TEL1, suppressions(17, 20)).catch((e: { detail?: string }) => e);
    expect(JSON.parse((err as { detail: string }).detail)).toMatchObject({ tournee_id: T1, nombre: 4, cumul: 16 });
  });

  it('suppression d’une tournée entière : compte toutes ses fiches', async () => {
    await expect(lot(TEL1, [supprimer('tournees', T1)])).rejects.toThrow('suppression-massive');
    const { jeton } = (await s.rpc(TEL1, 'autoriser_suppression_massive', [T1, 30])) as { jeton: string };
    expect((await lot(TEL1, [supprimer('tournees', T1)], [jeton]))[0].statut).toBe('applique');
  });

  it('les suppressions d’une autre tournée ne comptent pas', async () => {
    await s.admin('update tri.config set seuil_pourcentage = 100');
    await lot(TEL1, Array.from({ length: 40 }, (_, i) => creerDest(destId(100 + i), T2)));
    await lot(TEL1, suppressions(1, 19));
    expect((await lot(TEL1, Array.from({ length: 19 }, (_, i) => supprimer('destinataires', destId(100 + i))))).length).toBe(19);
  });
});

describe('Idempotence et atomicité', () => {
  beforeEach(preparerBase);

  it('un lot renvoyé (réponse perdue) n’est pas appliqué deux fois', async () => {
    const ops = [creerDest(destId(1), T1), modifier('tournees', T1, { nom: 'Tournée 21' }, { nom: 'Tournée 21 bis' })];
    await lot(TEL1, ops);
    const rejoue = await lot(TEL1, ops);
    expect(rejoue.map((r) => (r as unknown as { rejoue: boolean }).rejoue)).toEqual([true, true]);
    expect(await s.admin('select version::int as v from tri.tournees where id = $1', [T1])).toEqual([{ v: 2 }]);
    expect(await s.admin('select count(*)::int as n from tri.destinataires')).toEqual([{ n: 1 }]);
  });

  it('une opération refusée n’empêche pas les autres du lot', async () => {
    const res = await lot(TEL1, [creerDest(destId(1), T1, { rue_id: R2 }), creerDest(destId(2), T1)]);
    expect(res.map((r) => r.statut)).toEqual(['refuse', 'applique']);
  });
});
