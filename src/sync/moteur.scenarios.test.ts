import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest, type ServeurPglite } from './simulation/serveurPglite';
import { Telephone, uuid } from './test/simulation';

/**
 * Scénarios MULTI-TÉLÉPHONES : moteur de synchronisation réel, serveur = vrai
 * schéma SQL (PostgreSQL en mémoire). Données fictives uniquement.
 */

let s: ServeurPglite;
let A: Telephone;
let B: Telephone;
let T1 = '';
let R1 = '';

async function nouveauTelephone(): Promise<Telephone> {
  const t = new Telephone(s, uuid('a'));
  expect(await t.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
  return t;
}

async function serveurCompte(sql: string, params: unknown[] = []): Promise<number> {
  const [r] = await s.admin(`select count(*)::int as n from ${sql}`, params);
  return r.n as number;
}

beforeAll(async () => {
  s = await serveurDeTest();
});

beforeEach(async () => {
  await s.reinitialiser();
  A = await nouveauTelephone();
  B = await nouveauTelephone();
  // Liaison des deux téléphones (vierges), puis A crée une tournée partagée.
  await A.sync();
  await B.sync();
  T1 = uuid('b');
  R1 = uuid('c');
  A.depot.ajouterTournee(T1, 'Tournée 21');
  A.depot.ajouterRue(R1, T1, 'Rue des Essais');
  A.depot.ajouter('d0000000-0000-4000-8000-000000000001', T1, { nom: 'DUPONT', rueId: R1, adresse: '3 Rue des Essais', remarque: 'Origine' });
  await A.sync();
  await B.sync();
});

const D1 = 'd0000000-0000-4000-8000-000000000001';

describe('Synchronisation de base', () => {
  it('les données créées sur A arrivent sur B à l’identique (identifiants et relations)', async () => {
    expect(B.depot.donnees.tournees.map((t) => t.nom)).toEqual(['Tournée 21']);
    expect(B.depot.destinataire(D1)).toMatchObject({ nom: 'DUPONT', rueId: R1, tourneeId: T1, remarque: 'Origine' });
    expect(A.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    expect(B.moteur.etat.statut).toBe('synchronise');
  });

  it('modification et suppression se propagent ; la suppression est logique sur le serveur', async () => {
    A.depot.modifier(D1, { colonne: 9 });
    await A.sync();
    await B.sync();
    expect(B.depot.destinataire(D1)?.colonne).toBe(9);
    B.depot.supprimer(D1);
    await B.sync();
    await A.sync();
    expect(A.depot.destinataire(D1)).toBeUndefined();
    expect(await serveurCompte('tri.destinataires where supprime_le is not null')).toBe(1);
  });
});

describe('Modifications simultanées et conflits', () => {
  it('champs différents : fusion automatique, aucun conflit', async () => {
    A.depot.modifier(D1, { remarque: 'Remarque de A' });
    B.depot.modifier(D1, { colonne: 12 });
    await A.sync();
    await B.sync();
    await A.sync();
    for (const t of [A, B]) {
      expect(t.depot.destinataire(D1)).toMatchObject({ remarque: 'Remarque de A', colonne: 12 });
      expect(t.moteur.etat.conflitsNonLus).toBe(0);
    }
  });

  it('même champ : résolution déterministe (dernier reçu par le serveur), valeur écartée dans l’historique', async () => {
    A.depot.modifier(D1, { remarque: 'Version A' });
    B.depot.modifier(D1, { remarque: 'Version B' });
    await A.sync();
    await B.sync();
    await A.sync();
    expect(A.depot.destinataire(D1)?.remarque).toBe('Version B');
    expect(B.depot.destinataire(D1)?.remarque).toBe('Version B');
    expect(A.moteur.etat.statut).toBe('conflit');
    const historique = await A.moteur.historiqueConflits();
    expect(historique).toContainEqual(
      expect.objectContaining({ type: 'meme-champ', groupe: 'remarque', valeurEcartee: { remarque: 'Version A' }, valeurRetenue: { remarque: 'Version B' } }),
    );
    await A.moteur.marquerConflitsLus();
    expect(A.moteur.etat.statut).toBe('synchronise');
  });

  it('réexpédition : les deux dates viennent toujours du même téléphone', async () => {
    A.depot.modifier(D1, { reexpedition: true, reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30' });
    B.depot.modifier(D1, { reexpedition: true, reexpeditionDebut: '2027-03-01', reexpeditionFin: '2027-03-31' });
    await A.sync();
    await B.sync();
    await A.sync();
    for (const t of [A, B]) {
      expect(t.depot.destinataire(D1)).toMatchObject({ reexpeditionDebut: '2027-03-01', reexpeditionFin: '2027-03-31' });
    }
  });

  it('saisie PENDANT une synchronisation : conservée, puis envoyée', async () => {
    A.depot.modifier(D1, { remarque: 'Avant envoi' });
    A.reseau.pendantEnvoi = () => A.depot.modifier(D1, { colonne: 7 });
    await A.sync();
    expect(A.depot.destinataire(D1)).toMatchObject({ remarque: 'Avant envoi', colonne: 7 });
    await A.sync();
    await B.sync();
    expect(B.depot.destinataire(D1)).toMatchObject({ remarque: 'Avant envoi', colonne: 7 });
  });
});

describe('Pertes de réseau, réponses perdues, redémarrages', () => {
  it('hors connexion : tout fonctionne localement, modifications en attente, envoi au retour du réseau', async () => {
    A.reseau.horsLigne = true;
    A.depot.ajouter(uuid('d'), T1, { nom: 'HORSLIGNE' });
    A.depot.modifier(D1, { remarque: 'Hors ligne' });
    await A.sync();
    expect(A.moteur.etat).toMatchObject({ statut: 'hors-connexion', enAttente: 2 });
    A.reseau.horsLigne = false;
    await A.sync();
    expect(A.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    await B.sync();
    expect(B.depot.donnees.destinataires.map((p) => p.nom).sort()).toEqual(['DUPONT', 'HORSLIGNE']);
  });

  it('réponse perdue puis application tuée : le lot est renvoyé à l’identique, rien n’est appliqué deux fois', async () => {
    const id = uuid('d');
    A.depot.ajouter(id, T1, { nom: 'UNEFOIS' });
    A.depot.modifier(D1, { colonne: 4 });
    A.reseau.prochainePanneEnvoi = 'reponse-perdue';
    await A.sync();
    expect(A.moteur.etat.statut).toBe('hors-connexion');
    const lot = A.meta.lireDirect().lot;
    expect(lot?.operations).toHaveLength(2); // lot persistant

    A.redemarrer();
    await A.sync();
    expect(await serveurCompte(`tri.destinataires where nom = 'UNEFOIS'`)).toBe(1);
    expect(await s.admin('select version::int as v from tri.destinataires where id = $1', [D1])).toEqual([{ v: 2 }]);
    expect(A.meta.lireDirect().lot).toBeNull();
    expect(A.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
  });

  it('réseau coupé avant l’envoi : renvoi ultérieur, aucune perte', async () => {
    A.depot.modifier(D1, { remarque: 'Après coupure' });
    A.reseau.prochainePanneEnvoi = 'reseau-coupe';
    await A.sync();
    await A.sync();
    await B.sync();
    expect(B.depot.destinataire(D1)?.remarque).toBe('Après coupure');
  });

  it('arrêt brutal entre l’écriture des données et celle de l’état : aucun écrasement au redémarrage', async () => {
    B.depot.modifier(D1, { remarque: 'De B' });
    await B.sync();
    A.depot.panneApresAppliquer = true; // A reçoit la modification de B puis « meurt »
    await A.sync();
    expect(A.moteur.etat.statut).toBe('erreur');
    A.redemarrer();
    await A.sync();
    expect(A.depot.destinataire(D1)?.remarque).toBe('De B');
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([{ remarque: 'De B' }]);
    expect(A.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
  });

  it('état non enregistré après un envoi réussi : le renvoi est reconnu (idempotent)', async () => {
    A.depot.ajouter(uuid('d'), T1, { nom: 'IDEMPOTENT' });
    A.meta.panneProchainEnregistrement = false;
    const appels = A.reseau.appelsEnvoi;
    // Le lot est enregistré, envoyé, appliqué… puis l'enregistrement final échoue.
    let compteur = 0;
    const meta = A.meta;
    const original = meta.enregistrer.bind(meta);
    meta.enregistrer = async (e) => {
      compteur++;
      if (e.lot === null && compteur > 1 && A.reseau.appelsEnvoi > appels) {
        meta.enregistrer = original;
        throw new Error('Arrêt brutal simulé');
      }
      return original(e);
    };
    await A.sync();
    A.redemarrer();
    await A.sync();
    expect(await serveurCompte(`tri.destinataires where nom = 'IDEMPOTENT'`)).toBe(1);
    expect(A.moteur.etat.statut).toBe('synchronise');
  });
});

describe('Suppressions concurrentes et réapparition', () => {
  it('A supprime, B modifie hors connexion : la suppression gagne, les valeurs de B sont conservées', async () => {
    A.depot.supprimer(D1);
    B.depot.modifier(D1, { remarque: 'Modifiée par B' });
    await A.sync();
    await B.sync();
    expect(B.depot.destinataire(D1)).toBeUndefined();
    expect(await B.moteur.historiqueConflits()).toContainEqual(
      expect.objectContaining({ type: 'modification-sur-supprime', valeurEcartee: expect.objectContaining({ remarque: 'Modifiée par B' }) }),
    );
    await A.sync();
    expect(A.depot.destinataire(D1)).toBeUndefined(); // jamais réapparue
    expect(await serveurCompte('tri.destinataires where supprime_le is null')).toBe(0);
  });

  it('suppression simultanée sur deux téléphones : sans erreur', async () => {
    A.depot.supprimer(D1);
    B.depot.supprimer(D1);
    await A.sync();
    await B.sync();
    expect(A.moteur.etat.statut).toBe('synchronise');
    expect(B.moteur.etat.statut).toBe('synchronise');
  });

  it('tournée supprimée sur A pendant que B y ajoute une fiche : la fiche de B est conservée dans l’historique', async () => {
    const id = uuid('d');
    B.depot.ajouter(id, T1, { nom: 'ORPHELINE' });
    A.depot.supprimerTournee(T1);
    await A.sync(); // 1 destinataire < seuil : accepté
    expect(A.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    await B.sync();
    // Plus aucune tournée partagée : tournée vide locale non partagée créée.
    expect(B.depot.donnees.tournees.map((t) => t.nom)).toEqual(['Tournée principale']);
    expect(B.depot.donnees.tournees[0].id).not.toBe(T1);
    expect(B.moteur.etat.statut).toBe('conflit');
    await B.sync();
    expect(B.reseau.appelsEnvoi).toBe(0); // la tournée locale n'est pas envoyée
    expect(await B.moteur.historiqueConflits()).toContainEqual(
      expect.objectContaining({ enregistrementId: id, valeurEcartee: expect.objectContaining({ nom: 'ORPHELINE' }) }),
    );
  });
});

describe('Suppressions massives', () => {
  const ids: string[] = [];
  beforeEach(async () => {
    ids.length = 0;
    for (let i = 0; i < 29; i++) {
      const id = uuid('d');
      ids.push(id);
      A.depot.ajouter(id, T1, { nom: `FICTIF${i}` });
    }
    await A.sync();
    await B.sync();
  });

  it('25 suppressions : confirmation exigée, autres modifications envoyées, copie de sécurité avant', async () => {
    for (const id of ids.slice(0, 25)) A.depot.supprimer(id);
    A.depot.modifier(D1, { remarque: 'Envoyée malgré tout' });
    await A.sync();
    expect(A.moteur.etat).toMatchObject({ statut: 'confirmation-requise', confirmations: { [T1]: 25 } });
    expect(await serveurCompte('tri.destinataires where supprime_le is not null')).toBe(0);
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([{ remarque: 'Envoyée malgré tout' }]);

    await A.moteur.confirmerSuppressionMassive(T1);
    expect(A.depot.copies).toHaveLength(1);
    expect(await serveurCompte('tri.destinataires where supprime_le is not null')).toBe(25);
    expect(A.moteur.etat.statut).toBe('synchronise');

    await B.sync(); // B reçoit 25 suppressions : copie de sécurité locale AVANT
    expect(B.depot.copies).toHaveLength(1);
    expect(B.depot.copies[0].donnees.destinataires).toHaveLength(30);
    expect(B.depot.donnees.destinataires).toHaveLength(5);
  });

  it('cumul sur plusieurs lots : le serveur exige une confirmation', async () => {
    const C = new Telephone(s, uuid('a'), { suppressions: 1000, pourcentage: 100, minimumPourcentage: 1000 });
    expect(await C.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST)).toMatchObject({ ok: true });
    await C.sync();
    await s.admin('update tri.config set seuil_pourcentage = 100');
    for (let lot = 0; lot < 5; lot++) {
      for (const id of ids.slice(lot * 4, lot * 4 + 4)) C.depot.supprimer(id);
      await C.sync();
    }
    expect(C.moteur.etat).toMatchObject({ statut: 'confirmation-requise' });
    expect(await serveurCompte('tri.destinataires where supprime_le is not null')).toBe(16);
  });

  it('un téléphone VIERGE ne provoque jamais de suppression sur le serveur', async () => {
    const C = await nouveauTelephone();
    await C.sync();
    expect(C.reseau.appelsEnvoi).toBe(0);
    expect(C.depot.donnees.destinataires).toHaveLength(30);
    expect(await serveurCompte('tri.destinataires where supprime_le is null')).toBe(30);
  });
});

describe('Première liaison d’un téléphone qui a déjà des données', () => {
  it('aucun envoi ni fusion automatique ; les nouvelles tournées créées ensuite sont partagées', async () => {
    const C = await nouveauTelephone();
    const locale = uuid('b');
    C.depot.ajouterTournee(locale, 'Tournée 21'); // même nom qu'une tournée du serveur
    C.depot.ajouter(uuid('d'), locale, { nom: 'LOCAL' });
    await C.sync();
    expect(C.reseau.appelsEnvoi).toBe(0);
    expect(await serveurCompte(`tri.destinataires where nom = 'LOCAL'`)).toBe(0);
    // Les deux tournées coexistent sur le téléphone, rien n'est fusionné.
    expect(C.depot.donnees.tournees.map((t) => t.id).sort()).toEqual([locale, T1].sort());
    expect(C.moteur.etat.enAttente).toBe(0);

    const partagee = uuid('b');
    C.depot.ajouterTournee(partagee, 'Tournée 30');
    await C.sync();
    expect(await serveurCompte(`tri.tournees where nom = 'Tournée 30'`)).toBe(1);
  });
});

describe('Cloisonnement des tournées', () => {
  it('une relation interdite est refusée par le serveur, la saisie locale est conservée et non renvoyée en boucle', async () => {
    const T2 = uuid('b');
    A.depot.ajouterTournee(T2, 'Tournée 22');
    await A.sync();
    // Fiche de T2 pointant (indûment) vers une rue de T1 : contournement simulé.
    const id = uuid('d');
    A.depot.donnees.destinataires.push({ ...A.depot.destinataire(D1)!, id, tourneeId: T2, rueId: R1 });
    await A.sync();
    expect(await serveurCompte('tri.destinataires where id = $1', [id])).toBe(0);
    expect(A.depot.destinataire(id)).toBeDefined();
    expect(await A.moteur.historiqueConflits()).toContainEqual(expect.objectContaining({ type: 'refus', enregistrementId: id }));
    const appels = A.reseau.appelsEnvoi;
    await A.sync();
    expect(A.reseau.appelsEnvoi).toBe(appels); // pas de renvoi tant que rien ne change
  });

  it('les données reçues restent dans leur tournée (contrôle d’intégrité local à chaque application)', async () => {
    const T2 = uuid('b');
    A.depot.ajouterTournee(T2, 'Tournée 22');
    A.depot.ajouter(uuid('d'), T2, { nom: 'DE T2' });
    await A.sync();
    await B.sync();
    expect(B.depot.donnees.destinataires.find((p) => p.nom === 'DE T2')?.tourneeId).toBe(T2);
    expect(B.depot.destinataire(D1)?.tourneeId).toBe(T1);
  });
});

describe('Importations', () => {
  it('600 destinataires importés : envoyés par lots, reçus par pages, sans doublon', async () => {
    for (let i = 0; i < 600; i++) A.depot.ajouter(uuid('d'), T1, { nom: `IMPORT${i}` });
    await A.sync();
    expect(A.reseau.appelsEnvoi).toBeGreaterThanOrEqual(3); // création initiale + 2 lots
    expect(await serveurCompte('tri.destinataires where supprime_le is null')).toBe(601);
    await B.sync();
    expect(B.depot.donnees.destinataires).toHaveLength(601);
    expect(new Set(B.depot.donnees.destinataires.map((p) => p.id)).size).toBe(601);
  }, 60000);
});

describe('Accès retiré à un téléphone', () => {
  it('synchronisation suspendue, données et modifications locales conservées, reprise après réinscription', async () => {
    await B.reseau.revoquerAppareil(A.session);
    A.depot.modifier(D1, { remarque: 'En attente de réinscription' });
    await A.sync();
    expect(A.moteur.etat).toMatchObject({ statut: 'acces-requis', enAttente: 1 });
    expect(A.depot.destinataire(D1)?.remarque).toBe('En attente de réinscription');
    const { jeton } = await B.reseau.creerInvitation('Téléphone A');
    expect(await A.reseau.inscrireAppareil(jeton, T1)).toEqual({ ok: true });
    await A.sync();
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([
      { remarque: 'En attente de réinscription' },
    ]);
  });
});

describe('Téléphone de facteur (sans session administrateur)', () => {
  let F: Telephone;

  beforeEach(async () => {
    F = new Telephone(s, uuid('a'));
    const { jeton } = await A.reseau.creerInvitation('Facteur fictif');
    expect(await F.reseau.inscrireAppareil(jeton, T1)).toEqual({ ok: true });
    await F.sync();
  });

  it('ajoute et modifie des destinataires normalement', async () => {
    expect(F.depot.destinataire(D1)).toBeDefined();
    F.depot.modifier(D1, { remarque: 'Remarque du facteur' });
    await F.sync();
    expect(F.moteur.etat.statut).toBe('synchronise');
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([
      { remarque: 'Remarque du facteur' },
    ]);
  });

  it('suppression mise en attente hors connexion : refusée par le serveur, fiche rétablie, anomalie notée', async () => {
    F.depot.supprimer(D1);
    await F.sync();
    expect(await serveurCompte('tri.destinataires where id = $1 and supprime_le is null', [D1])).toBe(1);
    expect(F.depot.destinataire(D1)).toBeDefined();
    const conflits = await F.moteur.historiqueConflits();
    expect(conflits.some((c) => c.enregistrementId === D1 && /administrateur/.test(c.message ?? ''))).toBe(true);
    // Rien n'est renvoyé en boucle.
    await F.sync();
    expect(F.moteur.etat.enAttente).toBe(0);
  });

  it('session admin expirée entre la saisie hors connexion et l’envoi : suppression refusée', async () => {
    await s.admin(`update tri.appareils set admin_jusqua = now() - interval '1 minute' where user_id = $1`, [A.session]);
    A.depot.supprimer(D1);
    await A.sync();
    expect(A.moteur.etat).toMatchObject({ statut: 'tournee-requise', enAttente: 1 });
    await B.reseau.affecterTournee(A.session, T1);
    await A.sync();
    await A.sync();
    expect(await serveurCompte('tri.destinataires where id = $1 and supprime_le is null', [D1])).toBe(1);
    expect(A.depot.destinataire(D1)).toBeDefined();
  });
});

describe('Suppression DÉFINITIVE d’une tournée', () => {
  it('téléphone hors connexion : à la reprise, tout disparaît (même ses saisies), sans copie ni conflit conservé', async () => {
    const T2 = uuid('b');
    A.depot.ajouterTournee(T2, 'Tournée 22');
    await A.sync();
    await B.sync();
    // B, hors connexion, modifie une fiche et en crée une nouvelle dans T1.
    B.reseau.horsLigne = true;
    B.depot.modifier(D1, { remarque: 'Saisie hors connexion' });
    B.depot.ajouter(uuid('d'), T1, { nom: 'NOUVEAU', remarque: 'Jamais envoyée' });
    await B.sync();
    expect(B.moteur.etat.statut).toBe('hors-connexion');

    expect(await A.reseau.supprimerTourneeDefinitivement(T1)).toMatchObject({ statut: 'efface' });
    await A.sync();
    expect(A.depot.donnees.tournees.map((t) => t.nom)).toEqual(['Tournée 22']);

    B.reseau.horsLigne = false;
    await B.sync();
    expect(B.depot.donnees.tournees.map((t) => t.nom)).toEqual(['Tournée 22']);
    expect(B.depot.donnees.destinataires.filter((p) => p.tourneeId === T1)).toHaveLength(0);
    expect(B.depot.donnees.rues.filter((r) => r.tourneeId === T1)).toHaveLength(0);
    expect(B.depot.copies).toHaveLength(0);
    expect(JSON.stringify(await B.moteur.historiqueConflits())).not.toMatch(/hors connexion|Jamais envoyée/i);
    expect(B.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    expect(await serveurCompte('tri.tournees where id = $1', [T1])).toBe(0);
  });
});

describe('Contrôle d’adresse : boîtes partagées et retrait d’occupant', () => {
  it('facteur hors connexion : boîte, rattachement et retrait synchronisés vers les autres téléphones', async () => {
    const F = new Telephone(s, uuid('a'));
    const { jeton } = await A.reseau.creerInvitation('Facteur fictif');
    expect(await F.reseau.inscrireAppareil(jeton, T1)).toEqual({ ok: true });
    await F.sync();
    const B1 = uuid('e');
    const D2 = uuid('d');
    F.depot.donnees.boites = [
      { id: B1, tourneeId: T1, adresse: '3 Rue des Essais', numeroRue: 3, rueId: R1, panneau: 1, colonne: 4, logement: null,
        etat: 'modifie', verifieLe: '2027-03-05T09:00:00.000Z', signature: 'x', controleCompletLe: null, nbAjoutes: 1, nbModifies: 0, nbRetires: 0 },
    ];
    F.depot.modifier(D1, { boiteId: B1 } as never);
    F.depot.ajouter(D2, T1, { nom: 'COLOC', boiteId: B1 } as never);
    await F.sync();
    expect(F.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    await B.sync();
    expect(B.depot.donnees.boites?.map((b) => b.id)).toEqual([B1]);
    expect(B.depot.destinataire(D2)?.boiteId).toBe(B1);

    // Retrait d'UN occupant par le facteur, préparé hors connexion.
    F.reseau.horsLigne = true;
    await F.moteur.marquerRetrait(D1, B1);
    F.depot.supprimer(D1);
    await F.sync();
    F.reseau.horsLigne = false;
    await F.sync();
    expect(F.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    await B.sync();
    expect(B.depot.destinataire(D1)).toBeUndefined();
    expect(B.depot.destinataire(D2)).toBeDefined();
  });
});

describe('Tournée du téléphone : réaffectation, migration, nettoyage local', () => {
  let F: Telephone;
  let T2 = '';
  const D2 = 'd0000000-0000-4000-8000-000000000002';
  const tournees = (t: Telephone) => [...new Set(t.depot.donnees.tournees.map((x) => x.id))].sort();
  const anomalies = () => s.admin(`select valeur_ecartee as v, tournee_id from tri.conflits where message = 'tournee-non-autorisee' order by id`);

  beforeEach(async () => {
    T2 = uuid('b');
    A.depot.ajouterTournee(T2, 'Tournée 22');
    A.depot.ajouter(D2, T2, { nom: 'DE T2' });
    await A.sync();
    F = new Telephone(s, uuid('a'));
    const { jeton } = await A.reseau.creerInvitation('Facteur fictif');
    expect(await F.reseau.inscrireAppareil(jeton, T1)).toEqual({ ok: true });
    await F.sync();
  });

  it('facteur : reçoit uniquement sa tournée', () => {
    expect(tournees(F)).toEqual([T1]);
    expect(F.depot.donnees.destinataires.map((p) => p.id)).toEqual([D1]);
    expect(F.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
  });

  it('réaffectation avec saisies hors connexion : transmises à l’ADMIN, cache nettoyé, serveur intact, puis applicables', async () => {
    F.reseau.horsLigne = true;
    F.depot.modifier(D1, { remarque: 'Saisie hors connexion' });
    const D3 = uuid('d');
    F.depot.ajouter(D3, T1, { nom: 'NOUVEAU' });
    await F.sync();
    await A.reseau.affecterTournee(F.session, T2);
    F.reseau.horsLigne = false;
    await F.sync();
    expect(tournees(F)).toEqual([T2]);
    expect(F.depot.donnees.destinataires.map((p) => p.id)).toEqual([D2]);
    expect(F.moteur.etat).toMatchObject({ enAttente: 0, horsTournee: 0, transmises: 2 });
    // Ancienne tournée INTACTE sur le serveur.
    expect(await serveurCompte('tri.destinataires where tournee_id = $1 and supprime_le is null', [T1])).toBe(1);
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([{ remarque: 'Origine' }]);
    expect(await anomalies()).toHaveLength(2);
    // ADMIN : applique les deux saisies depuis les anomalies.
    await A.sync();
    for (const c of (await A.moteur.historiqueConflits()).filter((x) => x.message === 'tournee-non-autorisee')) {
      await A.moteur.appliquerSaisieEcartee(c.id);
    }
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([{ remarque: 'Saisie hors connexion' }]);
    expect(A.depot.destinataire(D3)?.nom).toBe('NOUVEAU');
    // Retour à T1 : tout est relu.
    await A.reseau.affecterTournee(F.session, T1);
    await F.sync();
    expect(F.depot.donnees.destinataires.map((p) => p.id).sort()).toEqual([D1, D3].sort());
  });

  it('lot envoyé, réponse perdue, PUIS réaffectation : appliqué une seule fois, aucune fausse anomalie', async () => {
    F.depot.modifier(D1, { remarque: 'Déjà reçue' });
    F.reseau.prochainePanneEnvoi = 'reponse-perdue';
    await F.sync();
    await A.reseau.affecterTournee(F.session, T2);
    F.redemarrer();
    await F.sync();
    expect(await s.admin('select remarque from tri.destinataires where id = $1', [D1])).toEqual([{ remarque: 'Déjà reçue' }]);
    expect(await anomalies()).toHaveLength(0);
    expect(F.moteur.etat).toMatchObject({ horsTournee: 0, transmises: 0, enAttente: 0 });
    expect(tournees(F)).toEqual([T2]);
  });

  it('arrêt brutal pendant le nettoyage : repris, jamais transformé en suppression', async () => {
    F.depot.modifier(D1, { remarque: 'À sauver' });
    await A.reseau.affecterTournee(F.session, T2);
    F.depot.panneApresAppliquer = true;
    await F.sync();
    expect(F.moteur.etat.statut).toBe('erreur');
    F.redemarrer();
    await F.sync();
    expect(tournees(F)).toEqual([T2]);
    expect(await serveurCompte('tri.destinataires where supprime_le is null')).toBe(2);
    const a = await anomalies();
    expect(a.map((x) => (x.v as { type: string }).type)).toEqual(['modifier']);
  });

  it('téléphone d’AVANT l’affectation (toutes les tournées en cache) : bloqué sans rien perdre, choix, nettoyage', async () => {
    // État d'une version antérieure : cache complet, aucun périmètre connu.
    await s.admin('update tri.appareils set tournee_id = null where user_id = $1', [F.session]);
    F.depot.donnees = structuredClone(A.depot.donnees);
    const { perimetre: _p, curseursConflits: _c, tourneeAffectee: _t, ...ancien } = A.meta.lireDirect();
    await F.meta.enregistrer({ ...ancien, etaitAdmin: false, tourneesNonPartagees: [] });
    F.redemarrer();
    F.depot.modifier(D1, { remarque: 'Attente T1' });
    F.depot.modifier(D2, { remarque: 'Attente T2' });
    await F.sync();
    expect(F.moteur.etat).toMatchObject({ statut: 'tournee-requise', enAttente: 2 });
    expect(tournees(F)).toEqual([T1, T2].sort()); // rien n'est retiré avant le choix
    expect(F.reseau.appelsEnvoi).toBe(0);

    expect(await F.reseau.choisirTournee(T1)).toEqual({ ok: true });
    await F.sync();
    expect(tournees(F)).toEqual([T1]);
    expect(await s.admin('select id, remarque from tri.destinataires order by nom')).toEqual([
      { id: D2, remarque: null },
      { id: D1, remarque: 'Attente T1' },
    ]);
    expect(await anomalies()).toMatchObject([{ tournee_id: T2, v: { apres: { remarque: 'Attente T2' } } }]);
    expect(F.moteur.etat).toMatchObject({ enAttente: 0, transmises: 1 });
  });

  it('session ADMIN expirée hors connexion : saisies gardées, envoyées à la session suivante', async () => {
    await A.reseau.affecterTournee(A.session, T1);
    const D4 = uuid('d');
    A.depot.ajouter(D4, T2, { nom: 'IMPORT ADMIN' });
    await s.admin(`update tri.appareils set admin_jusqua = now() - interval '1 minute' where user_id = $1`, [A.session]);
    await A.sync();
    expect(tournees(A)).toEqual([T1]);
    expect(A.moteur.etat.horsTournee).toBe(1);
    expect(await anomalies()).toHaveLength(0);
    await A.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await A.sync();
    expect(A.moteur.etat.horsTournee).toBe(0);
    expect(tournees(A)).toEqual([T1, T2].sort());
    expect(A.depot.destinataire(D4)?.nom).toBe('IMPORT ADMIN');
    expect(await serveurCompte('tri.destinataires where id = $1', [D4])).toBe(1);
  });

  it('tournée supprimée définitivement : effacée du téléphone, même sans nouvelle affectation', async () => {
    F.depot.modifier(D1, { remarque: 'Jamais conservée' });
    await A.reseau.supprimerTourneeDefinitivement(T1);
    await F.sync();
    expect(F.moteur.etat.statut).toBe('tournee-requise');
    expect(F.depot.donnees.destinataires).toEqual([]);
    expect(JSON.stringify(F.meta.lireDirect())).not.toContain('Jamais conservée');
    await F.reseau.choisirTournee(T2);
    await F.sync();
    expect(F.depot.donnees.destinataires.map((p) => p.id)).toEqual([D2]);
  });

  it('tournée locale jamais envoyée : jamais retirée du téléphone', async () => {
    const G = new Telephone(s, uuid('a'));
    const locale = uuid('b');
    G.depot.ajouterTournee(locale, 'Perso');
    G.depot.ajouter(uuid('d'), locale, { nom: 'LOCAL' });
    const { jeton } = await A.reseau.creerInvitation('G');
    await G.reseau.inscrireAppareil(jeton, T1);
    await G.sync();
    await A.reseau.affecterTournee(G.session, T2);
    await G.sync();
    expect(tournees(G)).toEqual([locale, T2].sort());
    expect(G.depot.donnees.destinataires.map((p) => p.nom).sort()).toEqual(['DE T2', 'LOCAL']);
  });
});

describe('Contrôle d’adresse : fusion de boîtes', () => {
  const X = uuid('e');
  const Y = uuid('e');
  const D2 = uuid('d');
  const D3 = uuid('d');
  let F: Telephone;
  const boite = (id: string, colonne: number) => ({
    id, tourneeId: T1, adresse: '3 Rue des Essais', numeroRue: 3, rueId: R1, panneau: 1, colonne, logement: null,
    etat: 'a-verifier' as const, verifieLe: null, signature: null, controleCompletLe: null, nbAjoutes: 0, nbModifies: 0, nbRetires: 0,
  });
  /** Écriture locale d'une fusion, comme l'application. */
  const fusionner = (t: Telephone, de: string, vers: string, colonne: number) =>
    t.moteur.executerFusion({ [de]: vers }, async () => {
      for (const p of t.depot.donnees.destinataires) {
        if (p.boiteId === de || p.boiteId === vers) Object.assign(p, { boiteId: vers, panneau: 1, colonne });
      }
      t.depot.donnees.boites = t.depot.donnees.boites!.filter((b) => b.id !== de);
    });
  const boites = (t: Telephone) => t.depot.donnees.boites?.map((b) => b.id);
  const rattachements = (t: Telephone) => t.depot.donnees.destinataires.map((p) => p.boiteId);

  beforeEach(async () => {
    F = new Telephone(s, uuid('a'));
    const { jeton } = await A.reseau.creerInvitation('Facteur fictif');
    await F.reseau.inscrireAppareil(jeton, T1);
    await F.sync();
    F.depot.donnees.boites = [boite(X, 1), boite(Y, 2)];
    F.depot.modifier(D1, { boiteId: X });
    F.depot.ajouter(D2, T1, { nom: 'SECOND', boiteId: Y });
    await F.sync();
    await B.sync();
  });

  it('facteur hors connexion ; occupant ajouté ailleurs à la boîte retirée : tout converge, personne de perdu', async () => {
    F.reseau.horsLigne = true;
    await fusionner(F, X, Y, 2);
    await F.sync();
    B.depot.ajouter(D3, T1, { nom: 'TARDIF', boiteId: X });
    B.depot.donnees.boites![0].etat = 'confirme';
    await B.sync();
    F.reseau.horsLigne = false;
    await F.sync();
    for (const t of [B, F, A]) {
      await t.sync();
      await t.sync();
      expect(boites(t)).toEqual([Y]);
      expect(rattachements(t)).toEqual([Y, Y, Y]);
      expect(t.depot.donnees.destinataires.every((p) => p.colonne === 2)).toBe(true);
    }
    expect(F.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0 });
    expect(F.meta.lireDirect().fusions).toEqual({});
  });

  it('fusions inverses simultanées : une seule boîte subsiste partout, avec tous les occupants', async () => {
    await fusionner(F, X, Y, 2);
    await fusionner(B, Y, X, 1);
    await F.sync();
    for (const t of [B, F, B, F]) await t.sync();
    for (const t of [B, F]) {
      expect(boites(t)).toEqual([Y]);
      expect(rattachements(t)).toEqual([Y, Y]);
      expect(t.moteur.etat.enAttente).toBe(0);
    }
    expect(B.depot.donnees.destinataires).toEqual(F.depot.donnees.destinataires);
  });

  it('fusions en chaîne hors connexion, via une boîte jamais envoyée', async () => {
    const N = uuid('e');
    const N2 = uuid('e');
    F.depot.donnees.boites!.push(boite(N, 5), boite(N2, 6));
    await fusionner(F, X, N, 5);
    await fusionner(F, N, N2, 6);
    await F.sync();
    await B.sync();
    expect(F.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0, conflitsNonLus: 0 });
    expect(boites(B)!.sort()).toEqual([Y, N2].sort());
    expect(B.depot.destinataire(D1)).toMatchObject({ boiteId: N2, colonne: 6 });
  });
});

describe('Emplacements : panneau facultatif, numérique ou alphabétique', () => {
  it('saisis hors connexion, reçus à l’identique ailleurs ; aucun renvoi ni conflit', async () => {
    const [E1, E2, E3, E4] = [uuid('d'), uuid('d'), uuid('d'), uuid('d')];
    A.depot.ajouter(E4, T1, { colonne: null, panneau: null, logement: null });
    A.reseau.horsLigne = true;
    A.depot.ajouter(E1, T1, { colonne: 5, panneau: null, logement: '314' });
    A.depot.ajouter(E2, T1, { colonne: 6, panneau: 'G', logement: 'A12' });
    A.depot.ajouter(E3, T1, { colonne: null, panneau: 2, logement: '9' });
    await A.sync();
    A.reseau.horsLigne = false;
    await A.sync();
    await B.sync();
    for (const t of [A, B]) {
      expect(t.depot.destinataire(E1)).toMatchObject({ colonne: 5, panneau: null, logement: '314' });
      expect(t.depot.destinataire(E2)).toMatchObject({ colonne: 6, panneau: 'G', logement: 'A12' });
      expect(t.depot.destinataire(E3)).toMatchObject({ colonne: null, panneau: 2, logement: '9' });
      expect(t.depot.destinataire(E4)).toMatchObject({ colonne: null, panneau: null, logement: null });
      expect(t.moteur.etat).toMatchObject({ statut: 'synchronise', enAttente: 0, conflitsNonLus: 0 });
    }
    B.depot.modifier(E3, { panneau: 'D' });
    await B.sync();
    await A.sync();
    expect(A.depot.destinataire(E3)).toMatchObject({ panneau: 'D', logement: '9' });
    expect(A.moteur.etat.conflitsNonLus).toBe(0);
  });
});

describe('Anomalies en masse et opérations définitivement invalides', () => {
  const id = (n: number) => `d1000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

  it('plus de 500 anomalies : toutes reçues, classées, puis supprimées partout sans toucher aux données', async () => {
    await s.admin(
      `insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, valeur_ecartee, message, op_id)
       select 'destinataires', gen_random_uuid(), '04000000-0000-4000-8000-000000000001', 'refus',
         jsonb_build_object('op_id', gen_random_uuid(), 'type', 'creer', 'valeurs', jsonb_build_object(
           'tournee_id', '04000000-0000-4000-8000-000000000001', 'adresse', '3 rue des ESSAIS', 'colonne', 3, 'remarque', 'Origine',
           'nom', case when g = 1 then 'ABSENT' else 'Dupont' end)),
         'tournee-introuvable-ou-supprimee', gen_random_uuid()
       from generate_series(1, 620) g`,
    );
    await A.sync();
    await B.sync();
    const a = await A.moteur.anomalies();
    expect(a).toHaveLength(620);
    expect(a.filter((c) => c.situation === 'non-synchronisee').map((c) => (c.valeurEcartee as { valeurs: { nom: string } }).valeurs.nom)).toEqual(['ABSENT']);
    const resolues = a.filter((c) => c.situation === 'resolue').map((c) => c.id);
    const avant = structuredClone(B.depot.donnees);
    expect(await A.moteur.supprimerAnomalies(resolues)).toBe(619);
    expect(A.moteur.etat.conflitsNonLus).toBe(1);
    await B.sync();
    expect(B.moteur.etat.conflitsNonLus).toBe(1);
    expect(B.depot.donnees).toEqual(avant);
    expect(await serveurCompte('tri.destinataires where supprime_le is null')).toBe(1);
  });

  it('anomalies lues par une version antérieure (sans identifiant) : rattachées, ou retirées si le serveur ne les a plus', async () => {
    await s.admin(`insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, message) values ('destinataires', '${id(1)}', '${T1}', 'refus', 'x'), ('destinataires', '${id(2)}', '${T1}', 'refus', 'x')`);
    await A.sync();
    const e = await A.meta.charger();
    for (const c of e.conflits) delete c.serveurId;
    e.conflits[1].traite = true;
    await A.meta.enregistrer(e);
    await s.admin(`delete from tri.conflits where enregistrement_id = '${id(1)}'`);
    await A.sync();
    expect((await A.moteur.historiqueConflits()).map((c) => [c.enregistrementId, c.traite, typeof c.serveurId])).toEqual([[id(2), true, 'number']]);
    expect(A.moteur.etat.conflitsNonLus).toBe(0);
  });

  it('téléphone sans session ADMIN : suppression refusée, rien ne change', async () => {
    await s.admin(`insert into tri.conflits (table_nom, enregistrement_id, tournee_id, type, message) values ('destinataires', '${id(1)}', '${T1}', 'refus', 'x')`);
    await A.sync();
    await A.reseau.fermerSessionAdmin();
    const ids = (await A.moteur.historiqueConflits()).map((c) => c.id);
    await expect(A.moteur.supprimerAnomalies(ids)).rejects.toThrow();
    expect(await A.moteur.historiqueConflits()).toHaveLength(1);
    expect(await serveurCompte('tri.conflits')).toBe(1);
  });

  it('donnée illisible pour la base : isolée et refusée seule, le reste du lot passe, jamais renvoyée en boucle', async () => {
    for (let i = 1; i <= 9; i++) A.depot.ajouter(id(i), T1, { nom: i === 4 ? 'MAL\u0000FORME' : `FICTIF ${i}` });
    await A.sync();
    expect(await serveurCompte("tri.destinataires where nom like 'FICTIF %'")).toBe(8);
    expect(A.depot.destinataire(id(4))).toBeDefined();
    expect(await A.moteur.anomalies()).toEqual([expect.objectContaining({ enregistrementId: id(4), situation: 'non-synchronisee' })]);
    const appels = A.reseau.appelsEnvoi;
    await A.sync();
    expect(A.reseau.appelsEnvoi).toBe(appels);
    A.depot.modifier(id(4), { nom: 'CORRIGE' });
    await A.sync();
    expect(await serveurCompte("tri.destinataires where nom = 'CORRIGE'")).toBe(1);
  });

  it('tournée refusée : ses fiches attendent (une seule anomalie), puis partent une fois la tournée acceptée', async () => {
    const T2 = uuid('b');
    A.depot.ajouterTournee(T2, 'TOURNÉE 21'); // nom déjà pris
    for (let i = 1; i <= 5; i++) A.depot.ajouter(id(i), T2);
    (A.moteur as unknown as { o: { tailleLot: number } }).o.tailleLot = 1; // les fiches partiraient dans les lots suivants
    await A.sync();
    expect(await serveurCompte('tri.conflits')).toBe(1);
    expect(A.moteur.etat.enAttente).toBe(5);
    A.depot.donnees.tournees.find((t) => t.id === T2)!.nom = 'Tournée 99';
    await A.sync();
    expect(await serveurCompte(`tri.destinataires where tournee_id = '${T2}'`)).toBe(5);
    expect(A.moteur.etat.enAttente).toBe(0);
  });
});
