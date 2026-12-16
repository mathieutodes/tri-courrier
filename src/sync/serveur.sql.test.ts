import { loadEnv } from 'vite';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import migration0015 from '../../supabase/migrations/0015_fusion_doublons.sql?raw';
import migration0014 from '../../supabase/migrations/0014_plan_boites.sql?raw';
import migration0013 from '../../supabase/migrations/0013_ajout_rapide_rues.sql?raw';
import migration0012 from '../../supabase/migrations/0012_statut_rfx.sql?raw';
import migration0011 from '../../supabase/migrations/0011_panneau_texte_libre.sql?raw';
import migration0010 from '../../supabase/migrations/0010_anomalies.sql?raw';
import migration0009 from '../../supabase/migrations/0009_panneau_alphabetique.sql?raw';
import migration0008 from '../../supabase/migrations/0008_fusion_boites.sql?raw';
import migration0006 from '../../supabase/migrations/0006_affectation_tournee.sql?raw';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';

/**
 * Tests du SCHÉMA SQL réel (PostgreSQL en mémoire). Chaque « téléphone » est
 * une session anonyme Supabase simulée (identifiant UUID). Données fictives.
 */

let s: ServeurPglite;
const TEL1 = '11111111-1111-4111-8111-111111111111';
const TEL2 = '22222222-2222-4222-8222-222222222222';
const FACTEUR = '33333333-3333-4333-8333-333333333333';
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

/** Ouvre une session ADMIN (le téléphone est inscrit au passage). */
async function connecterAdmin(...sessions: string[]) {
  for (const t of sessions) {
    expect(await s.rpc(t, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST])).toMatchObject({ ok: true });
  }
}

/** Lien d'inscription créé par l'administrateur TEL1. */
async function invitation(libelle = 'Téléphone fictif'): Promise<string> {
  const r = (await s.rpc(TEL1, 'admin_creer_invitation', [libelle])) as { jeton: string };
  return r.jeton;
}

/** Inscrit un téléphone de facteur par lien (sans aucun mot de passe). */
async function inscrire(...sessions: string[]) {
  for (const t of sessions) {
    expect(await s.rpc(t, 'inscrire_appareil', [await invitation()])).toEqual({ ok: true });
    await s.admin('update tri.appareils set tournee_id = $1 where user_id = $2', [T1, t]);
  }
}

async function preparerBase() {
  await connecterAdmin(TEL1, TEL2);
  await inscrire(FACTEUR);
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
    await expect(s.rpc(null, 'inscrire_appareil', ['x'], 'anon')).rejects.toThrow(/permission denied/);
    await expect(s.rpc(null, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST], 'anon')).rejects.toThrow(/permission denied/);
    await expect(s.requeteClient(null, 'select * from tri.destinataires', 'anon')).rejects.toThrow(/permission denied/);
  });

  it('session sans identité : refusée', async () => {
    await expect(s.rpc(null, 'changements_depuis', [0, 10])).rejects.toThrow('session-requise');
    await expect(s.rpc(null, 'inscrire_appareil', ['x'])).rejects.toThrow('session-requise');
    await expect(s.rpc(null, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST])).rejects.toThrow('session-requise');
  });

  it('session anonyme non inscrite : aucune donnée', async () => {
    await preparerBase();
    await expect(s.rpc(INTRUS, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(lot(INTRUS, [creerTournee(destId(1), 'Pirate')])).rejects.toThrow('acces-refuse');
    expect(await s.rpc(INTRUS, 'etat_acces')).toEqual({ session: true, autorise: false, admin: false, admin_jusqua: null, tournee_id: null });
  });

  it('accès direct aux tables et fonctions internes impossible, même inscrit ou admin', async () => {
    await preparerBase();
    for (const sql of [
      'select * from tri.destinataires',
      'select * from tri.config',
      'select * from tri.invitations',
      "insert into tri.tournees (id, nom, nom_normalise, seq) values (gen_random_uuid(), 'X', 'x', 1)",
      "update tri.appareils set admin_jusqua = now() + interval '1 year'",
      "insert into tri.invitations (jeton_hash, expire_le) values ('x', now() + interval '1 day')",
      'select tri.definir_mot_de_passe_admin($$mot-de-passe-pirate-2029$$)',
    ]) {
      await expect(s.requeteClient(FACTEUR, sql)).rejects.toThrow(/permission denied/);
      await expect(s.requeteClient(TEL1, sql)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('Inscription des téléphones par lien individuel', () => {
  it('lien à usage unique : inscrit le téléphone, puis refusé pour tout autre', async () => {
    await connecterAdmin(TEL1);
    const jeton = await invitation('Téléphone 3');
    expect(jeton).toMatch(/^[0-9a-f]{48}$/);
    expect(await s.rpc(FACTEUR, 'inscrire_appareil', [jeton])).toEqual({ ok: true });
    expect(await s.rpc(FACTEUR, 'etat_acces')).toMatchObject({ autorise: true, admin: false });
    expect(await s.rpc(INTRUS, 'inscrire_appareil', [jeton])).toEqual({ ok: false, raison: 'lien-invalide' });
    await expect(s.rpc(INTRUS, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
  });

  it('lien expiré refusé ; seul le hachage du jeton est conservé', async () => {
    await connecterAdmin(TEL1);
    const jeton = await invitation();
    const [inv] = await s.admin('select jeton_hash from tri.invitations');
    expect(String(inv.jeton_hash)).not.toContain(jeton);
    await s.admin(`update tri.invitations set expire_le = now() - interval '1 second'`);
    expect(await s.rpc(FACTEUR, 'inscrire_appareil', [jeton])).toEqual({ ok: false, raison: 'lien-invalide' });
  });

  it('validité de 15 minutes', async () => {
    await connecterAdmin(TEL1);
    await invitation();
    const [r] = await s.admin(`select expire_le - cree_le as d from tri.invitations`);
    expect(String(r.d)).toMatch(/00:15:00|15 min/);
  });

  it('création de lien réservée à une session administrateur', async () => {
    await preparerBase();
    await expect(s.rpc(FACTEUR, 'admin_creer_invitation', ['X'])).rejects.toThrow('admin-requis');
    await expect(s.rpc(INTRUS, 'admin_creer_invitation', ['X'])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(FACTEUR, 'admin_invitation_utilisee', ['x'])).rejects.toThrow('admin-requis');
    await expect(s.rpc(INTRUS, 'admin_invitation_utilisee', ['x'])).rejects.toThrow('acces-refuse');
  });

  it('jetons faux : tentatives limitées par appareil, puis globalement', async () => {
    await connecterAdmin(TEL1);
    const bon = await invitation();
    for (let i = 0; i < 5; i++) {
      expect(await s.rpc(INTRUS, 'inscrire_appareil', [`faux-${i}`])).toEqual({ ok: false, raison: 'lien-invalide' });
    }
    // Même un VRAI lien est refusé pendant le blocage de cet appareil.
    expect(await s.rpc(INTRUS, 'inscrire_appareil', [bon])).toEqual({ ok: false, raison: 'trop-de-tentatives' });
    await s.admin('update tri.config set max_echecs_global = 6');
    await s.rpc(destId(1), 'inscrire_appareil', ['faux']);
    expect(await s.rpc(destId(2), 'inscrire_appareil', [bon])).toEqual({ ok: false, raison: 'verrouillage-temporaire' });
  });

  it('retrait d’un téléphone : accès refusé immédiatement ; réinscription possible par nouveau lien', async () => {
    await preparerBase();
    await s.rpc(TEL1, 'admin_revoquer_appareil', [FACTEUR]);
    await expect(s.rpc(FACTEUR, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(TEL2, 'changements_depuis', [0, 10])).resolves.toBeDefined();
    await inscrire(FACTEUR);
    await expect(s.rpc(FACTEUR, 'changements_depuis', [0, 10])).resolves.toBeDefined();
  });

  it('retrait : ADMIN seul, avec ou sans tournée, jamais le téléphone ADMIN utilisé, aucune donnée touchée', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1)]);
    const sans = destId(90);
    await inscrire(sans);
    await s.admin('update tri.appareils set tournee_id = null where user_id = $1', [sans]);
    const photo = () => s.admin('select (select jsonb_agg(d) from tri.destinataires d) as d, (select jsonb_agg(t) from tri.tournees t) as t');
    const avant = await photo();
    await expect(s.rpc(FACTEUR, 'admin_revoquer_appareil', [sans])).rejects.toThrow('admin-requis');
    await expect(s.rpc(INTRUS, 'admin_revoquer_appareil', [sans])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(TEL1, 'admin_revoquer_appareil', [TEL1])).rejects.toThrow('appareil-actuel');
    await expect(s.rpc(TEL1, 'admin_revoquer_appareil', [destId(99)])).rejects.toThrow('appareil-introuvable');
    for (const t of [FACTEUR, sans, TEL2]) {
      await s.rpc(TEL1, 'admin_revoquer_appareil', [t]);
      await s.rpc(TEL1, 'admin_revoquer_appareil', [t]); // second appui sans effet
      await expect(s.rpc(t, 'changements_depuis_v3', [0, 10, T1])).rejects.toThrow('acces-refuse');
      await expect(s.rpc(t, 'tournees_a_choisir')).rejects.toThrow('acces-refuse');
      await expect(lot(t, [creerDest(destId(2), T1)])).rejects.toThrow('acces-refuse');
    }
    expect(await s.rpc(TEL1, 'etat_acces')).toMatchObject({ autorise: true, admin: true });
    expect(await photo()).toEqual(avant);
  });

  it('retrait de tous les autres téléphones : seul l’administrateur qui l’a demandé garde l’accès', async () => {
    await preparerBase();
    await s.rpc(TEL1, 'admin_revoquer_tous');
    await expect(s.rpc(FACTEUR, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(TEL2, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await expect(s.rpc(TEL1, 'changements_depuis', [0, 10])).resolves.toBeDefined();
  });

  it('liste des téléphones : réservée à l’administrateur, sans aucune donnée personnelle', async () => {
    await preparerBase();
    await expect(s.rpc(FACTEUR, 'admin_appareils')).rejects.toThrow('admin-requis');
    const liste = (await s.rpc(TEL1, 'admin_appareils')) as Record<string, unknown>[];
    expect(liste).toHaveLength(3);
    expect(liste.find((a) => a.user_id === FACTEUR)).toMatchObject({ libelle: 'Téléphone fictif', admin: false, revoque: false });
    expect(liste.find((a) => a.user_id === TEL1)).toMatchObject({ admin: true, actuel: true });
  });

  it('appareil inactif depuis plus de 90 jours : accès expiré, nouveau lien nécessaire', async () => {
    await preparerBase();
    await s.admin(`update tri.appareils set dernier_acces = now() - interval '91 days' where user_id = $1`, [FACTEUR]);
    await expect(s.rpc(FACTEUR, 'changements_depuis', [0, 10])).rejects.toThrow('acces-refuse');
    await inscrire(FACTEUR);
    await expect(s.rpc(FACTEUR, 'changements_depuis', [0, 10])).resolves.toBeDefined();
  });
});

const MDP_ADMIN_LOCAL = loadEnv('test', process.cwd(), 'TRI_').TRI_MDP_ADMIN_ESSAI ?? '';

/** Configure le mot de passe par la procédure SQL réelle, puis l'utilise. */
async function verifierMotDePasseCourt(mdp: string) {
  await s.admin('select tri.definir_mot_de_passe_admin($1)', [mdp]);
  const [cfg] = await s.admin('select admin_hash from tri.config');
  expect(String(cfg.admin_hash)).toMatch(/^\$2a\$12\$/);
  expect(String(cfg.admin_hash)).not.toContain(mdp);
  // Mauvais mot de passe refusé, bon mot de passe accepté (session de 12 h).
  expect(await s.rpc(TEL2, 'admin_ouvrir_session', [`${mdp}x`])).toEqual({ ok: false, raison: 'mot-de-passe-invalide' });
  const r = (await s.rpc(TEL1, 'admin_ouvrir_session', [mdp])) as { ok: boolean; admin_jusqua: string };
  expect(r.ok).toBe(true);
  const duree = Date.parse(r.admin_jusqua) - Date.now();
  expect(duree).toBeGreaterThan(11.9 * 3600_000);
  expect(duree).toBeLessThanOrEqual(12 * 3600_000 + 5000);
  expect(await s.rpc(TEL1, 'etat_acces')).toMatchObject({ autorise: true, admin: true });
  // Limitation des tentatives toujours active (5 échecs par téléphone).
  for (let i = 0; i < 4; i++) await s.rpc(TEL2, 'admin_ouvrir_session', ['mauvais']);
  expect(await s.rpc(TEL2, 'admin_ouvrir_session', [mdp])).toEqual({ ok: false, raison: 'trop-de-tentatives' });
}

describe('Session administrateur', () => {
  it('premier appareil administrateur : le mot de passe inscrit le téléphone et ouvre 12 h de session', async () => {
    expect(await s.rpc(TEL1, 'etat_acces')).toMatchObject({ autorise: false, admin: false });
    const r = (await s.rpc(TEL1, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST])) as { ok: boolean; admin_jusqua: string };
    expect(r.ok).toBe(true);
    const duree = Date.parse(r.admin_jusqua) - Date.now();
    expect(duree).toBeGreaterThan(11.9 * 3600_000);
    expect(duree).toBeLessThanOrEqual(12 * 3600_000 + 5000);
    expect(await s.rpc(TEL1, 'etat_acces')).toMatchObject({ autorise: true, admin: true });
  });

  it('sans mot de passe configuré : aucune session administrateur possible', async () => {
    await s.admin('update tri.config set admin_hash = null');
    expect(await s.rpc(TEL1, 'admin_ouvrir_session', ['peu-importe-le-mot-de-passe'])).toEqual({
      ok: false,
      raison: 'mot-de-passe-non-configure',
    });
  });

  it('mauvais mot de passe : refus, limité par appareil (5 / 15 min) puis globalement', async () => {
    for (let i = 0; i < 5; i++) {
      expect(await s.rpc(INTRUS, 'admin_ouvrir_session', ['mauvais-mot-de-passe'])).toEqual({ ok: false, raison: 'mot-de-passe-invalide' });
    }
    expect(await s.rpc(INTRUS, 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST])).toEqual({ ok: false, raison: 'trop-de-tentatives' });
    expect(await s.rpc(INTRUS, 'etat_acces')).toMatchObject({ autorise: false, admin: false });
    await s.admin('update tri.config set max_echecs_admin_global = 6');
    await s.rpc(destId(1), 'admin_ouvrir_session', ['mauvais']);
    expect(await s.rpc(destId(2), 'admin_ouvrir_session', [MOT_DE_PASSE_ADMIN_TEST])).toEqual({ ok: false, raison: 'verrouillage-temporaire' });
  });

  it('mot de passe : aucune longueur minimale, non vide, stocké uniquement haché (bcrypt)', async () => {
    await expect(s.admin(`select tri.definir_mot_de_passe_admin('   ')`)).rejects.toThrow(/vide/);
    await expect(s.admin(`select tri.definir_mot_de_passe_admin(null)`)).rejects.toThrow(/vide/);
    const [cfg] = await s.admin('select admin_hash from tri.config');
    expect(String(cfg.admin_hash)).toMatch(/^\$2a\$12\$/);
    expect(String(cfg.admin_hash)).not.toContain(MOT_DE_PASSE_ADMIN_TEST);
  });

  it('mot de passe court (11 lettres minuscules) : configuré, accepté, bcrypt, session de 12 h, tentatives limitées', async () => {
    await verifierMotDePasseCourt('fictifcourt');
  });

  // Le mot de passe définitif n'est JAMAIS écrit dans le code : il est lu dans
  // `.env.local` (non versionné, variable TRI_MDP_ADMIN_ESSAI) lorsqu'il existe.
  it.skipIf(!MDP_ADMIN_LOCAL)('mot de passe ADMIN de .env.local : configuré et accepté par le schéma serveur', async () => {
    await verifierMotDePasseCourt(MDP_ADMIN_LOCAL);
  });

  it('changer le mot de passe ferme toutes les sessions administrateur', async () => {
    await preparerBase();
    await s.admin(`select tri.definir_mot_de_passe_admin('nouveau-mot-de-passe-fictif-2028')`);
    expect(await s.rpc(TEL1, 'etat_acces')).toMatchObject({ autorise: true, admin: false });
    await expect(s.rpc(TEL1, 'admin_creer_invitation', ['X'])).rejects.toThrow('admin-requis');
  });

  it('déconnexion et expiration : le téléphone reste inscrit mais perd les droits administrateur', async () => {
    await preparerBase();
    await s.rpc(TEL1, 'admin_fermer_session');
    expect(await s.rpc(TEL1, 'etat_acces')).toMatchObject({ autorise: true, admin: false });
    await s.admin(`update tri.appareils set admin_jusqua = now() - interval '1 second' where user_id = $1`, [TEL2]);
    await expect(s.rpc(TEL2, 'admin_appareils')).rejects.toThrow('admin-requis');
    // Sans session ADMIN ni tournée : plus aucune donnée, jamais un verrouillage.
    await expect(s.rpc(TEL2, 'changements_depuis', [0, 10])).rejects.toThrow('tournee-requise');
    expect(await s.rpc(TEL2, 'choisir_tournee', [T1])).toEqual({ ok: true });
    await expect(s.rpc(TEL2, 'changements_depuis', [0, 10])).resolves.toBeDefined();
  });
});

describe('Permissions imposées par le serveur, opération par opération', () => {
  it('facteur : crée et modifie des destinataires (remarque, réexpédition)', async () => {
    await preparerBase();
    const [c] = await lot(FACTEUR, [creerDest(destId(1), T1)]);
    expect(c.statut).toBe('applique');
    const [m] = await lot(FACTEUR, [
      modifier('destinataires', destId(1), { remarque: null }, { remarque: 'Boîte au fond de la cour' }),
      modifier('destinataires', destId(1), { reexpedition: false, reexpedition_debut: null, reexpedition_fin: null }, { reexpedition: true, reexpedition_debut: '2027-01-01', reexpedition_fin: '2027-02-01' }),
    ]);
    expect(m.statut).toBe('applique');
  });

  it('facteur : suppressions, tournées et renommage de rue refusés (admin-requis), conflit enregistré, rien appliqué', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1)]);
    const res = await lot(FACTEUR, [
      supprimer('destinataires', destId(1)),
      creerTournee(destId(60), 'Tournée pirate'),
      modifier('tournees', T1, { nom: 'Tournée 21' }, { nom: 'Renommée' }),
      modifier('rues', R1, { nom: 'Rue Alpha' }, { nom: 'Rue pirate' }),
      supprimer('tournees', T2),
      creerDest(destId(2), T1),
    ]);
    expect(res.map((r) => r.statut)).toEqual(['refuse', 'refuse', 'refuse', 'refuse', 'refuse', 'applique']);
    // Création ou suppression d'une AUTRE tournée : hors de son périmètre.
    expect(res.slice(0, 5).map((r) => r.message)).toEqual([
      'admin-requis', 'tournee-non-autorisee', 'admin-requis', 'admin-requis', 'tournee-non-autorisee',
    ]);
    // La ligne serveur renvoyée permet au téléphone de revenir à l'état réel.
    expect(res[0].ligne).toMatchObject({ id: destId(1), nom: 'FICTIF' });
    const [d] = await s.admin(`select supprime_le from tri.destinataires where id = $1`, [destId(1)]);
    expect(d.supprime_le).toBeNull();
    const [t] = await s.admin(`select nom from tri.tournees where id = $1`, [T1]);
    expect(t.nom).toBe('Tournée 21');
    const [n] = await s.admin(`select count(*)::int as n from tri.conflits where message = 'admin-requis'`);
    expect(n.n).toBe(3);
  });

  it('opération préparée HORS CONNEXION pendant une session admin expirée depuis : refusée à l’envoi', async () => {
    await preparerBase();
    await lot(TEL2, [creerDest(destId(1), T1)]);
    // TEL2 était admin au moment de la suppression (hors connexion)…
    const op = supprimer('destinataires', destId(1));
    // … mais sa session a expiré avant le retour du réseau.
    await s.admin(`update tri.appareils set admin_jusqua = now() - interval '1 minute' where user_id = $1`, [TEL2]);
    await expect(lot(TEL2, [op])).rejects.toThrow('tournee-requise');
    await s.rpc(TEL2, 'choisir_tournee', [T1]);
    const [r] = await lot(TEL2, [op]);
    expect(r).toMatchObject({ statut: 'refuse', message: 'admin-requis' });
    // Le refus n'est pas définitif : renvoyée depuis une session valide, elle s'applique.
    await connecterAdmin(TEL2);
    const [r2] = await lot(TEL2, [op]);
    expect(r2.statut).toBe('applique');
  });

  it('corbeille, restauration et autorisation de suppression massive : administrateur uniquement', async () => {
    await preparerBase();
    await expect(s.rpc(FACTEUR, 'corbeille', [T1])).rejects.toThrow('admin-requis');
    await expect(s.rpc(FACTEUR, 'restaurer', ['destinataires', destId(1)])).rejects.toThrow('admin-requis');
    await expect(s.rpc(FACTEUR, 'autoriser_suppression_massive', [T1, 30])).rejects.toThrow('admin-requis');
  });
});

describe('Alerte d’activité anormale (non bloquante)', () => {
  it('au-delà du seuil, le téléphone apparaît dans les alertes, sans être bloqué', async () => {
    await preparerBase();
    await s.admin('update tri.config set seuil_alerte_modifications = 10');
    const res = await lot(FACTEUR, Array.from({ length: 12 }, (_, i) => creerDest(destId(i + 1), T1)));
    expect(res.every((r) => r.statut === 'applique')).toBe(true);
    const alertes = (await s.rpc(TEL1, 'admin_alertes')) as Record<string, unknown>[];
    expect(alertes).toEqual([{ user_id: FACTEUR, libelle: 'Téléphone fictif', nombre: 12 }]);
    // Toujours autorisé à travailler.
    expect((await lot(FACTEUR, [creerDest(destId(50), T1)]))[0].statut).toBe('applique');
  });

  it('en dessous du seuil : aucune alerte ; les modifications administrateur ne comptent pas', async () => {
    await preparerBase();
    await s.admin('update tri.config set seuil_alerte_modifications = 10');
    await lot(FACTEUR, Array.from({ length: 5 }, (_, i) => creerDest(destId(i + 1), T1)));
    await lot(TEL1, Array.from({ length: 30 }, (_, i) => creerDest(destId(i + 100), T1)));
    expect(await s.rpc(TEL1, 'admin_alertes')).toEqual([]);
    await expect(s.rpc(FACTEUR, 'admin_alertes')).rejects.toThrow('admin-requis');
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

describe('Suppression DÉFINITIVE d’une tournée (ADMIN)', () => {
  it('réservée à ADMIN ; jamais la dernière tournée ; tout est effacé, rien n’est conservé ni recréé', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1, { remarque: 'Valeur à effacer' }), creerDest(destId(2), T2)]);
    // Une valeur écartée existe dans l'historique (elle doit disparaître aussi).
    await lot(TEL1, [modifier('destinataires', destId(1), { remarque: 'Valeur à effacer' }, { remarque: 'A' })]);
    await lot(TEL2, [modifier('destinataires', destId(1), { remarque: 'Valeur à effacer' }, { remarque: 'B' })]);
    await expect(s.rpc(FACTEUR, 'admin_supprimer_tournee_definitivement', [T1])).rejects.toThrow('admin-requis');

    expect(await s.rpc(TEL1, 'admin_supprimer_tournee_definitivement', [T1])).toMatchObject({ statut: 'efface', destinataires: 1 });
    const compte = async (sql: string) => ((await s.admin(`select count(*)::int as n from ${sql}`))[0].n as number);
    expect(await compte(`tri.destinataires where tournee_id = '${T1}'`)).toBe(0);
    expect(await compte(`tri.rues where tournee_id = '${T1}'`)).toBe(0);
    expect(await compte(`tri.tournees where id = '${T1}'`)).toBe(0);
    expect(await compte(`tri.conflits where tournee_id = '${T1}'`)).toBe(0);
    expect(await compte(`tri.destinataires where tournee_id = '${T2}'`)).toBe(1); // autre tournée intacte

    // Les téléphones reçoivent des pierres tombales « efface » (identifiants seulement).
    await s.rpc(TEL1, 'admin_affecter_tournee', [FACTEUR, T2]);
    const page = (await s.rpc(TEL2, 'changements_depuis', [0, 100])) as { changements: { table: string; ligne: Record<string, unknown> }[] };
    const effaces = page.changements.filter((c) => c.ligne.efface === true);
    expect(effaces.map((c) => c.table).sort()).toEqual(['destinataires', 'rues', 'tournees']);
    expect(JSON.stringify(effaces)).not.toContain('Valeur à effacer');

    // Opérations d'un téléphone resté hors connexion : écartées, sans valeur conservée.
    const res = await lot(FACTEUR, [
      modifier('destinataires', destId(1), { remarque: 'A' }, { remarque: 'Hors connexion' }),
      creerDest(destId(9), T1, { remarque: 'Nouvelle hors connexion' }),
    ]);
    expect(res.map((r) => r.statut)).toEqual(['efface', 'efface']);
    expect(await compte(`tri.conflits where valeur_ecartee::text like '%Hors connexion%'`)).toBe(0);
    await expect(lot(TEL1, [creerTournee(T1, 'Tournée 21')])).resolves.toMatchObject([{ statut: 'efface' }]);
    expect(await compte(`tri.tournees where id = '${T1}'`)).toBe(0);

    // Dernière tournée active : refusée.
    await expect(s.rpc(TEL1, 'admin_supprimer_tournee_definitivement', [T2])).rejects.toThrow('derniere-tournee');
  });
});

describe('Fusion de boîtes aux lettres', () => {
  const [X, Y, Z, AILLEURS] = [1, 2, 3, 4].map((n) => `eeeeeeee-0000-4000-8000-00000000010${n}`);
  const boite = (id: string, tournee_id = T1, extra: Record<string, unknown> = {}) => ({
    op_id: opId(), type: 'creer', table: 'boites', id,
    valeurs: { id, tournee_id, adresse: '1 Rue Test', panneau: 1, colonne: 2, ...extra },
  });
  const fusion = (id: string, fusion_vers: string) => ({ ...supprimer('boites', id), fusion_vers });
  const occupants = () => s.admin('select id, boite_id, panneau, colonne, supprime_le, remarque from tri.destinataires order by id');

  beforeEach(async () => {
    await preparerBase();
    await lot(FACTEUR, [
      boite(X), boite(Y, T1, { adresse: '1 rue test', panneau: 2, colonne: 7 }), boite(Z),
      creerDest(destId(1), T1, { boite_id: X, remarque: 'Gardée' }), creerDest(destId(2), T1, { boite_id: X }), creerDest(destId(3), T1, { boite_id: Y, panneau: 2, colonne: 7 }),
    ]);
  });

  it('facteur : tous les occupants passent dans la boîte conservée ; saisie tardive redirigée ; boîte jamais recréée', async () => {
    expect((await lot(FACTEUR, [fusion(X, Y)]))[0]).toMatchObject({ statut: 'applique', ligne: { supprime: true } });
    // Autre téléphone, resté hors connexion : occupant ajouté à la boîte retirée, boîte recréée.
    const [ajout, recree] = await lot(FACTEUR, [creerDest(destId(4), T1, { boite_id: X }), boite(X)]);
    expect(ajout.ligne).toMatchObject({ boite_id: Y, panneau: 2, colonne: 7 });
    expect(recree.statut).toBe('refuse-supprime');
    const tous = await occupants();
    expect(tous).toHaveLength(4);
    for (const p of tous) expect(p).toMatchObject({ boite_id: Y, panneau: '2', colonne: 7, supprime_le: null });
    expect(tous[0].remarque).toBe('Gardée');
    // Fusion suivante : toujours un seul saut. Fusion inverse : sans effet.
    expect((await lot(FACTEUR, [fusion(Y, Z)]))[0].statut).toBe('applique');
    expect((await lot(FACTEUR, [creerDest(destId(5), T1, { boite_id: X })]))[0].ligne).toMatchObject({ boite_id: Z });
    expect((await lot(FACTEUR, [fusion(Z, X)]))[0]).toMatchObject({ statut: 'deja-applique', ligne: { supprime: false } });
    expect(await s.admin('select count(*)::int as n from tri.destinataires where boite_id = $1', [Z])).toEqual([{ n: 5 }]);
  });

  it('cloisonnement : autre tournée, autre adresse, boîte inconnue ou simple suppression refusées', async () => {
    await lot(TEL1, [boite(AILLEURS, T2)]);
    const avant = await occupants();
    const LOIN = 'eeeeeeee-0000-4000-8000-000000000105';
    await lot(FACTEUR, [boite(LOIN, T1, { adresse: '9 Rue Test' })]);
    const r = await lot(FACTEUR, [fusion(X, AILLEURS), fusion(X, LOIN), fusion(X, destId(99)), supprimer('boites', X), fusion(AILLEURS, X)]);
    expect(r.map((x) => x.message)).toEqual(['fusion-impossible', 'fusion-impossible', 'fusion-impossible', 'admin-requis', 'tournee-non-autorisee']);
    expect((await lot(TEL1, [fusion(AILLEURS, X)]))[0].message).toBe('fusion-impossible');
    expect(await occupants()).toEqual(avant);
    await expect(s.requeteClient(FACTEUR, 'select * from tri.fusions')).rejects.toThrow(/permission denied/);
  });

  it('migration 0008 rejouable, sans effet sur les données ; tournée effacée : correspondances effacées', async () => {
    await lot(FACTEUR, [fusion(X, Y)]);
    const avant = await occupants();
    await s.pg.exec(migration0008);
    await s.pg.exec(migration0008);
    expect(await occupants()).toEqual(avant);
    await expect(s.requeteClient(FACTEUR, 'select * from tri.fusions')).rejects.toThrow(/permission denied/);
    await s.rpc(TEL1, 'admin_supprimer_tournee_definitivement', [T1]);
    expect(await s.admin('select * from tri.fusions')).toEqual([]);
  });
});

describe('Panneau en texte libre, logement indépendant', () => {
  it('valeurs acceptées et refusées ; nombre transmis comme nombre', async () => {
    await preparerBase();
    const r = await lot(FACTEUR, [
      creerDest(destId(1), T1, { panneau: null, logement: '314' }),
      creerDest(destId(2), T1, { panneau: 'G', logement: 'A12' }),
      creerDest(destId(3), T1, { panneau: 2 }),
      creerDest(destId(6), T1, { colonne: null, panneau: null, logement: null }),
      creerDest(destId(4), T1, { panneau: 'G214', logement: 'RFX' }),
      creerDest(destId(5), T1, { panneau: 'Côté cour n°2', logement: 'G214' }),
      creerDest(destId(7), T1, { panneau: '02' }),
      creerDest(destId(8), T1, { panneau: 'x'.repeat(51) }),
      creerDest(destId(9), T1, { panneau: 'G\n1' }),
    ]);
    expect(r.map((x) => x.statut)).toEqual(['applique', 'applique', 'applique', 'applique', 'applique', 'applique', 'applique', 'refuse', 'refuse']);
    expect(r.slice(0, 7).map((x) => [x.ligne?.panneau, x.ligne?.logement])).toEqual([
      [null, '314'], ['G', 'A12'], [2, null], [null, null], ['G214', null], ['Côté cour n°2', 'G214'], ['02', null],
    ]);
  });

  it('migration 0011 sur un serveur 0009 : rejouable, aucune valeur ni version modifiée, texte libre accepté', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerDest(destId(1), T1, { panneau: 'G', colonne: null, logement: '9' }), creerDest(destId(2), T1, { panneau: 3 })]);
    for (const t of ['destinataires', 'boites']) {
      await s.pg.exec(`alter table tri.${t} drop constraint ${t}_panneau_check;
        alter table tri.${t} add constraint ${t}_panneau_check check (panneau is null or panneau ~ '^([1-9][0-9]{0,9}|[A-Z]{1,10})$');`);
    }
    await expect(s.pg.exec(`update tri.destinataires set panneau = 'G1' where id = '${destId(1)}'`)).rejects.toThrow(/panneau_check/);
    const photo = () => s.admin('select d::text from tri.destinataires d order by id');
    const avant = await photo();
    await s.pg.exec(migration0011);
    await s.pg.exec(migration0011);
    expect(await photo()).toEqual(avant);
    const r = await lot(FACTEUR, [modifier('destinataires', destId(1), { colonne: null, panneau: 'G', logement: '9' }, { colonne: null, panneau: 'Gauche', logement: 'RFX' })]);
    // « RFX » en logement : statut RFX (déclencheur 0012), jamais un logement.
    expect(r[0]).toMatchObject({ statut: 'applique', ligne: { panneau: 'Gauche', logement: null, rfx: true } });
    expect((await s.admin(`select tri.ligne('destinataires', '${destId(2)}') ->> 'panneau' as p`))[0].p).toBe('3');
    expect((await s.admin(`select jsonb_typeof(tri.ligne('destinataires', '${destId(2)}') -> 'panneau') as t`))[0].t).toBe('number');
  });

  it('migration 0009 sur un serveur ancien (entiers) : rejouable, aucune valeur ni version modifiée', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerDest(destId(1), T1, { panneau: 76, colonne: null, logement: '9' }), creerDest(destId(2), T1)]);
    for (const t of ['destinataires', 'boites']) {
      await s.pg.exec(`alter table tri.${t} drop constraint ${t}_panneau_check;
        alter table tri.${t} alter column panneau type integer using panneau::integer;
        alter table tri.${t} add constraint ${t}_panneau_check check (panneau is null or panneau >= 1);`);
    }
    const photo = () => s.admin('select d::text from tri.destinataires d order by id');
    const avant = await photo();
    await s.pg.exec(migration0009);
    await s.pg.exec(migration0009);
    expect(await photo()).toEqual(avant);
    const r = await lot(FACTEUR, [modifier('destinataires', destId(1), { colonne: null, panneau: 76, logement: '9' }, { colonne: 4, panneau: 'D', logement: '9' })]);
    expect(r[0]).toMatchObject({ statut: 'applique', ligne: { colonne: 4, panneau: 'D', logement: '9' } });
    await expect(s.requeteClient(FACTEUR, `select tri.ligne('destinataires', '${destId(1)}')`)).rejects.toThrow(/permission denied/);
  });
});

describe('Statut RFX indépendant et mentions RFX / FSD (migration 0012)', () => {
  const ligne = async (n: number) => (await s.admin(`select tri.ligne('destinataires', '${destId(n)}') as l`))[0].l as Record<string, unknown>;
  // D'autres tests rejouent d'anciennes migrations (fonctions, contraintes) : 0011 et 0012 sont rejouables.
  beforeEach(async () => {
    await s.pg.exec(migration0011);
    await s.pg.exec(migration0012);
  });

  it('création : « RFX » (logement) et « FSD » (panneau) deviennent des statuts ; RFX2 / RFX A inchangés', async () => {
    await preparerBase();
    await lot(FACTEUR, [
      creerDest(destId(1), T1, { panneau: 'G2', logement: ' rfx ' }),
      creerDest(destId(2), T1, { panneau: ' Fsd', colonne: 4, logement: '12' }),
      creerDest(destId(3), T1, { logement: 'RFX2' }),
      creerDest(destId(4), T1, { logement: 'RFX A', panneau: 'FSD2' }),
      creerDest(destId(5), T1, { panneau: 'FSD', logement: 'RFX', rfx: false }),
    ]);
    expect(await ligne(1)).toMatchObject({ panneau: 'G2', logement: null, rfx: true, reexpedition: false });
    expect(await ligne(2)).toMatchObject({ panneau: null, colonne: 4, logement: '12', rfx: false, reexpedition: true, reexpedition_debut: null, reexpedition_fin: null });
    expect(await ligne(3)).toMatchObject({ logement: 'RFX2', rfx: false });
    expect(await ligne(4)).toMatchObject({ logement: 'RFX A', panneau: 'FSD2', rfx: false, reexpedition: false });
    expect(await ligne(5)).toMatchObject({ panneau: null, logement: null, rfx: true, reexpedition: true });
  });

  it('facteur : active / désactive RFX sans mot de passe ADMIN, emplacement conservé ; autre tournée refusée', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerDest(destId(1), T1, { panneau: 'G2', colonne: 7, logement: '12' })]);
    let [r] = await lot(FACTEUR, [modifier('destinataires', destId(1), { rfx: false }, { rfx: true })]);
    expect(r).toMatchObject({ statut: 'applique', ligne: { rfx: true, panneau: 'G2', colonne: 7, logement: '12' } });
    [r] = await lot(FACTEUR, [modifier('destinataires', destId(1), { rfx: true }, { rfx: false })]);
    expect(r).toMatchObject({ statut: 'applique', ligne: { rfx: false, panneau: 'G2', colonne: 7, logement: '12' } });
    await lot(TEL1, [creerDest(destId(2), T2)]);
    [r] = await lot(FACTEUR, [modifier('destinataires', destId(2), { rfx: false }, { rfx: true })]);
    expect(r.statut).not.toBe('applique');
    expect((await ligne(2)).rfx).toBe(false);
  });

  it('téléphone à l’ancienne version (sans rfx) : ne réactive ni ne désactive jamais le statut', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1, { panneau: 'G2', rfx: true })]);
    await lot(TEL1, [modifier('destinataires', destId(1), { rfx: true }, { rfx: false })]);
    // Ancienne donnée envoyée par un téléphone en retard : emplacement, remarque.
    const [r] = await lot(TEL2, [
      modifier('destinataires', destId(1), { colonne: 3, panneau: 'G2', logement: null }, { colonne: 5, panneau: 'G2', logement: null }),
    ]);
    expect(r.ligne).toMatchObject({ rfx: false, colonne: 5, panneau: 'G2' });
    // Création par un ancien téléphone : rfx absent -> désactivé.
    const ancien = creerDest(destId(2), T1);
    delete (ancien.valeurs as Record<string, unknown>).rfx;
    await lot(TEL2, [ancien]);
    expect((await ligne(2)).rfx).toBe(false);
  });

  it('RFX et réexpédition : groupes indépendants, modifiables simultanément par deux téléphones', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(1), T1)]);
    await lot(TEL1, [modifier('destinataires', destId(1), { rfx: false }, { rfx: true })]);
    const [r] = await lot(TEL2, [modifier('destinataires', destId(1), { reexpedition: false, reexpedition_debut: null, reexpedition_fin: null }, { reexpedition: true, reexpedition_debut: null, reexpedition_fin: null })]);
    expect(r).toMatchObject({ statut: 'applique', ligne: { rfx: true, reexpedition: true } });
  });

  it('migration 0012 sur un serveur 0011 : sauvegarde, aucune fiche supprimée, dates conservées, rejouable', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(9), T1, { panneau: 'G1', remarque: 'Témoin' })]);
    // État d'avant 0012 : aucune règle RFX / FSD, aucune sauvegarde.
    await s.pg.exec(`drop trigger destinataires_statuts on tri.destinataires;
      drop table if exists tri.sauvegarde_0012_destinataires;`);
    const inserer = (n: number, cols: string) =>
      s.pg.exec(`insert into tri.destinataires (id, tournee_id, nom, adresse, seq ${cols.split('|')[0]}) values ('${destId(n)}', '${T1}', 'FICTIF${n}', '1 Rue Test', 0 ${cols.split('|')[1]})`);
    await inserer(1, `, panneau, logement, colonne, remarque| , 'G2', ' Rfx ', 4, 'Garder'`);
    await inserer(2, `, panneau, logement, reexpedition, reexpedition_debut, reexpedition_fin| , 'FSD', '12', false, '2020-01-01', '2020-02-01'`);
    await inserer(3, `, logement| , 'RFX2'`);
    const nb = async () => (await s.admin('select count(*)::int as n from tri.destinataires'))[0].n;
    const avant = await nb();
    await s.pg.exec(migration0012);
    expect(await nb()).toBe(avant);
    expect((await s.admin('select count(*)::int as n from tri.sauvegarde_0012_destinataires'))[0].n).toBe(avant);
    expect(await ligne(1)).toMatchObject({ panneau: 'G2', logement: null, colonne: 4, remarque: 'Garder', rfx: true });
    expect(await ligne(2)).toMatchObject({ panneau: null, logement: '12', reexpedition: true, reexpedition_debut: '2020-01-01', reexpedition_fin: '2020-02-01', rfx: false });
    expect(await ligne(3)).toMatchObject({ logement: 'RFX2', rfx: false });
    expect(await ligne(9)).toMatchObject({ panneau: 'G1', remarque: 'Témoin', rfx: false });
    const photo = () => s.admin('select d::text from tri.destinataires d order by id');
    const apres = await photo();
    await s.pg.exec(migration0012);
    expect(await photo()).toEqual(apres);
    expect((await s.admin('select count(*)::int as n from tri.sauvegarde_0012_destinataires'))[0].n).toBe(avant);
    // Après migration : création et modification transportent rfx.
    const [r] = await lot(FACTEUR, [creerDest(destId(4), T1, { rfx: true, logement: '8' })]);
    expect(r.ligne).toMatchObject({ rfx: true, logement: '8' });
    await expect(s.requeteClient(FACTEUR, 'select * from tri.sauvegarde_0012_destinataires')).rejects.toThrow(/permission denied/);
  });
});

describe('Anomalies : suppression en masse (migration 0010)', () => {
  it('ADMIN seulement ; seules les anomalies désignées disparaissent, aucune donnée touchée ; rejouable', async () => {
    await preparerBase();
    await s.pg.exec(migration0010);
    await s.pg.exec(migration0010);
    await lot(FACTEUR, [creerDest(destId(1), T1)]);
    await lot(FACTEUR, [supprimer('destinataires', destId(1)), supprimer('destinataires', destId(1)), supprimer('destinataires', destId(1))]);
    const ids = (await s.admin('select id::int as id from tri.conflits order by id')).map((x) => x.id as number);
    expect(ids).toHaveLength(3);
    const photo = () => s.admin('select d::text from tri.destinataires d order by id');
    const avant = await photo();
    for (const liste of [[], ids]) {
      await expect(s.rpc(FACTEUR, 'admin_supprimer_conflits', [liste])).rejects.toThrow('admin-requis');
    }
    expect(await s.rpc(TEL1, 'admin_supprimer_conflits', [ids.slice(0, 2)])).toBe(2);
    expect(await s.rpc(TEL1, 'conflits_presents', [ids])).toEqual([ids[2]]);
    expect(await photo()).toEqual(avant);
  });

  it('aucun UPDATE ni DELETE sans condition dans les fonctions (safeupdate de Supabase)', async () => {
    const fonctions = await s.admin(
      "select p.proname as nom, p.prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname in ('tri', 'public') and p.prolang <> (select oid from pg_language where lanname = 'c')",
    );
    const fautives = fonctions.flatMap((f) =>
      [...String(f.src).replace(/--.*$/gm, '').matchAll(/\b(?:update|delete from)\s+(?:tri|public)\.[^;]*;/gi)]
        .filter((m) => !/\bwhere\b/i.test(m[0])).map((m) => `${f.nom} : ${m[0]}`),
    );
    expect(fautives).toEqual([]);
  });
});

describe('Boîtes aux lettres et retrait d’occupant (contrôle d’adresse)', () => {
  const B1 = 'eeeeeeee-0000-4000-8000-000000000001';
  const creerBoite = (id: string, tournee_id: string, extra: Record<string, unknown> = {}) => ({
    op_id: opId(), type: 'creer', table: 'boites', id,
    valeurs: { id, tournee_id, adresse: '1 Rue Test', panneau: 1, colonne: 2, logement: null, etat: 'confirme', ...extra },
  });

  it('facteur : crée une boîte, y rattache des occupants, retire UN occupant (corbeille, journal) ; jamais une suppression générique', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerBoite(B1, T1), creerDest(destId(1), T1, { boite_id: B1 }), creerDest(destId(2), T1, { boite_id: B1 }), creerDest(destId(3), T1)]);
    const r1 = await lot(FACTEUR, [{ ...supprimer('destinataires', destId(1)), retrait_boite: B1 }]);
    expect(r1[0].statut).toBe('applique');
    const [d] = await s.admin('select supprime_le is not null as sup from tri.destinataires where id = $1', [destId(1)]);
    expect(d.sup).toBe(true); // corbeille, pas d'effacement
    expect(await s.admin('select count(*)::int as n from tri.journal_retraits')).toEqual([{ n: 1 }]);
    // Destinataire sans boîte : sa propre boîte (identifiant de la fiche).
    expect((await lot(FACTEUR, [{ ...supprimer('destinataires', destId(3)), retrait_boite: destId(3) }]))[0].statut).toBe('applique');
    // Mauvaise boîte, suppression sans boîte, suppression d'une boîte : refusées.
    const refus = await lot(FACTEUR, [
      { ...supprimer('destinataires', destId(2)), retrait_boite: destId(2) },
      supprimer('destinataires', destId(2)),
      supprimer('boites', B1),
    ]);
    expect(refus.map((r) => r.message)).toEqual(['admin-requis', 'admin-requis', 'admin-requis']);
  });

  it('compatibilité : les téléphones pas encore mis à jour ne reçoivent jamais de boîtes', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerBoite(B1, T1), creerDest(destId(1), T1, { boite_id: B1 })]);
    type Page = { changements: { table: string }[] };
    const ancien = (await s.rpc(FACTEUR, 'changements_depuis', [0, 100])) as Page;
    const v2 = (await s.rpc(FACTEUR, 'changements_depuis_v2', [0, 100])) as Page;
    expect(ancien.changements.some((c) => c.table === 'boites')).toBe(false);
    expect(v2.changements.some((c) => c.table === 'boites')).toBe(true);
  });

  it('plafond journalier des retraits par téléphone ; boîte d’une autre tournée refusée', async () => {
    await preparerBase();
    await s.admin('update tri.config set max_retraits_jour = 1');
    await lot(FACTEUR, [creerBoite(B1, T1), creerDest(destId(1), T1, { boite_id: B1 }), creerDest(destId(2), T1, { boite_id: B1 })]);
    expect((await lot(FACTEUR, [{ ...supprimer('destinataires', destId(1)), retrait_boite: B1 }]))[0].statut).toBe('applique');
    expect((await lot(FACTEUR, [{ ...supprimer('destinataires', destId(2)), retrait_boite: B1 }]))[0].message).toBe('admin-requis');
    const [c] = await lot(FACTEUR, [creerDest(destId(5), T2, { boite_id: B1 })]);
    expect(c.statut).toBe('refuse');
  });
});

describe('Affectation des téléphones : une tournée par facteur, isolation côté serveur', () => {
  type Page = { perimetre: string; changement_perimetre?: boolean; changements: { table: string; ligne: Record<string, unknown> }[] };
  const B2 = 'eeeeeeee-0000-4000-8000-000000000002';

  /** FACTEUR affecté à T1 ; T2 contient des données qu'il ne doit jamais voir. */
  async function preparerDeux() {
    await preparerBase();
    await lot(TEL1, [
      { op_id: opId(), type: 'creer', table: 'boites', id: B2, valeurs: { id: B2, tournee_id: T2, adresse: '2 Rue Secrete', panneau: 1, colonne: 2, etat: 'confirme' } },
      creerDest(destId(1), T1, { nom: 'VISIBLE' }),
      creerDest(destId(2), T2, { nom: 'SECRET', boite_id: B2 }),
      creerDest(destId(3), T2, { nom: 'SECRET SUPPRIME' }),
    ]);
    await lot(TEL1, [modifier('destinataires', destId(2), { remarque: 'x' }, { remarque: 'SECRET remarque' })]); // conflit dans T2
    await lot(TEL1, [supprimer('destinataires', destId(3))]);
  }

  it('inscription : liste limitée aux identifiants et noms, invitation intacte, choix et inscription atomiques', async () => {
    await preparerDeux();
    const jeton = await invitation('Léa');
    const l = await s.rpc(INTRUS, 'tournees_pour_inscription', [jeton]);
    expect(l).toEqual({ ok: true, role: 'facteur', tournees: [{ id: T1, nom: 'Tournée 21' }, { id: T2, nom: 'Tournée 22' }] });
    expect(await s.rpc(INTRUS, 'tournees_pour_inscription', ['faux'])).toEqual({ ok: false, raison: 'lien-invalide' });
    // Tournée inexistante : rien n'est inscrit, l'invitation reste utilisable.
    expect(await s.rpc(INTRUS, 'inscrire_appareil_tournee', [jeton, destId(99)])).toEqual({ ok: false, raison: 'tournee-invalide' });
    expect(await s.rpc(INTRUS, 'etat_acces')).toMatchObject({ autorise: false });
    expect(await s.rpc(INTRUS, 'inscrire_appareil_tournee', [jeton, T2])).toEqual({ ok: true });
    expect(await s.rpc(INTRUS, 'etat_acces')).toMatchObject({ autorise: true, tournee_id: T2 });
    expect(await s.rpc(INTRUS, 'tournees_pour_inscription', [jeton])).toEqual({ ok: false, raison: 'lien-invalide' });
    expect(await s.rpc(destId(8), 'inscrire_appareil_tournee', [jeton, T2])).toEqual({ ok: false, raison: 'lien-invalide' });
  });

  it('liste des tournées : tentatives de jetons faux limitées', async () => {
    await connecterAdmin(TEL1);
    const bon = await invitation();
    for (let i = 0; i < 5; i++) await s.rpc(INTRUS, 'tournees_pour_inscription', [`faux-${i}`]);
    expect(await s.rpc(INTRUS, 'tournees_pour_inscription', [bon])).toEqual({ ok: false, raison: 'trop-de-tentatives' });
  });

  it('LECTURE : aucune donnée d’une autre tournée, quelle que soit la fonction ou le périmètre annoncé', async () => {
    await preparerDeux();
    const reponses = [
      await s.rpc(FACTEUR, 'changements_depuis', [0, 1000]),
      await s.rpc(FACTEUR, 'changements_depuis_v2', [0, 1000]),
      await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 1000, T1]),
      await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 1000, T2]),
      await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 1000, 'tout']),
      await s.rpc(FACTEUR, 'conflits_depuis', [0]),
    ];
    for (const r of reponses) {
      expect(JSON.stringify(r)).not.toMatch(/SECRET|Secrete|Rue Bravo|Tournée 22/);
      expect(JSON.stringify(r)).not.toContain(T2);
    }
    expect((reponses[2] as Page).changements.map((c) => c.ligne.nom)).toEqual(['Tournée 21', 'Rue Alpha', 'VISIBLE']);
    expect(reponses[3]).toMatchObject({ changement_perimetre: true, perimetre: T1, changements: [] });
    await expect(s.rpc(FACTEUR, 'corbeille', [T2])).rejects.toThrow('admin-requis');
    await expect(s.rpc(FACTEUR, 'restaurer', ['destinataires', destId(3)])).rejects.toThrow('admin-requis');
    await expect(s.rpc(FACTEUR, 'admin_affecter_tournee', [FACTEUR, T2])).rejects.toThrow('admin-requis');
    expect(await s.rpc(FACTEUR, 'choisir_tournee', [T2])).toEqual({ ok: false, raison: 'deja-affecte' });
    expect(await s.rpc(FACTEUR, 'tournees_a_choisir')).toEqual({ ok: false, raison: 'deja-affecte' });
  });

  it('ÉCRITURE par appel direct : refusée sans rien révéler, même avec un identifiant de tournée falsifié', async () => {
    await preparerDeux();
    const avant = await s.admin('select * from tri.destinataires where tournee_id = $1 order by id', [T2]);
    const res = await lot(FACTEUR, [
      modifier('destinataires', destId(2), { remarque: null }, { remarque: 'piraté' }),
      { ...modifier('destinataires', destId(2), { remarque: null }, { remarque: 'piraté', tournee_id: T1 }), valeurs: { tournee_id: T1 } },
      { ...supprimer('destinataires', destId(2)), retrait_boite: B2 },
      creerDest(destId(50), T2),
      { ...creerDest(destId(2), T1), valeurs: { ...creerDest(destId(2), T1).valeurs, nom: 'PIRATE' } },
      { op_id: opId(), type: 'modifier', table: 'boites', id: B2, avant: { etat: 'confirme' }, apres: { etat: 'modifie' } },
      modifier('destinataires', destId(77), { remarque: null }, { remarque: 'inconnu' }),
    ]);
    for (const r of res) expect(r).toMatchObject({ statut: 'refuse', message: 'tournee-non-autorisee', ligne: null });
    // Rattacher sa propre fiche à une rue ou une boîte d'une autre tournée : refusé.
    const rel = await lot(FACTEUR, [
      modifier('destinataires', destId(1), { boite_id: null }, { boite_id: B2 }),
      modifier('destinataires', destId(1), { adresse: '1 Rue Test', numero_rue: 1, rue_id: null }, { adresse: 'x', numero_rue: 1, rue_id: R2 }),
    ]);
    expect(rel.map((r) => r.statut)).toEqual(['refuse', 'refuse']);
    expect(await s.admin('select * from tri.destinataires where tournee_id = $1 order by id', [T2])).toEqual(avant);
  });

  it('opération d’un autre téléphone rejouée : ni valeur ni ligne d’une autre tournée', async () => {
    await preparerDeux();
    const op = modifier('destinataires', destId(2), { remarque: 'ancienne' }, { remarque: 'SECRET 2' });
    await lot(TEL1, [op]);
    const [a] = await lot(FACTEUR, [op]);
    expect(a).toMatchObject({ statut: 'refuse', rejoue: true, ligne: null });
    const [b] = await lot(FACTEUR, [{ ...op, id: destId(1) }]);
    expect(JSON.stringify([a, b])).not.toMatch(/SECRET/);
  });

  it('ADMIN : accès global inchangé, réaffectation immédiate, plusieurs téléphones par tournée', async () => {
    await preparerDeux();
    await s.rpc(TEL1, 'admin_affecter_tournee', [TEL1, T1]);
    const tout = (await s.rpc(TEL1, 'changements_depuis_v3', [0, 1000, 'tout'])) as Page;
    expect(tout.perimetre).toBe('tout');
    expect(new Set(tout.changements.map((c) => c.ligne.tournee_id ?? c.ligne.id))).toEqual(new Set([T1, T2]));
    await s.rpc(TEL1, 'admin_affecter_tournee', [FACTEUR, T2]);
    expect(JSON.stringify(await s.rpc(FACTEUR, 'changements_depuis_v2', [0, 1000]))).not.toMatch(/VISIBLE|Rue Alpha/);
    expect((await lot(FACTEUR, [modifier('destinataires', destId(1), { remarque: null }, { remarque: 'x' })]))[0].message).toBe('tournee-non-autorisee');
    const liste = (await s.rpc(TEL1, 'admin_appareils')) as Record<string, unknown>[];
    expect(liste.find((a) => a.user_id === FACTEUR)).toMatchObject({ tournee_id: T2, tournee_nom: 'Tournée 22', tournee_supprimee: false });
    await expect(s.rpc(TEL1, 'admin_affecter_tournee', [FACTEUR, destId(99)])).rejects.toThrow('tournee-introuvable');
    expect((await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is null'))[0].n).toBe(2);
  });

  it('facteur déjà inscrit sans tournée : aucune donnée, lot refusé sans rien enregistrer, puis choix unique', async () => {
    await preparerDeux();
    await s.admin('update tri.appareils set tournee_id = null where user_id = $1', [FACTEUR]);
    await expect(s.rpc(FACTEUR, 'changements_depuis_v2', [0, 10])).rejects.toThrow('tournee-requise');
    expect(await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 10, ''])).toMatchObject({ perimetre: 'aucun', changements: [], tournee: null });
    expect(await s.rpc(FACTEUR, 'conflits_depuis', [0])).toEqual([]);
    const op = modifier('destinataires', destId(1), { remarque: null }, { remarque: 'En attente' });
    await expect(lot(FACTEUR, [op])).rejects.toThrow('tournee-requise');
    expect(await s.rpc(FACTEUR, 'tournees_a_choisir')).toMatchObject({ ok: true });
    expect(await s.rpc(FACTEUR, 'choisir_tournee', [T1])).toEqual({ ok: true });
    expect(await s.rpc(FACTEUR, 'choisir_tournee', [T2])).toEqual({ ok: false, raison: 'deja-affecte' });
    expect((await lot(FACTEUR, [op]))[0].statut).toBe('applique');
    await expect(s.rpc(INTRUS, 'tournees_a_choisir')).rejects.toThrow('acces-refuse');
    await expect(s.rpc(INTRUS, 'choisir_tournee', [T1])).rejects.toThrow('acces-refuse');
  });

  it('tournée supprimée : le téléphone perd l’accès et peut en choisir une autre', async () => {
    await preparerDeux();
    await s.rpc(TEL1, 'admin_supprimer_tournee_definitivement', [T1]);
    expect(await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 10, T1])).toMatchObject({ perimetre: 'aucun', effacee: true });
    const liste = (await s.rpc(TEL1, 'admin_appareils')) as Record<string, unknown>[];
    expect(liste.find((a) => a.user_id === FACTEUR)).toMatchObject({ tournee_nom: null, tournee_supprimee: true });
    expect(await s.rpc(FACTEUR, 'choisir_tournee', [T2])).toEqual({ ok: true });
  });

  it('migration 0006 sur un serveur déjà installé : rejouable, aucun appareil ni donnée modifiés', async () => {
    await preparerDeux();
    const photo = () => s.admin(`select (select jsonb_agg(a order by user_id) from tri.appareils a) as a, (select jsonb_agg(d order by id) from tri.destinataires d) as d`);
    const avant = await photo();
    await s.pg.exec(migration0006);
    await s.pg.exec(migration0006);
    expect(await photo()).toEqual(avant);
    await expect(s.rpc(null, 'choisir_tournee', [T1], 'anon')).rejects.toThrow(/permission denied/);
    expect(await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 10, T1])).toMatchObject({ perimetre: T1 });
    for (const sql of ['select tri.perimetre()', 'select tri.liste_tournees()', `select tri.changements(0, 10, true, null)`]) {
      await expect(s.requeteClient(FACTEUR, sql)).rejects.toThrow(/permission denied/);
    }
  });
});

describe('Ajout rapide : création de rue par un facteur (migration 0013)', () => {
  beforeEach(async () => {
    // D'autres tests rejouent 0008 (ancienne version de la fonction) : 0013 est rejouable.
    await s.pg.exec(migration0013);
  });

  it('facteur : crée une rue dans SA tournée puis un destinataire qui la référence', async () => {
    await preparerBase();
    const rue = destId(70);
    const res = await lot(FACTEUR, [
      creerRue(rue, T1, 'Rue Nouvelle'),
      creerDest(destId(71), T1, { adresse: '3 Rue Nouvelle', numero_rue: 3, rue_id: rue }),
    ]);
    expect(res.map((r) => r.statut)).toEqual(['applique', 'applique']);
    expect(await s.admin('select nom, tournee_id from tri.rues where id = $1', [rue])).toEqual([{ nom: 'Rue Nouvelle', tournee_id: T1 }]);
  });

  it('facteur : rue d’une AUTRE tournée, renommage et suppression de rue toujours refusés', async () => {
    await preparerBase();
    const res = await lot(FACTEUR, [
      creerRue(destId(72), T2, 'Rue Intruse'),
      modifier('rues', R1, { nom: 'Rue Alpha' }, { nom: 'Rue Renommée' }),
      supprimer('rues', R1),
    ]);
    expect(res.map((r) => [r.statut, r.message])).toEqual([
      ['refuse', 'tournee-non-autorisee'],
      ['refuse', 'admin-requis'],
      ['refuse', 'admin-requis'],
    ]);
    expect(await s.admin('select count(*)::int as n from tri.rues where id = $1', [destId(72)])).toEqual([{ n: 0 }]);
    expect(await s.admin('select nom, supprime_le from tri.rues where id = $1', [R1])).toEqual([{ nom: 'Rue Alpha', supprime_le: null }]);
  });

  it('identifiant d’une rue existante d’une autre tournée : jamais déplacée ni révélée', async () => {
    await preparerBase();
    const [r] = await lot(FACTEUR, [creerRue(R2, T1, 'Rue Bravo')]);
    expect(r).toMatchObject({ statut: 'refuse', message: 'tournee-non-autorisee', ligne: null });
    expect(await s.admin('select tournee_id from tri.rues where id = $1', [R2])).toEqual([{ tournee_id: T2 }]);
  });

  it('migration 0013 rejouable : aucune donnée modifiée', async () => {
    await preparerBase();
    const photo = () => s.admin(`select (select jsonb_agg(r order by id) from tri.rues r) as r, (select jsonb_agg(d order by id) from tri.destinataires d) as d`);
    const avant = await photo();
    await s.pg.exec(migration0013);
    await s.pg.exec(migration0013);
    expect(await photo()).toEqual(avant);
    await expect(s.rpc(null, 'appliquer_operations', [JSON.stringify({ operations: [] })], 'anon')).rejects.toThrow(/permission denied/);
  });
});

describe('Plan des boîtes (migration 0014)', () => {
  // D'autres tests rejouent d'anciennes migrations : 0014 est rejouable.
  beforeEach(async () => {
    await s.pg.exec(migration0014);
  });
  const P1 = 'eeeeeeee-0000-4000-8000-000000000001';
  const P2 = 'eeeeeeee-0000-4000-8000-000000000002';
  const creerColonne = (id: string, tournee_id: string, emplacements: (string | null)[], extra: Record<string, unknown> = {}) => ({
    op_id: opId(),
    type: 'creer',
    table: 'plan_colonnes',
    id,
    valeurs: { id, tournee_id, adresse: '37 Rue Fictive', panneau: 2, colonne: 1, designation: 'Hall A', emplacements, ...extra },
  });
  type Page = { changements: { table: string; ligne: Record<string, unknown> }[] };

  it('facteur : crée et réordonne une colonne de SA tournée ; ordre complet écrit d’un bloc', async () => {
    await preparerBase();
    const res = await lot(FACTEUR, [creerColonne(P1, T1, ['A', 'B', null, 'C'])]);
    expect(res[0].statut).toBe('applique');
    expect(res[0].ligne).toMatchObject({ panneau: 2, colonne: 1, emplacements: ['A', 'B', null, 'C'] });
    const r2 = await lot(FACTEUR, [modifier('plan_colonnes', P1, { emplacements: ['A', 'B', null, 'C'] }, { emplacements: ['B', null, 'C', 'A'] })]);
    expect(r2[0].statut).toBe('applique');
    expect(await s.admin('select emplacements from tri.plan_colonnes where id = $1', [P1])).toEqual([{ emplacements: ['B', null, 'C', 'A'] }]);
  });

  it('isolation : colonne d’une autre tournée refusée, jamais révélée ; suppression réservée à l’administrateur', async () => {
    await preparerBase();
    await lot(TEL1, [creerColonne(P2, T2, ['SECRET'])]);
    const res = await lot(FACTEUR, [
      creerColonne(P1, T2, ['X']),
      modifier('plan_colonnes', P2, { emplacements: ['SECRET'] }, { emplacements: [null] }),
    ]);
    expect(res.map((r) => r.message)).toEqual(['tournee-non-autorisee', 'tournee-non-autorisee']);
    await lot(FACTEUR, [creerColonne(P1, T1, ['A'])]);
    expect((await lot(FACTEUR, [supprimer('plan_colonnes', P1)]))[0].message).toBe('admin-requis');
    const page = JSON.stringify(await s.rpc(FACTEUR, 'changements_depuis_v4', [0, 1000, T1]));
    expect(page).not.toContain('SECRET');
    expect(page).toContain(P1);
  });

  it('données invalides refusées (colonne, taille, contenu)', async () => {
    await preparerBase();
    const res = await lot(FACTEUR, [
      creerColonne(P1, T1, ['A'], { colonne: 17 }),
      creerColonne(P2, T1, Array.from({ length: 41 }, () => null)),
      creerColonne(destId(90), T1, [12] as never),
    ]);
    expect(res.map((r) => r.statut)).toEqual(['refuse', 'refuse', 'refuse']);
    expect(await s.admin('select count(*)::int as n from tri.plan_colonnes')).toEqual([{ n: 0 }]);
  });

  it('même colonne réordonnée sur deux téléphones : un seul ordre cohérent retenu, l’autre conservé', async () => {
    await preparerBase();
    await inscrire(TEL2);
    await lot(FACTEUR, [creerColonne(P1, T1, ['A', 'B', 'C'])]);
    const base = { emplacements: ['A', 'B', 'C'] };
    await lot(FACTEUR, [modifier('plan_colonnes', P1, base, { emplacements: ['B', 'A', 'C'] })]);
    const r = await lot(TEL2, [modifier('plan_colonnes', P1, base, { emplacements: ['A', 'C', 'B'] })]);
    expect(r[0].statut).toBe('conflit-resolu');
    expect(await s.admin('select emplacements from tri.plan_colonnes where id = $1', [P1])).toEqual([{ emplacements: ['A', 'C', 'B'] }]);
    expect(await s.admin(`select valeur_ecartee from tri.conflits where table_nom = 'plan_colonnes'`)).toEqual([
      { valeur_ecartee: { emplacements: ['B', 'A', 'C'] } },
    ]);
  });

  it('même colonne CRÉÉE sur deux téléphones (identifiant déterministe) : jamais perdue en silence', async () => {
    await preparerBase();
    await inscrire(TEL2);
    await lot(FACTEUR, [creerColonne(P1, T1, ['A', null])]);
    expect((await lot(TEL2, [creerColonne(P1, T1, ['A', null])]))[0].statut).toBe('deja-applique');
    const r = await lot(TEL2, [creerColonne(P1, T1, [null, 'A'])]);
    expect(r[0].statut).toBe('conflit-resolu');
    expect(await s.admin(`select valeur_ecartee -> 'emplacements' as e from tri.conflits where table_nom = 'plan_colonnes'`)).toEqual([{ e: ['A', null] }]);
  });

  it('anciennes versions (v1, v2, v3) : ne reçoivent JAMAIS le plan', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerColonne(P1, T1, ['A'])]);
    await connecterAdmin(TEL1);
    await lot(TEL1, [supprimer('plan_colonnes', P1)]);
    for (const [f, args] of [
      ['changements_depuis', [0, 1000]],
      ['changements_depuis_v2', [0, 1000]],
      ['changements_depuis_v3', [0, 1000, T1]],
    ] as const) {
      const page = (await s.rpc(FACTEUR, f, [...args])) as Page;
      expect(page.changements.some((c) => c.table === 'plan_colonnes')).toBe(false);
    }
    const v4 = (await s.rpc(FACTEUR, 'changements_depuis_v4', [0, 1000, T1])) as Page;
    expect(v4.changements.filter((c) => c.table === 'plan_colonnes').map((c) => c.ligne.supprime)).toEqual([true]);
  });

  it('tournée supprimée puis restaurée, puis effacée définitivement : le plan suit la tournée', async () => {
    await preparerBase();
    await lot(FACTEUR, [creerColonne(P1, T1, ['A'])]);
    await lot(TEL1, [supprimer('tournees', T1)]);
    expect(await s.admin('select supprime_le is not null as s from tri.plan_colonnes')).toEqual([{ s: true }]);
    await s.rpc(TEL1, 'restaurer', ['tournees', T1]);
    expect(await s.admin('select supprime_le is null as actif from tri.plan_colonnes')).toEqual([{ actif: true }]);
    expect(await s.rpc(TEL1, 'admin_supprimer_tournee_definitivement', [T1])).toMatchObject({ statut: 'efface' });
    expect(await s.admin('select count(*)::int as n from tri.plan_colonnes')).toEqual([{ n: 0 }]);
    expect(await s.admin(`select motif from tri.pierres_tombales where table_nom = 'plan_colonnes'`)).toEqual([{ motif: 'effacement' }]);
  });

  it('migration rejouable, aucune donnée existante modifiée ; aucun accès direct', async () => {
    await preparerBase();
    await lot(TEL1, [creerDest(destId(91), T1)]);
    await lot(FACTEUR, [creerColonne(P1, T1, ['A'])]);
    const photo = () =>
      s.admin(`select (select jsonb_agg(d order by id) from tri.destinataires d) as d, (select jsonb_agg(r order by id) from tri.rues r) as r,
                      (select jsonb_agg(p order by id) from tri.plan_colonnes p) as p`);
    const avant = await photo();
    await s.pg.exec(migration0014);
    await s.pg.exec(migration0014);
    expect(await photo()).toEqual(avant);
    await expect(s.requeteClient(FACTEUR, 'select * from tri.plan_colonnes')).rejects.toThrow(/permission denied/);
    await expect(s.rpc(null, 'changements_depuis_v4', [0, 10, T1], 'anon')).rejects.toThrow(/permission denied/);
  });
});

describe('Fusion des doublons (migration 0015)', () => {
  beforeEach(async () => {
    await s.pg.exec(migration0015);
  });
  const ligne = async (id: string) =>
    ((await s.admin('select to_jsonb(d) as l from tri.destinataires d where id = $1', [id])) as { l: Record<string, unknown> }[])[0].l;
  const avantDe = async (...ids: string[]) => Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await ligne(id)])));
  const fusion = (n: number) => `ffffffff-0000-4000-8000-${String(n).padStart(12, '0')}`;
  const fusionner = (session: string, f: unknown[]) => s.rpc(session, 'admin_fusionner_destinataires', [JSON.stringify(f)]) as Promise<Record<string, unknown>[]>;

  async function troisFiches() {
    await preparerBase();
    await lot(TEL1, [
      creerDest(destId(1), T1, { nom: 'DUPONT', prenom: 'Jean', remarque: 'Interphone HS' }),
      creerDest(destId(2), T1, { nom: 'Dupont', prenom: 'Jean', rfx: true, logement: '12' }),
      creerDest(destId(3), T1, { nom: 'DUPONT', prenom: null, reexpedition: true, remarque: 'Boîte abîmée' }),
    ]);
  }

  it('ADMIN : 3 fiches -> 1 ; fiche conservée (identifiant existant) complétée, les autres à la corbeille, historique complet', async () => {
    await troisFiches();
    const avant = await avantDe(destId(1), destId(2), destId(3));
    const final = { nom: 'DUPONT', prenom: 'Jean', logement: '12', rfx: true, reexpedition: true, remarque: 'Interphone HS\nBoîte abîmée' };
    const r = await fusionner(TEL1, [{ id: fusion(1), conserve: destId(1), retires: [destId(2), destId(3)], avant, final }]);
    expect(r).toEqual([{ id: fusion(1), statut: 'applique', conserve: destId(1), retires: [destId(2), destId(3)] }]);
    expect(await ligne(destId(1))).toMatchObject({ ...final, supprime_le: null, version: 2 });
    for (const id of [destId(2), destId(3)]) expect((await ligne(id)).supprime_le).not.toBeNull();
    const [h] = (await s.admin('select originaux, apres, retires from tri.fusions_destinataires')) as { originaux: Record<string, unknown>; apres: Record<string, unknown> }[];
    expect(Object.keys(h.originaux).sort()).toEqual([destId(1), destId(2), destId(3)]);
    expect(h.originaux[destId(2)]).toMatchObject({ nom: 'Dupont', rfx: true });
    expect(h.apres).toMatchObject({ remarque: final.remarque });
    // Renvoi (réseau coupé après validation) : rien n'est refait.
    expect((await fusionner(TEL1, [{ id: fusion(1), conserve: destId(1), retires: [destId(2)], avant, final }]))[0].statut).toBe('deja-applique');
  });

  it('réservée à ADMIN (vérifié par le serveur) ; jamais entre deux tournées ; chaque groupe atomique', async () => {
    await troisFiches();
    await lot(TEL1, [creerDest(destId(4), T2, { nom: 'DUPONT', prenom: 'Jean', adresse: '1 Rue Test', rue_id: null })]);
    const avant = await avantDe(destId(1), destId(2), destId(3), destId(4));
    await expect(fusionner(FACTEUR, [{ id: fusion(1), conserve: destId(1), retires: [destId(2)], avant, final: {} }])).rejects.toThrow('admin-requis');
    const r = await fusionner(TEL1, [
      { id: fusion(2), conserve: destId(1), retires: [destId(4)], avant, final: { nom: 'X' } },
      { id: fusion(3), conserve: destId(1), retires: [destId(2)], avant, final: { nom: 'DUPONT', prenom: 'Jean' } },
    ]);
    expect(r.map((x) => [x.statut, x.message])).toEqual([['erreur', 'tournees-differentes'], ['applique', undefined]]);
    expect((await ligne(destId(4))).supprime_le).toBeNull();
    expect((await ligne(destId(1))).nom).toBe('DUPONT');
    expect(await s.admin('select id from tri.fusions_destinataires')).toEqual([{ id: fusion(3) }]);
  });

  it('fiche modifiée depuis l’aperçu : rien n’est fusionné, la fiche concernée est signalée', async () => {
    await troisFiches();
    const avant = await avantDe(destId(1), destId(2));
    await lot(TEL2, [modifier('destinataires', destId(2), { logement: '12' }, { logement: '14' })]);
    const r = await fusionner(TEL1, [{ id: fusion(1), conserve: destId(1), retires: [destId(2)], avant, final: { logement: '12' } }]);
    expect(r).toEqual([{ id: fusion(1), statut: 'modifie', modifiees: [destId(2)] }]);
    expect((await ligne(destId(2))).supprime_le).toBeNull();
    expect((await ligne(destId(1))).logement).toBeNull();
    expect(await s.admin('select count(*)::int as n from tri.fusions_destinataires')).toEqual([{ n: 0 }]);
  });

  it('ancien téléphone hors connexion : modification d’une fiche fusionnée refusée et conservée (anomalie explicite), jamais recréée', async () => {
    await troisFiches();
    const avant = await avantDe(destId(1), destId(2));
    await fusionner(TEL1, [{ id: fusion(1), conserve: destId(1), retires: [destId(2)], avant, final: { nom: 'DUPONT', prenom: 'Jean', logement: '12', rfx: true } }]);
    const r = await lot(FACTEUR, [
      modifier('destinataires', destId(2), { remarque: null }, { remarque: 'Ajout tardif' }),
      creerDest(destId(2), T1, { nom: 'Dupont', prenom: 'Jean' }),
    ]);
    expect(r.map((x) => x.statut)).toEqual(['refuse-supprime', 'refuse-supprime']);
    const conflits = (await s.admin(`select message, valeur_ecartee from tri.conflits where enregistrement_id = $1 order by id`, [destId(2)])) as { message: string; valeur_ecartee: Record<string, unknown> }[];
    expect(conflits[0].message).toContain('Fiche fusionnée dans « DUPONT Jean »');
    expect(conflits[0].valeur_ecartee).toMatchObject({ remarque: 'Ajout tardif' });
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is null')).toEqual([{ n: 2 }]);
    // Les téléphones reçoivent le retrait.
    const page = (await s.rpc(FACTEUR, 'changements_depuis_v4', [0, 1000, T1])) as { changements: { ligne: Record<string, unknown> }[] };
    expect(page.changements.find((c) => c.ligne.id === destId(2))?.ligne).toMatchObject({ supprime: true });
  });

  it('annulation : fiches restaurées ; une modification postérieure n’est jamais écrasée en silence', async () => {
    await troisFiches();
    const avant = await avantDe(destId(1), destId(2), destId(3));
    const original1 = await ligne(destId(1));
    await fusionner(TEL1, [{ id: fusion(1), conserve: destId(1), retires: [destId(2), destId(3)], avant, final: { nom: 'DUPONT', prenom: 'Jean', logement: '12', remarque: 'Interphone HS\nBoîte abîmée' } }]);
    await lot(FACTEUR, [modifier('destinataires', destId(1), { colonne: 3 }, { colonne: 9 })]);
    expect(await s.rpc(FACTEUR, 'admin_annuler_fusion_destinataires', [fusion(1), false]).catch((e) => String(e))).toContain('admin-requis');
    expect(await s.rpc(TEL1, 'admin_annuler_fusion_destinataires', [fusion(1), false])).toEqual({ statut: 'modifie-depuis', groupes: ['localisation'] });
    expect((await ligne(destId(2))).supprime_le).not.toBeNull();
    expect(await s.rpc(TEL1, 'admin_annuler_fusion_destinataires', [fusion(1), true])).toEqual({ statut: 'annulee', groupes_conserves: ['localisation'] });
    const l1 = await ligne(destId(1));
    // Remarque remise à l'origine ; emplacement (colonne ET logement, même
    // groupe) modifié depuis la fusion : conservé tel quel, jamais écrasé.
    expect(l1).toMatchObject({ remarque: original1.remarque, colonne: 9, logement: '12' });
    for (const id of [destId(2), destId(3)]) expect((await ligne(id)).supprime_le).toBeNull();
    expect(await s.rpc(TEL1, 'admin_annuler_fusion_destinataires', [fusion(1), true])).toEqual({ statut: 'deja-annulee' });
    const hist = (await s.rpc(TEL1, 'admin_fusions_destinataires', [T1])) as { annulee_le: string | null; annulable: boolean }[];
    expect(hist).toHaveLength(1);
    expect(hist[0].annulable).toBe(false);
  });

  it('annulation impossible au-delà de 30 jours', async () => {
    await troisFiches();
    const avant = await avantDe(destId(1), destId(2));
    await fusionner(TEL1, [{ id: fusion(1), conserve: destId(1), retires: [destId(2)], avant, final: {} }]);
    await s.admin(`update tri.fusions_destinataires set le = now() - interval '31 days'`);
    expect(await s.rpc(TEL1, 'admin_annuler_fusion_destinataires', [fusion(1), true])).toEqual({ statut: 'delai-depasse' });
  });

  it('migration 0015 rejouable : données existantes intactes, anciennes lectures inchangées, tables internes inaccessibles', async () => {
    await troisFiches();
    const photo = () => s.admin('select (select jsonb_agg(d order by id) from tri.destinataires d) as d, (select jsonb_agg(t order by id) from tri.tournees t) as t');
    const avant = await photo();
    await s.pg.exec(migration0015);
    await s.pg.exec(migration0015);
    expect(await photo()).toEqual(avant);
    expect(JSON.stringify(await s.rpc(FACTEUR, 'changements_depuis_v3', [0, 1000, T1]))).toContain(destId(3));
    await expect(s.requeteClient(TEL1, 'select * from tri.fusions_destinataires')).rejects.toThrow(/permission denied/);
    await expect(s.rpc(null, 'admin_fusions_destinataires', [T1], 'anon')).rejects.toThrow(/permission denied/);
  });
});
