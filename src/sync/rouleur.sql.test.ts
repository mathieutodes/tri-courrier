import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import migration0016 from '../../supabase/migrations/0016_role_rouleur.sql?raw';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';

/**
 * Rôle ROULEUR (migration 0016), sur le VRAI schéma SQL (PostgreSQL en
 * mémoire). Toutes les tournées, droits d'un facteur, aucun droit ADMIN.
 * Données fictives uniquement.
 */

let s: ServeurPglite;
const ADMIN = '11111111-1111-4111-8111-111111111111';
const FACTEUR = '33333333-3333-4333-8333-333333333333';
const ROULEUR = '44444444-4444-4444-8444-444444444444';
const T1 = 'aaaaaaaa-0000-4000-8000-000000000001';
const T2 = 'aaaaaaaa-0000-4000-8000-000000000002';
const T3 = 'aaaaaaaa-0000-4000-8000-000000000003';
const R1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const R2 = 'bbbbbbbb-0000-4000-8000-000000000002';
const B2 = 'eeeeeeee-0000-4000-8000-000000000002';
const P2 = 'eeeeeeee-0000-4000-8000-000000000012';

let compteur = 0;
const opId = () => `cccccccc-0000-4000-8000-${String(++compteur).padStart(12, '0')}`;
const destId = (n: number) => `dddddddd-0000-4000-8000-${String(n).padStart(12, '0')}`;

type Resultat = { op_id: string; statut: string; ligne: Record<string, unknown> | null; message?: string };
type Page = {
  perimetre: string;
  role?: string;
  tournee: { id: string } | null;
  changement_perimetre?: boolean;
  changements: { table: string; ligne: Record<string, unknown> }[];
  termine: boolean;
};

async function lot(session: string, operations: unknown[]): Promise<Resultat[]> {
  const r = (await s.rpc(session, 'appliquer_operations', [JSON.stringify({ operations, jetons_suppression: [] })])) as {
    resultats: Resultat[];
  };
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

const page = (session: string, perimetre: string, curseur = 0) =>
  s.rpc(session, 'changements_depuis_v4', [curseur, 1000, perimetre]) as Promise<Page>;

async function invitation(role: 'facteur' | 'rouleur', libelle = 'Téléphone fictif'): Promise<string> {
  const r = (await s.rpc(ADMIN, 'admin_creer_invitation_role', [libelle, role])) as { jeton: string; role: string };
  expect(r.role).toBe(role);
  return r.jeton;
}

/** Photographie complète des DONNÉES de tournée (jamais modifiées par un rôle). */
async function photoDonnees() {
  const tables = ['tournees', 'rues', 'destinataires', 'boites', 'plan_colonnes', 'pierres_tombales'];
  const r: Record<string, unknown> = {};
  for (const t of tables) r[t] = await s.admin(`select to_jsonb(x) as l from tri.${t} x order by id`);
  return r;
}

async function preparerBase() {
  expect(await s.rpc(ADMIN, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST])).toMatchObject({ ok: true });
  await lot(ADMIN, [
    creerTournee(T1, 'Tournée 21'),
    creerTournee(T2, 'Tournée 22'),
    creerRue(R1, T1, 'Rue Alpha'),
    creerRue(R2, T2, 'Rue Bravo'),
    creerDest(destId(1), T1, { nom: 'ALPHA' }),
    creerDest(destId(2), T2, { nom: 'BRAVO' }),
  ]);
  expect(await s.rpc(FACTEUR, 'inscrire_appareil_tournee', [await invitation('facteur', 'Facteur fictif'), T1])).toEqual({ ok: true });
}

async function inscrireRouleur(session = ROULEUR) {
  const jeton = await invitation('rouleur', 'Rouleur fictif');
  expect(await s.rpc(session, 'tournees_pour_inscription', [jeton])).toMatchObject({ ok: true, role: 'rouleur' });
  // Aucune tournée à choisir : la valeur envoyée (même absente) est ignorée.
  expect(await s.rpc(session, 'inscrire_appareil_tournee', [jeton, null])).toEqual({ ok: true });
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
});

describe('Inscription d’un téléphone ROULEUR', () => {
  it('invitation ROULEUR : même lien à usage unique, rôle attribué par le serveur, aucune tournée demandée', async () => {
    await preparerBase();
    await inscrireRouleur();
    const [a] = await s.admin('select role, tournee_id, libelle from tri.appareils where user_id = $1', [ROULEUR]);
    expect(a).toEqual({ role: 'rouleur', tournee_id: null, libelle: 'Rouleur fictif' });
    // Même protection et même durée qu'une invitation de facteur.
    const [i] = await s.admin(
      "select bool_and(expire_le <= cree_le + interval '15 minutes') as ok from tri.invitations where role = 'rouleur'",
    );
    expect(i.ok).toBe(true);
    const jeton = await invitation('rouleur');
    expect(await s.rpc(ROULEUR, 'inscrire_appareil_tournee', [jeton, null])).toEqual({ ok: true });
    expect(await s.rpc(FACTEUR, 'inscrire_appareil_tournee', [jeton, T2])).toEqual({ ok: false, raison: 'lien-invalide' });
  });

  it('invitation FACTEUR inchangée : tournée obligatoire, l’invitation n’est pas consommée sans elle', async () => {
    await preparerBase();
    const jeton = await invitation('facteur');
    const autre = '55555555-5555-4555-8555-555555555555';
    expect(await s.rpc(autre, 'tournees_pour_inscription', [jeton])).toMatchObject({ ok: true, role: 'facteur' });
    expect(await s.rpc(autre, 'inscrire_appareil_tournee', [jeton, null])).toEqual({ ok: false, raison: 'tournee-invalide' });
    expect(await s.rpc(autre, 'inscrire_appareil_tournee', [jeton, T2])).toEqual({ ok: true });
    expect(await s.admin('select role, tournee_id from tri.appareils where user_id = $1', [autre])).toEqual([
      { role: 'facteur', tournee_id: T2 },
    ]);
    // Ancienne fonction (sans rôle) : invitation de facteur, comme avant.
    const ancien = (await s.rpc(ADMIN, 'admin_creer_invitation', ['Ancien'])) as { jeton: string };
    expect(await s.rpc(autre, 'tournees_pour_inscription', [ancien.jeton])).toMatchObject({ ok: true, role: 'facteur' });
  });

  it('création d’invitation avec rôle : ADMIN seulement, rôle inconnu refusé', async () => {
    await preparerBase();
    await inscrireRouleur();
    for (const t of [FACTEUR, ROULEUR]) {
      await expect(s.rpc(t, 'admin_creer_invitation_role', ['X', 'rouleur'])).rejects.toThrow('admin-requis');
    }
    await expect(s.rpc(ADMIN, 'admin_creer_invitation_role', ['X', 'admin'])).rejects.toThrow('role-invalide');
    await expect(s.rpc(ADMIN, 'admin_creer_invitation_role', ['X', null])).rejects.toThrow('role-invalide');
  });

  it('un facteur ne peut pas devenir rouleur lui-même', async () => {
    await preparerBase();
    await expect(s.rpc(FACTEUR, 'admin_definir_role', [FACTEUR, 'rouleur', null])).rejects.toThrow('admin-requis');
    // Accès direct aux tables : impossible.
    await expect(s.requeteClient(FACTEUR, "update tri.appareils set role = 'rouleur'")).rejects.toThrow(/permission denied/);
    expect(await s.rpc(FACTEUR, 'choisir_tournee', [T2])).toEqual({ ok: false, raison: 'deja-affecte' });
    expect((await page(FACTEUR, T1)).perimetre).toBe(T1);
  });
});

describe('Droits du ROULEUR', () => {
  it('lit TOUTES les tournées, y compris une tournée créée après son inscription', async () => {
    await preparerBase();
    await inscrireRouleur();
    const p0 = await page(ROULEUR, '');
    expect(p0).toMatchObject({ perimetre: 'rouleur', role: 'rouleur', tournee: null, changement_perimetre: true });
    const p = await page(ROULEUR, 'rouleur');
    const noms = p.changements.filter((c) => c.table === 'destinataires').map((c) => c.ligne.nom);
    expect(noms.sort()).toEqual(['ALPHA', 'BRAVO']);
    await lot(ADMIN, [creerTournee(T3, 'Tournée 23'), creerDest(destId(3), T3, { nom: 'CHARLIE' })]);
    const suite = await page(ROULEUR, 'rouleur', (p as unknown as { curseur: number }).curseur);
    expect(suite.changements.map((c) => c.ligne.nom ?? c.ligne.id)).toEqual(['Tournée 23', 'CHARLIE']);
    // Les anciennes versions (sans boîtes) lisent aussi tout.
    const v1 = (await s.rpc(ROULEUR, 'changements_depuis', [0, 1000])) as Page;
    expect(v1.changements.filter((c) => c.table === 'destinataires')).toHaveLength(3);
    // La version 3 ne connaît pas ce rôle : erreur, sans effacement ni verrouillage.
    await expect(s.rpc(ROULEUR, 'changements_depuis_v3', [0, 10, 'rouleur'])).rejects.toThrow('mise-a-jour-requise');
  });

  it('crée et modifie dans plusieurs tournées (remarque, réexpédition, RFX, boîte, plan, rue d’ajout rapide)', async () => {
    await preparerBase();
    await inscrireRouleur();
    const res = await lot(ROULEUR, [
      creerDest(destId(10), T1, { nom: 'NOUVEAU-T1' }),
      creerDest(destId(11), T2, { nom: 'NOUVEAU-T2' }),
      modifier('destinataires', destId(1), { remarque: null }, { remarque: 'Boîte au fond' }),
      modifier('destinataires', destId(2), { reexpedition: false, reexpedition_debut: null, reexpedition_fin: null }, { reexpedition: true, reexpedition_debut: '2027-01-01', reexpedition_fin: '2027-02-01' }),
      modifier('destinataires', destId(2), { rfx: false }, { rfx: true }),
      { op_id: opId(), type: 'creer', table: 'boites', id: B2, valeurs: { id: B2, tournee_id: T2, adresse: '1 Rue Test', panneau: 1, colonne: 2, logement: null, etat: 'confirme' } },
      { op_id: opId(), type: 'creer', table: 'plan_colonnes', id: P2, valeurs: { id: P2, tournee_id: T2, adresse: '1 Rue Test', panneau: 1, colonne: 1, designation: null, emplacements: ['A', null] } },
      creerRue('bbbbbbbb-0000-4000-8000-000000000009', T2, 'Rue Charlie'),
    ]);
    expect(res.map((r) => r.statut)).toEqual(['applique', 'applique', 'applique', 'applique', 'applique', 'applique', 'applique', 'applique']);
    const lignes = await s.admin('select tournee_id, remarque, reexpedition, rfx from tri.destinataires where id in ($1, $2) order by id', [destId(1), destId(2)]);
    expect(lignes).toEqual([
      { tournee_id: T1, remarque: 'Boîte au fond', reexpedition: false, rfx: false },
      { tournee_id: T2, remarque: null, reexpedition: true, rfx: true },
    ]);
  });

  it('aucun droit ADMIN : suppressions, tournées, rues, téléphones, corbeille, fusions, anomalies refusés', async () => {
    await preparerBase();
    await inscrireRouleur();
    const avant = await photoDonnees();
    const res = await lot(ROULEUR, [
      supprimer('destinataires', destId(1)),
      supprimer('destinataires', destId(2)),
      creerTournee(T3, 'Tournée pirate'),
      modifier('tournees', T1, { nom: 'Tournée 21' }, { nom: 'Renommée' }),
      modifier('rues', R2, { nom: 'Rue Bravo' }, { nom: 'Rue pirate' }),
      supprimer('tournees', T2),
      supprimer('rues', R1),
    ]);
    expect(res.map((r) => r.message)).toEqual([
      'admin-requis', 'admin-requis', 'tournee-non-autorisee', 'admin-requis', 'admin-requis', 'admin-requis', 'admin-requis',
    ]);
    expect(await photoDonnees()).toEqual(avant);
    const appels: [string, unknown[]][] = [
      ['admin_appareils', []],
      ['admin_alertes', []],
      ['admin_creer_invitation', ['X']],
      ['admin_creer_invitation_role', ['X', 'facteur']],
      ['admin_definir_role', [FACTEUR, 'rouleur', null]],
      ['admin_affecter_tournee', [FACTEUR, T2]],
      ['admin_revoquer_appareil', [FACTEUR]],
      ['admin_revoquer_tous', []],
      ['admin_supprimer_tournee_definitivement', [T2]],
      ['admin_supprimer_conflits', [[]]],
      ['admin_fusions_destinataires', [T1]],
      ['admin_fusionner_destinataires', ['[]']],
      ['corbeille', [T1]],
      ['restaurer', ['destinataires', destId(1)]],
      ['autoriser_suppression_massive', [T1, 30]],
      ['admin_invitation_utilisee', ['x']],
    ];
    for (const [f, args] of appels) await expect(s.rpc(ROULEUR, f, args), f).rejects.toThrow('admin-requis');
    expect(await photoDonnees()).toEqual(avant);
    expect(await s.admin('select role from tri.appareils where user_id = $1', [FACTEUR])).toEqual([{ role: 'facteur' }]);
  });

  it('jamais une tournée en corbeille ni une tournée inconnue ; saisie conservée pour l’ADMIN', async () => {
    await preparerBase();
    await inscrireRouleur();
    await lot(ADMIN, [supprimer('tournees', T2)]);
    const res = await lot(ROULEUR, [
      creerDest(destId(20), T2),
      modifier('destinataires', destId(2), { remarque: null }, { remarque: 'Tardive' }),
      creerDest(destId(21), 'aaaaaaaa-0000-4000-8000-0000000000ff'),
    ]);
    expect(res.map((r) => r.message)).toEqual(['tournee-non-autorisee', 'tournee-non-autorisee', 'tournee-non-autorisee']);
    expect(await s.admin("select count(*)::int as n from tri.conflits where message = 'tournee-non-autorisee'")).toEqual([{ n: 3 }]);
    expect(await s.admin('select count(*)::int as n from tri.destinataires where id in ($1, $2)', [destId(20), destId(21)])).toEqual([{ n: 0 }]);
  });

  it('anomalies : celles de toutes les tournées actives ; celles d’une tournée en corbeille, non', async () => {
    await preparerBase();
    await inscrireRouleur();
    // Conflits fictifs dans T1 et T2 (refus d'un facteur).
    await lot(FACTEUR, [supprimer('destinataires', destId(1)), creerDest(destId(30), T2)]);
    const tous = (await s.rpc(ROULEUR, 'conflits_depuis', [0])) as { tournee_id: string }[];
    expect(tous.map((c) => c.tournee_id).sort()).toEqual([T1, T2]);
    await lot(ADMIN, [supprimer('tournees', T2)]);
    const actifs = (await s.rpc(ROULEUR, 'conflits_depuis', [0])) as { tournee_id: string }[];
    expect(actifs.map((c) => c.tournee_id)).toEqual([T1]);
    // Le facteur, lui, ne voit toujours que SA tournée.
    expect(((await s.rpc(FACTEUR, 'conflits_depuis', [0])) as { tournee_id: string }[]).map((c) => c.tournee_id)).toEqual([T1]);
  });

  it('téléphone ROULEUR retiré : plus aucun accès, immédiatement', async () => {
    await preparerBase();
    await inscrireRouleur();
    await s.rpc(ADMIN, 'admin_revoquer_appareil', [ROULEUR]);
    await expect(page(ROULEUR, 'rouleur')).rejects.toThrow('acces-refuse');
    await expect(lot(ROULEUR, [creerDest(destId(40), T1)])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(ROULEUR, 'conflits_depuis', [0])).rejects.toThrow('acces-refuse');
  });

  it('session ADMIN ouverte sur un téléphone rouleur : périmètre ADMIN, puis rouleur à sa fermeture', async () => {
    await preparerBase();
    await inscrireRouleur();
    await s.rpc(ROULEUR, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST]);
    expect((await page(ROULEUR, 'tout')).perimetre).toBe('tout');
    expect(await s.admin('select role from tri.appareils where user_id = $1', [ROULEUR])).toEqual([{ role: 'rouleur' }]);
    await s.rpc(ROULEUR, 'admin_fermer_session');
    expect(await page(ROULEUR, 'tout')).toMatchObject({ perimetre: 'rouleur', role: 'rouleur', changement_perimetre: true });
  });
});

describe('Non-régression FACTEUR', () => {
  it('le facteur reste limité à SA tournée, en lecture comme en écriture', async () => {
    await preparerBase();
    await inscrireRouleur();
    const p = await page(FACTEUR, T1);
    expect(p.perimetre).toBe(T1);
    expect(p.changements.filter((c) => c.table === 'destinataires').map((c) => c.ligne.nom)).toEqual(['ALPHA']);
    const res = await lot(FACTEUR, [creerDest(destId(50), T2), modifier('destinataires', destId(2), { remarque: null }, { remarque: 'X' })]);
    expect(res.map((r) => r.message)).toEqual(['tournee-non-autorisee', 'tournee-non-autorisee']);
  });
});

describe('Changement de rôle par l’ADMIN (sans réinscription)', () => {
  it('FACTEUR -> ROULEUR -> FACTEUR : effet immédiat, nom et inscription conservés, aucune donnée modifiée', async () => {
    await preparerBase();
    const avant = await photoDonnees();
    const [inscription] = await s.admin('select libelle, autorise_le, generation from tri.appareils where user_id = $1', [FACTEUR]);
    await s.rpc(ADMIN, 'admin_definir_role', [FACTEUR, 'rouleur', null]);
    // Le téléphone annonce son ancien périmètre : on lui indique le nouveau.
    expect(await page(FACTEUR, T1)).toMatchObject({ perimetre: 'rouleur', role: 'rouleur', changement_perimetre: true, changements: [] });
    expect((await lot(FACTEUR, [creerDest(destId(60), T2)]))[0].statut).toBe('applique');
    const liste = (await s.rpc(ADMIN, 'admin_appareils')) as { user_id: string; role: string }[];
    expect(liste.find((a) => a.user_id === FACTEUR)?.role).toBe('rouleur');

    await expect(s.rpc(ADMIN, 'admin_definir_role', [FACTEUR, 'facteur', null])).rejects.toThrow('tournee-introuvable');
    await s.rpc(ADMIN, 'admin_definir_role', [FACTEUR, 'facteur', T2]);
    expect(await page(FACTEUR, 'rouleur')).toMatchObject({ perimetre: T2, role: 'facteur', changement_perimetre: true, tournee: { id: T2 } });
    // Saisie préparée quand il était rouleur, pour une tournée devenue interdite :
    // refusée, rien n'est appliqué, conservée pour l'ADMIN.
    const [r] = await lot(FACTEUR, [creerDest(destId(61), T1)]);
    expect(r.message).toBe('tournee-non-autorisee');
    expect(await s.admin('select count(*)::int as n from tri.destinataires where id = $1', [destId(61)])).toEqual([{ n: 0 }]);
    expect(await s.admin('select libelle, autorise_le, generation from tri.appareils where user_id = $1', [FACTEUR])).toEqual([inscription]);
    const apres = await photoDonnees();
    // Seule la fiche créée par le rouleur s'ajoute ; rien d'autre ne change.
    expect((apres.destinataires as unknown[]).length).toBe((avant.destinataires as unknown[]).length + 1);
    expect({ ...apres, destinataires: null }).toEqual({ ...avant, destinataires: null });
  });

  it('rôle inconnu, téléphone inconnu : refusés', async () => {
    await preparerBase();
    await expect(s.rpc(ADMIN, 'admin_definir_role', [FACTEUR, 'admin', null])).rejects.toThrow('role-invalide');
    await expect(s.rpc(ADMIN, 'admin_definir_role', ['66666666-6666-4666-8666-666666666666', 'rouleur', null])).rejects.toThrow(
      'appareil-introuvable',
    );
  });
});

describe('Migration 0016 sur un serveur existant', () => {
  it('additive et rejouable : téléphones existants inchangés (facteur, ADMIN), aucune donnée modifiée', async () => {
    await preparerBase();
    await lot(FACTEUR, [modifier('destinataires', destId(1), { remarque: null }, { remarque: 'Avant migration' })]);
    // Serveur d'AVANT la migration : colonnes absentes.
    await s.admin('alter table tri.appareils drop column role');
    await s.admin('alter table tri.invitations drop column role');
    const donnees = await photoDonnees();
    const appareils = await s.admin('select to_jsonb(a) as l from tri.appareils a order by user_id');
    for (let i = 0; i < 2; i++) {
      await s.pg.exec(migration0016);
      expect(await photoDonnees()).toEqual(donnees);
      const apres = (await s.admin('select to_jsonb(a) - $1 as l, role from tri.appareils a order by user_id', ['role'])) as {
        l: unknown;
        role: string;
      }[];
      expect(apres.map((a) => ({ l: a.l }))).toEqual(appareils);
      expect(new Set(apres.map((a) => a.role))).toEqual(new Set(['facteur']));
    }
    expect((await page(FACTEUR, T1)).perimetre).toBe(T1);
    expect((await page(ADMIN, 'tout')).perimetre).toBe('tout');
    expect((await s.rpc(ADMIN, 'admin_appareils')) as unknown[]).toHaveLength(2);
  });
});
