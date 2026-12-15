import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { detecterDoublons } from '../doublons/detection';
import { apercuFusion, DECISIONS_VIDES, type ContexteFusion } from '../doublons/fusion';
import type { Person } from '../types/person';
import type { FusionServeur } from './contrats';
import { donneesSync, ligneDestinataire } from './modele';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
import { Telephone, uuid } from './test/simulation';

/**
 * FUSION DES DOUBLONS : moteur de synchronisation réel, serveur = vrai schéma
 * SQL (PostgreSQL en mémoire). Données EXCLUSIVEMENT fictives.
 */

let s: ServeurPglite;
let A: Telephone;
let B: Telephone;
let T1 = '';
let T2 = '';

async function nouveauTelephone(): Promise<Telephone> {
  const t = new Telephone(s, uuid('a'));
  expect(await t.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
  return t;
}

const ctx = (t: Telephone): ContexteFusion => ({ boites: [], plans: [], occupants: t.depot.donnees.destinataires, today: '2026-12-15' });

/** Fusions telles que l'écran ADMIN les prépare, d'après les données du téléphone. */
function preparer(t: Telephone): FusionServeur[] {
  return detecterDoublons(t.depot.donnees.destinataires)
    .map((g) => ({ g, a: apercuFusion(g, DECISIONS_VIDES, ctx(t)) }))
    .filter(({ a }) => a.automatique)
    .map(({ g, a }) => ({
      id: uuid('f'),
      conserve: a.conserve as string,
      retires: a.retires,
      avant: Object.fromEntries(g.fiches.map((p) => [p.id, donneesSync('destinataires', ligneDestinataire(p as Person & { tourneeId: string }))])),
      final: donneesSync('destinataires', ligneDestinataire({ ...(a.finale as Person), tourneeId: g.tourneeId })),
    }));
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  A = await nouveauTelephone();
  B = await nouveauTelephone();
  await A.sync();
  await B.sync();
  T1 = uuid('b');
  T2 = uuid('b');
  A.depot.ajouterTournee(T1, 'Tournée 27');
  A.depot.ajouterTournee(T2, 'Tournée 28');
  await A.sync();
  await B.sync();
});

describe('Fusion des doublons : synchronisation', () => {
  it('3 fiches identiques fusionnées : même fiche finale partout, RFX et remarques conservés', async () => {
    const [x, y, z] = [uuid('d'), uuid('d'), uuid('d')];
    A.depot.ajouter(x, T1, { nom: 'DUPONT', prenom: 'Jean', remarque: 'Interphone HS' });
    A.depot.ajouter(y, T1, { nom: 'Dupont', prenom: 'Jean', rfx: true });
    A.depot.ajouter(z, T1, { nom: 'DUPONT', prenom: 'jean', remarque: 'Boîte abîmée' });
    await A.sync();
    await B.sync();
    const fusions = preparer(A);
    expect(fusions).toHaveLength(1);
    expect((await A.reseau.fusionnerDestinataires(fusions))[0].statut).toBe('applique');
    await A.sync();
    await B.sync();
    for (const t of [A, B]) {
      expect(t.depot.donnees.destinataires).toHaveLength(1);
      const f = t.depot.donnees.destinataires[0];
      expect(f.id).toBe(fusions[0].conserve);
      expect(f.rfx).toBe(true);
      expect(f.remarque?.split('\n').sort()).toEqual(['Boîte abîmée', 'Interphone HS']);
      expect(detecterDoublons(t.depot.donnees.destinataires)).toEqual([]);
    }
  });

  it('ancien téléphone hors connexion : sa modification tardive est conservée en anomalie, la fiche ne réapparaît jamais', async () => {
    const [x, y] = [uuid('d'), uuid('d')];
    A.depot.ajouter(x, T1, { nom: 'MARTIN', prenom: 'Lise' });
    A.depot.ajouter(y, T1, { nom: 'MARTIN', prenom: 'Lise', logement: '12' });
    await A.sync();
    await B.sync();
    B.reseau.horsLigne = true;
    const fusions = preparer(A);
    await A.reseau.fusionnerDestinataires(fusions);
    await A.sync();
    // Pendant ce temps, B (hors connexion) modifie la fiche qui sera retirée.
    const retiree = fusions[0].retires[0];
    B.depot.modifier(retiree, { remarque: 'Saisie tardive' });
    await B.sync().catch(() => undefined);
    B.reseau.horsLigne = false;
    await B.sync();
    await B.sync();
    expect(B.depot.donnees.destinataires.map((p) => p.id)).toEqual([fusions[0].conserve]);
    expect(B.depot.donnees.destinataires[0].logement).toBe('12');
    const anomalies = (await B.moteur.historiqueConflits()).filter((c) => c.enregistrementId === retiree);
    expect(anomalies[0]).toMatchObject({ type: 'modification-sur-supprime' });
    expect(anomalies[0].message).toContain('Fiche fusionnée avec un doublon');
    expect(JSON.stringify(anomalies[0].valeurEcartee)).toContain('Saisie tardive');
    expect(await s.admin('select count(*)::int as n from tri.destinataires where supprime_le is null')).toEqual([{ n: 1 }]);
  });

  it('modification concurrente après l’aperçu : rien n’est fusionné ; aperçu actualisé puis nouvelle validation', async () => {
    const [x, y] = [uuid('d'), uuid('d')];
    A.depot.ajouter(x, T1, { nom: 'PETIT', prenom: 'Noé' });
    A.depot.ajouter(y, T1, { nom: 'PETIT', prenom: 'Noé' });
    await A.sync();
    await B.sync();
    const perime = preparer(A);
    B.depot.modifier(y, { logement: '3B' });
    await B.sync();
    expect((await A.reseau.fusionnerDestinataires(perime))[0]).toMatchObject({ statut: 'modifie', modifiees: [y] });
    await A.sync();
    const frais = preparer(A);
    expect((await A.reseau.fusionnerDestinataires(frais))[0].statut).toBe('applique');
    await A.sync();
    expect(A.depot.donnees.destinataires).toHaveLength(1);
    expect(A.depot.donnees.destinataires[0].logement).toBe('3B');
  });

  it('isolation des tournées : homonymes de deux tournées jamais regroupés ni fusionnés', async () => {
    A.depot.ajouter(uuid('d'), T1, { nom: 'ROBERT', prenom: 'Ana' });
    A.depot.ajouter(uuid('d'), T2, { nom: 'ROBERT', prenom: 'Ana' });
    await A.sync();
    expect(preparer(A)).toEqual([]);
  });

  it('annulation : les fiches reviennent sur tous les téléphones', async () => {
    const [x, y] = [uuid('d'), uuid('d')];
    A.depot.ajouter(x, T1, { nom: 'LEROY', prenom: 'Tom', colonne: 2 });
    A.depot.ajouter(y, T1, { nom: 'LEROY', prenom: 'Tom', colonne: null, remarque: 'Chien' });
    await A.sync();
    await B.sync();
    const fusions = preparer(A);
    expect(await A.reseau.fusionnerDestinataires(fusions)).toEqual([expect.objectContaining({ statut: 'applique' })]);
    await B.sync();
    expect(B.depot.donnees.destinataires).toHaveLength(1);
    expect(await A.reseau.annulerFusionDestinataires(fusions[0].id, false)).toMatchObject({ statut: 'annulee' });
    await A.sync();
    await B.sync();
    for (const t of [A, B]) {
      expect(t.depot.donnees.destinataires.map((p) => p.id).sort()).toEqual([x, y].sort());
      expect(t.depot.destinataire(x)).toMatchObject({ remarque: null, colonne: 2 });
    }
  });

  it('fusion en masse : 300 groupes exacts en une opération, chacun atomique', async () => {
    for (let i = 0; i < 300; i++) {
      const adresse = `${i + 1} Rue des Essais`;
      A.depot.ajouter(uuid('d'), T1, { nom: 'GROUPE', prenom: `P${i}`, adresse });
      A.depot.ajouter(uuid('d'), T1, { nom: 'GROUPE', prenom: `P${i}`, adresse, logement: String(i) });
    }
    await A.sync();
    const fusions = preparer(A);
    expect(fusions).toHaveLength(300);
    const t0 = performance.now();
    const r = [
      ...(await A.reseau.fusionnerDestinataires(fusions.slice(0, 150))),
      ...(await A.reseau.fusionnerDestinataires(fusions.slice(150))),
    ];
    const ms = performance.now() - t0;
    expect(r.every((x) => x.statut === 'applique')).toBe(true);
    await A.sync();
    expect(A.depot.donnees.destinataires).toHaveLength(300);
    expect(A.depot.donnees.destinataires.every((p) => p.logement !== null)).toBe(true);
    expect(ms).toBeLessThan(30_000);
  });
});
