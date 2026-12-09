// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  lireBrut,
  personneBrute,
  reinitialiserIndexedDB,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from '../db/testSupport';
import { addPerson, createTournee, listTournees, lireToutesLesDonnees, setTourneeActiveId } from '../db/database';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import {
  __resetTourneeStoreForTests,
  changerTournee,
  chargerTournees,
  getEtatTournees,
  supprimerTournee,
} from '../db/tourneeStore';
import {
  __resetSauvegardeSessionForTests,
  creerCopieAvantSuppression,
  empreintesAttendues,
} from '../services/sauvegardeSession';
import { exporterTourneeJSON } from '../services/exports';
import { listerCopiesSecurite } from '../db/backupStore';
import { __resetControleurForTests, initialiserMotDePasseLocal } from '../sync/controleur';
import DatabasePage from './DatabasePage';

/**
 * Import avec destination, exports, sauvegarde/restauration complètes et
 * suppression de tournée, sur les VRAIS écrans + fake-indexeddb.
 * Données FICTIVES : A « Tournée principale » (DUPONT), B « Tournée 22 » (DURAND).
 */

let A = '';
let B = '';
/** Fichiers « téléchargés » pendant le test : nom -> contenu. */
let telecharges: { nom: string; blob: Blob }[] = [];

async function preparer() {
  A = await tourneePrincipale();
  B = (await createTournee('Tournée 22')).id;
  await setTourneeActiveId(A);
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedRueV3(B, 'rb', 'Rue Bravo');
  await seedPersonV3(A, personneBrute('a1', 'DUPONT', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3 }));
  await seedPersonV3(B, personneBrute('b1', 'DURAND', { adresse: '8 Rue Bravo', rueId: 'rb', numeroRue: 8 }));
  reinitStores();
}

function reinitStores() {
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  __resetSauvegardeSessionForTests();
  localStorage.clear();
  __resetControleurForTests();
  initialiserMotDePasseLocal('mot-de-passe-local-fictif', 'mot-de-passe-local-fictif');
  telecharges = [];
  let blobCourant: Blob | null = null;
  URL.createObjectURL = vi.fn((b: Blob) => {
    blobCourant = b;
    return 'blob:test';
  });
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    telecharges.push({ nom: this.download, blob: blobCourant! });
  });
  window.location.hash = '';
  await preparer();
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function ouvrirBase() {
  render(<DatabasePage />);
  await screen.findByText('DUPONT');
  // Import et exports : page PARAMÈTRES (roue dentée).
  fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
}

function choisirFichiers(...fichiers: [contenu: string, nom: string][]) {
  const input = document.querySelector('input[type=file]') as HTMLInputElement;
  expect(input.multiple).toBe(true);
  fireEvent.change(input, { target: { files: fichiers.map(([contenu, nom]) => new File([contenu], nom)) } });
}

const choisirFichier = (contenu: string, nom: string) => choisirFichiers([contenu, nom]);
const boutonImport = (n: number) => screen.findByRole('button', { name: `IMPORTER LES DESTINATAIRES (${n})` });
const json = (...d: object[]) => JSON.stringify(d);

const CSV = 'nom,prenom,adresse,colonne\nDURAND,,8 Rue Bravo,2\nNOUVEAU,,5 Rue Bravo,4\n';
const destination = () => screen.getByLabelText(/Tournée de destination/) as HTMLSelectElement;

describe('Import : tournée de destination obligatoire', () => {
  it('présélection de la tournée active, doublons recalculés au changement de destination', async () => {
    await ouvrirBase();
    choisirFichier(CSV, 'import.csv');

    expect(await screen.findByText('Aperçu de l\'import')).not.toBeNull();
    expect(destination().value).toBe(A);
    expect(await screen.findByText('Doublons fusionnés dans « Tournée principale » : 0')).not.toBeNull();
    expect(await boutonImport(2)).not.toBeNull();

    fireEvent.change(destination(), { target: { value: B } });
    expect(await screen.findByText('Doublons fusionnés dans « Tournée 22 » : 1')).not.toBeNull();
    fireEvent.click(await boutonImport(1));
    expect(await screen.findByText('Import terminé')).not.toBeNull();
    expect(screen.getByText('Nouveaux destinataires : 1')).not.toBeNull();
    expect(screen.getByText('Doublons fusionnés : 1')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'TERMINER' }));
    await screen.findByText('DUPONT');
    // Tournée active inchangée (A) et jamais modifiée.
    expect(screen.queryByText('NOUVEAU')).toBeNull();
    const brut = await lireBrut('persons');
    expect(brut.filter((p) => p.tourneeId === A).map((p) => p.nom)).toEqual(['DUPONT']);
    expect(brut.filter((p) => p.tourneeId === B).map((p) => p.nom).sort()).toEqual(['DURAND', 'NOUVEAU']);
  });

  it('nouvelle tournée : nom vérifié, créée seulement à la confirmation (annuler ne crée rien)', async () => {
    await ouvrirBase();
    choisirFichier(CSV, 'import.csv');
    await screen.findByText('Doublons fusionnés dans « Tournée principale » : 0');

    fireEvent.change(destination(), { target: { value: '__nouvelle__' } });
    const nom = screen.getByLabelText(/Nom de la nouvelle tournée/);
    expect(screen.getByText('Elle sera créée uniquement à la confirmation de l’import.')).not.toBeNull();
    fireEvent.change(nom, { target: { value: 'tournee 22' } });
    expect(screen.getByText(/Une tournée porte déjà ce nom/)).not.toBeNull();
    fireEvent.change(nom, { target: { value: 'Tournée 23' } });
    const bouton = (await boutonImport(2)) as HTMLButtonElement;
    expect(bouton.disabled).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'ANNULER' }));
    expect(await listTournees()).toHaveLength(2);

    choisirFichier(CSV, 'import.csv');
    await screen.findByText('Doublons fusionnés dans « Tournée principale » : 0');
    fireEvent.change(destination(), { target: { value: '__nouvelle__' } });
    fireEvent.change(screen.getByLabelText(/Nom de la nouvelle tournée/), { target: { value: 'Tournée 23' } });
    fireEvent.click(await boutonImport(2));
    expect(await screen.findByText(/« Tournée 23 » \(nouvelle tournée\)/)).not.toBeNull();
    const t23 = (await listTournees()).find((t) => t.nom === 'Tournée 23')!;
    expect((await lireBrut('persons')).filter((p) => p.tourneeId === t23.id)).toHaveLength(2);
  });

  it('un fichier de sauvegarde complète est refusé à l’import, avec un message clair', async () => {
    await ouvrirBase();
    choisirFichier('{"format":"tri-courrier-sauvegarde-complete"}', 'sauvegarde.json');
    expect(await screen.findByText(/utilisez « Restaurer une sauvegarde »/)).not.toBeNull();
  });
});

describe('Import de plusieurs fichiers', () => {
  const F1 = json(
    { nom: 'UN', adresse: '1 Rue Neuve', colonne: 3 },
    { nom: 'VOISIN', adresse: '1 Rue Neuve', colonne: 3 }, // même boîte : pas un doublon
    { nom: 'SANS', adresse: '2 Rue Neuve' },
    { nom: 'DUPONT', adresse: '3 rue alpha' }, // déjà dans la destination
  );
  const F2 = json({ nom: 'un', adresse: '1 RUE NEUVE', colonne: 9 }, { nom: 'DURAND', adresse: '8 Rue Bravo' }, { nom: '', adresse: 'X' });

  it('aperçu global, fichiers invalides isolés, ajout et retrait, import unique malgré des appuis répétés, cloisonnement', async () => {
    await ouvrirBase();
    const avantB = (await lireBrut('persons')).filter((p) => p.tourneeId === B);
    choisirFichiers([F1, 'f1.json'], ['{oups', 'casse.json'], ['{"format":"tri-courrier-sauvegarde-complete"}', 'sauvegarde.json']);
    await boutonImport(3);
    expect(within(screen.getByRole('group', { name: 'casse.json' })).getByText(/illisible/)).not.toBeNull();
    expect(within(screen.getByRole('group', { name: 'sauvegarde.json' })).getByText(/Restaurer une sauvegarde/)).not.toBeNull();

    choisirFichiers([F2, 'f2.json'], [json({ nom: 'RETIRE', adresse: '7 Rue Neuve' }), 'f3.json']);
    await boutonImport(5);
    fireEvent.click(screen.getByRole('button', { name: 'Retirer f3.json' }));
    fireEvent.click(screen.getByRole('button', { name: 'Retirer sauvegarde.json' }));
    await boutonImport(4);
    for (const t of [
      'Tournée de destination : Tournée principale',
      'Fichiers sélectionnés : 3',
      'Adresses différentes : 5',
      'Destinataires détectés : 7',
      'Nouveaux destinataires : 4',
      'Doublons fusionnés dans « Tournée principale » ou entre fichiers : 2',
      'Destinataires invalides : 1',
    ]) expect(screen.getByText(t)).not.toBeNull();

    fireEvent.click(await boutonImport(4));
    const confirmer = screen.getByRole('button', { name: 'IMPORTER' });
    act(() => {
      confirmer.click();
      confirmer.click();
    });
    expect(await screen.findByText('Import terminé')).not.toBeNull();
    for (const t of ['Fichiers traités : 2', 'Fichiers non importés (illisibles) : 1', 'Nouveaux destinataires : 4', 'Doublons fusionnés : 2', 'Destinataires non importés (invalides) : 1', 'Nouvelles rues créées : 2'])
      expect(await screen.findByText(t)).not.toBeNull();
    const brut = await lireBrut('persons');
    expect(brut.filter((p) => p.tourneeId === A).map((p) => p.nom).sort()).toEqual(['DUPONT', 'DURAND', 'SANS', 'UN', 'VOISIN']);
    expect(brut.find((p) => p.nom === 'SANS')).toMatchObject({ colonne: null, panneau: null, logement: null });
    expect(brut.filter((p) => p.tourneeId === B)).toEqual(avantB);
    fireEvent.click(screen.getByRole('button', { name: 'TERMINER' }));
    expect(await screen.findByText('VOISIN')).not.toBeNull(); // base locale à jour
  });

  it('tout retirer : plus rien à importer, une nouvelle sélection reste possible', async () => {
    await ouvrirBase();
    choisirFichiers([F1, 'f1.json'], [F2, 'f2.json']);
    await boutonImport(4);
    fireEvent.click(screen.getByRole('button', { name: 'Tout retirer' }));
    expect(((await boutonImport(0)) as HTMLButtonElement).disabled).toBe(true);
    choisirFichier(F1, 'f1.json');
    await boutonImport(3);
  });

  it('volumineux : 30 fichiers, 3 000 destinataires en une opération', async () => {
    await ouvrirBase();
    choisirFichiers(
      ...Array.from({ length: 30 }, (_, f): [string, string] => [
        json(...Array.from({ length: 100 }, (_, i) => ({ nom: `N${f}X${i}`, adresse: `${i + 1} Rue Volume ${f}` }))),
        `v${f}.json`,
      ]),
    );
    fireEvent.click(await screen.findByRole('button', { name: 'IMPORTER LES DESTINATAIRES (3000)' }, { timeout: 15000 }));
    fireEvent.click(screen.getByRole('button', { name: 'IMPORTER' }));
    expect(await screen.findByRole('progressbar', { name: 'Import en cours :' })).not.toBeNull();
    expect(await screen.findByText('Import terminé', {}, { timeout: 40000 })).not.toBeNull();
    expect(screen.getByText('Nouveaux destinataires : 3000')).not.toBeNull();
    expect(await lireBrut('persons')).toHaveLength(3002);
  }, 70000);
});

describe('Exports de la tournée active', () => {
  it('CSV et JSON nommés avec la tournée et la date ; le JSON contient les rues sans destinataire', async () => {
    await seedRueV3(A, 'rue-vide', 'Impasse Vide');
    await ouvrirBase();
    fireEvent.click(screen.getByRole('button', { name: /Exporter en CSV/ }));
    fireEvent.click(screen.getByRole('button', { name: /Exporter en JSON/ }));
    await waitFor(() => expect(telecharges).toHaveLength(2));
    expect(telecharges[0].nom).toMatch(/^tri-courrier_tournee-principale_\d{4}-\d{2}-\d{2}_\d{4}\.csv$/);
    expect(telecharges[1].nom).toMatch(/^tri-courrier_tournee-principale_\d{4}-\d{2}-\d{2}_\d{4}\.json$/);
    const json = JSON.parse(await telecharges[1].blob.text());
    expect(json).toMatchObject({ format: 'tri-courrier-tournee', version: 2, tournee: { id: A } });
    expect(json.rues.map((r: { nom: string }) => r.nom).sort()).toEqual(['Impasse Vide', 'Rue Alpha']);
    expect(json.destinataires.map((p: { nom: string }) => p.nom)).toEqual(['DUPONT']);
  });
});

describe('Suppression d’une tournée', () => {
  async function ouvrirSuppression(nomTournee: string) {
    render(<DatabasePage openTournees />);
    await screen.findByText(nomTournee);
    const ligne = screen.getAllByRole('listitem').find((l) => l.textContent?.includes(nomTournee))!;
    fireEvent.click(within(ligne).getByRole('button', { name: 'Supprimer' }));
    fireEvent.click(screen.getByRole('button', { name: 'SAUVEGARDER ET SUPPRIMER' }));
    return screen.getByRole('dialog', { name: 'Supprimer une tournée' });
  }

  it('copie locale vérifiée + export confirmé exigés, puis deux confirmations ; seule cette tournée est supprimée', async () => {
    const dialogue = await ouvrirSuppression('Tournée 22');
    expect(await within(dialogue).findByText(/1 destinataire et 1 rue seront supprimés définitivement/)).not.toBeNull();
    const continuer = within(dialogue).getByRole('button', { name: 'CONTINUER' }) as HTMLButtonElement;
    expect(continuer.disabled).toBe(true);

    fireEvent.click(within(dialogue).getByRole('button', { name: 'CRÉER LA COPIE DE SÉCURITÉ' }));
    await within(dialogue).findByText(/✓ Copie de sécurité complète conservée sur/);
    // La copie est réellement dans le stockage séparé, complète et exploitable.
    const [copie] = await listerCopiesSecurite();
    expect(copie).toMatchObject({ type: 'avant-suppression', contexte: { tourneeId: B, nomTournee: 'Tournée 22' } });
    expect(JSON.parse(copie.json).destinataires.map((p: { id: string }) => p.id).sort()).toEqual(['a1', 'b1']);
    expect(continuer.disabled).toBe(true);

    fireEvent.click(within(dialogue).getByRole('button', { name: 'EXPORTER CETTE TOURNÉE' }));
    await within(dialogue).findByText(/✓ Export de « Tournée 22 »/);
    // Le téléchargement seul ne suffit pas : confirmation explicite exigée.
    expect(continuer.disabled).toBe(true);
    fireEvent.click(within(dialogue).getByLabelText(/J’ai vérifié que le fichier exporté est bien enregistré/));
    await waitFor(() => expect(continuer.disabled).toBe(false));
    expect(telecharges.map((t) => t.nom)).toEqual([expect.stringMatching(/^tri-courrier_tournee-22_/)]);

    fireEvent.click(continuer);
    const saisie = within(dialogue).getByLabelText('Nom exact de la tournée à supprimer');
    const supprimer = within(dialogue).getByRole('button', { name: 'SUPPRIMER DÉFINITIVEMENT' }) as HTMLButtonElement;
    fireEvent.change(saisie, { target: { value: 'tournée 22' } });
    expect(supprimer.disabled).toBe(true);
    fireEvent.change(saisie, { target: { value: 'Tournée 22' } });
    expect(supprimer.disabled).toBe(false);
    fireEvent.click(supprimer);

    expect(await screen.findByText('Tournée « Tournée 22 » supprimée (1 destinataire, 1 rue).')).not.toBeNull();
    expect((await listTournees()).map((t) => t.nom)).toEqual(['Tournée principale']);
    expect((await lireBrut('persons')).map((p) => p.id)).toEqual(['a1']);
    expect((await lireBrut('rues')).map((r) => r.id)).toEqual(['ra']);
  });

  it('données modifiées après la copie : la copie n’est plus considérée à jour', async () => {
    const dialogue = await ouvrirSuppression('Tournée 22');
    fireEvent.click(await within(dialogue).findByRole('button', { name: 'CRÉER LA COPIE DE SÉCURITÉ' }));
    await within(dialogue).findByText(/✓ Copie de sécurité complète conservée sur/);
    fireEvent.click(within(dialogue).getByRole('button', { name: 'ANNULER' }));

    await act(async () => {
      await addPerson(A, {
        nom: 'TARDIF',
        prenom: null,
        adresse: '9 Rue Alpha',
        numeroRue: null,
        rueId: null,
        colonne: 1,
        panneau: null,
        logement: null,
        reexpedition: false,
        remarque: null,
      });
    });

    const ligne = screen.getAllByRole('listitem').find((l) => l.textContent?.includes('Tournée 22'))!;
    fireEvent.click(within(ligne).getByRole('button', { name: 'Supprimer' }));
    fireEvent.click(screen.getByRole('button', { name: 'SAUVEGARDER ET SUPPRIMER' }));
    const nouveau = screen.getByRole('dialog', { name: 'Supprimer une tournée' });
    expect(await within(nouveau).findByRole('button', { name: 'CRÉER LA COPIE DE SÉCURITÉ' })).not.toBeNull();
    expect(within(nouveau).getByText(/○ Copie de sécurité complète conservée sur/)).not.toBeNull();
  });

  it('suppression de la tournée active : bascule d’abord sur une autre tournée', async () => {
    await chargerTournees();
    await changerTournee(B);
    const tB = getEtatTournees().tournees.find((t) => t.id === B)!;
    await creerCopieAvantSuppression(tB);
    await exporterTourneeJSON(tB);
    await supprimerTournee(B, 'Tournée 22', empreintesAttendues(B)!);
    expect(getEtatTournees().activeId).toBe(A);
    const tA = getEtatTournees().tournees[0];
    await creerCopieAvantSuppression(tA);
    await exporterTourneeJSON(tA);
    await expect(supprimerTournee(A, 'Tournée principale', empreintesAttendues(A)!)).rejects.toMatchObject({
      code: 'derniere-tournee',
    });
  });
});

describe('Sauvegarde et restauration complètes (écran)', () => {
  async function ouvrirSauvegarde() {
    render(<DatabasePage />);
    await screen.findByText('DUPONT');
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Sauvegardes et restaurations/ }));
    await screen.findByText('Sauvegarde et restauration');
  }

  async function telechargerSauvegarde(): Promise<string> {
    fireEvent.click(screen.getByRole('button', { name: 'TÉLÉCHARGER LA SAUVEGARDE COMPLÈTE' }));
    expect(await screen.findByText(/Sauvegarde vérifiée et téléchargée : 2 tournées, 2 destinataires, 2 rues/)).not.toBeNull();
    return telecharges[0].blob.text();
  }

  function choisirSauvegarde(contenu: string) {
    fireEvent.change(screen.getByLabelText('Fichier de sauvegarde complète'), {
      target: { files: [new File([contenu], 'sauvegarde.json')] },
    });
  }

  it('base contenant des données : aperçu complet, restauration À CÔTÉ uniquement, existant intact', async () => {
    const avant = await lireToutesLesDonnees();
    await ouvrirSauvegarde();
    const json = await telechargerSauvegarde();
    choisirSauvegarde(json);
    expect(await screen.findByText(/2 tournées, 2 destinataires, 2 rues\./)).not.toBeNull();
    expect(screen.getByText('Tournée 22 : 1 destinataire, 1 rue')).not.toBeNull();
    expect(screen.getByText(/elles ne seront ni remplacées ni modifiées/)).not.toBeNull();
    expect(screen.getByText(/« Tournée 22 » → « Tournée 22 \(Restaurée le \d{2}\/\d{2}\/\d{4}\) »/)).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'RESTAURER CETTE SAUVEGARDE' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'RESTAURER À CÔTÉ' }));
    fireEvent.click(screen.getByRole('button', { name: 'RESTAURER' }));
    expect(await screen.findByText(/Restauration à côté : .*Vos tournées existantes n’ont pas été modifiées/)).not.toBeNull();

    const apres = await lireToutesLesDonnees();
    expect(apres.tournees).toHaveLength(4);
    // L'existant est strictement identique.
    const idsAvant = new Set([...avant.tournees, ...avant.rues, ...avant.destinataires].map((x) => x.id));
    expect(apres.tournees.filter((t) => idsAvant.has(t.id))).toEqual(avant.tournees);
    expect(apres.destinataires.filter((p) => idsAvant.has(p.id))).toEqual(avant.destinataires);
    expect(apres.rues.filter((r) => idsAvant.has(r.id))).toEqual(avant.rues);
  });

  it('nouvel appareil vierge : conséquences affichées, restauration identique à l’original', async () => {
    const origine = await lireToutesLesDonnees();
    await ouvrirSauvegarde();
    const json = await telechargerSauvegarde();
    cleanup();

    reinitialiserIndexedDB();
    await tourneePrincipale();
    reinitStores();
    render(<DatabasePage />);
    await screen.findByText(/Aucun destinataire dans la tournée/);
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Sauvegardes et restaurations/ }));
    choisirSauvegarde(json);

    expect(await screen.findByText(/La base de cet appareil est vierge : aucune donnée ne sera perdue/)).not.toBeNull();
    expect(screen.getByText(/« Tournée principale »\) seront remplacées/)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'RESTAURER CETTE SAUVEGARDE' }));
    fireEvent.click(screen.getByRole('button', { name: 'RESTAURER' }));

    expect(await screen.findByText('Sauvegarde restaurée : 2 tournées, 2 destinataires, 2 rues.')).not.toBeNull();
    expect(await lireToutesLesDonnees()).toEqual(origine);
  });

  it('fichier modifié : refusé avec la liste des problèmes, aucune restauration possible', async () => {
    await ouvrirSauvegarde();
    const f = JSON.parse(await telechargerSauvegarde());
    f.destinataires[0].nom = 'FALSIFIE';
    choisirSauvegarde(JSON.stringify(f));
    expect(await screen.findByText(/Fichier refusé/)).not.toBeNull();
    expect(screen.getByText(/Empreinte de contrôle incorrecte/)).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'RESTAURER CETTE SAUVEGARDE' })).toBeNull();
  });
});
