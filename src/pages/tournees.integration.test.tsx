// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import {
  creerBaseHeritee,
  lireBrut,
  personneBrute,
  redemarrerApplication,
  reinitialiserIndexedDB,
  rueBrute,
  seedPersonV3,
  seedRueV3,
  tourneePrincipale,
} from '../db/testSupport';
import { createTournee, setTourneeActiveId } from '../db/database';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests, getRuesSnapshot } from '../db/rueStore';
import { __resetTourneeStoreForTests, changerTournee, getEtatTournees } from '../db/tourneeStore';
import SearchPage from './SearchPage';
import { __resetControleurForTests, initialiserMotDePasseLocal } from '../sync/controleur';
import DatabasePage from './DatabasePage';

/**
 * Intégration écrans + stores + couche de données (fake-indexeddb), avec
 * deux tournées FICTIVES :
 *  - A « Tournée principale » : DUPONT (3 Rue Alpha), DUBOIS (5 Rue Alpha)
 *  - B « Tournée 22 »         : DURAND (8 Rue Bravo), MARTIN (9 Rue Bravo)
 */

let A = '';
let B = '';

function fiche(id: string, nom: string, adresse: string, rueId: string, numeroRue: number) {
  return personneBrute(id, nom, { adresse, rueId, numeroRue, colonne: 3 });
}

async function preparer() {
  A = await tourneePrincipale();
  B = (await createTournee('Tournée 22')).id;
  await setTourneeActiveId(A);
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedRueV3(B, 'rb', 'Rue Bravo');
  await seedPersonV3(A, fiche('a1', 'DUPONT', '3 Rue Alpha', 'ra', 3));
  await seedPersonV3(A, fiche('a2', 'DUBOIS', '5 Rue Alpha', 'ra', 5));
  await seedPersonV3(B, fiche('b1', 'DURAND', '8 Rue Bravo', 'rb', 8));
  await seedPersonV3(B, fiche('b2', 'MARTIN', '9 Rue Bravo', 'rb', 9));
  // Les stores repartent de zéro une fois les données fictives en place (un
  // chargement résiduel du test précédent ne doit pas figer une liste partielle).
  __resetTourneeStoreForTests();
  reinitStores();
}

function reinitStores() {
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
}

beforeEach(() => {
  reinitialiserIndexedDB();
  localStorage.clear();
  __resetControleurForTests();
  initialiserMotDePasseLocal('mot-de-passe-local-fictif', 'mot-de-passe-local-fictif');
  reinitStores();
  window.location.hash = '';
});

afterEach(() => {
  cleanup();
});

const selecteur = () => screen.getByLabelText(/^Tournée active/) as HTMLSelectElement;
/** Nom affiché dans la pastille du sélecteur. */
const nomAffiche = () => document.querySelector('.tournee-selector-name')?.textContent;
const champRecherche = () => screen.getByPlaceholderText('Nom ou prénom') as HTMLInputElement;

describe('Accueil — sélecteur de tournée', () => {
  beforeEach(preparer);

  it('affiche la tournée active et propose toutes les tournées', async () => {
    render(<SearchPage />);
    await waitFor(() => expect(nomAffiche()).toBe('Tournée principale'));
    expect(selecteur().getAttribute('aria-label')).toMatch('Tournée principale');
    const options = within(selecteur()).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Tournée 22', 'Tournée principale']);
  });

  it('changer de tournée vide la recherche et n’affiche que les destinataires de la nouvelle tournée', async () => {
    render(<SearchPage />);
    await waitFor(() => expect(nomAffiche()).toBe('Tournée principale'));

    fireEvent.change(champRecherche(), { target: { value: 'DU' } });
    expect(await screen.findByText('DUPONT')).not.toBeNull();
    expect(screen.queryByText('DURAND')).toBeNull();

    fireEvent.change(selecteur(), { target: { value: B } });
    // Immédiatement : recherche vidée, plus aucun destinataire de A affiché.
    expect(champRecherche().value).toBe('');
    expect(screen.queryByText('DUPONT')).toBeNull();
    await waitFor(() => expect(nomAffiche()).toBe('Tournée 22'));

    fireEvent.change(champRecherche(), { target: { value: 'DU' } });
    expect(await screen.findByText('DURAND')).not.toBeNull();
    expect(screen.queryByText('DUPONT')).toBeNull();
    expect(screen.queryByText('DUBOIS')).toBeNull();
  });

  it('la recherche complète ne porte que sur la tournée active', async () => {
    render(<SearchPage />);
    await waitFor(() => expect(nomAffiche()).toBe('Tournée principale'));
    fireEvent.change(selecteur(), { target: { value: B } });
    await waitFor(() => expect(nomAffiche()).toBe('Tournée 22'));

    fireEvent.change(champRecherche(), { target: { value: 'DUPONT' } });
    fireEvent.click(screen.getByRole('button', { name: 'RECHERCHER' }));
    expect(await screen.findByText('Aucun destinataire trouvé')).not.toBeNull();
  });

  it('la dernière tournée choisie est retrouvée après fermeture de l’application', async () => {
    const { unmount } = render(<SearchPage />);
    await waitFor(() => expect(nomAffiche()).toBe('Tournée principale'));
    fireEvent.change(selecteur(), { target: { value: B } });
    await waitFor(() => expect(nomAffiche()).toBe('Tournée 22'));
    await waitFor(async () => expect(getEtatTournees().activeId).toBe(B));
    unmount();

    redemarrerApplication();
    reinitStores();
    render(<SearchPage />);
    await waitFor(() => expect(nomAffiche()).toBe('Tournée 22'));
  });

  it('tournée réellement vide : message explicite (et non une base cassée)', async () => {
    const vide = await createTournee('Tournée vide');
    render(<SearchPage />);
    await waitFor(() => expect(nomAffiche()).toBe('Tournée principale'));
    fireEvent.change(selecteur(), { target: { value: vide.id } });
    expect(await screen.findByText(/Aucun destinataire dans « Tournée vide » pour le moment/)).not.toBeNull();
  });
});

describe('Base de données — cloisonnement de tous les écrans', () => {
  beforeEach(preparer);

  async function ouvrir() {
    render(<DatabasePage />);
    await screen.findByText('DUPONT');
    // Les rues se chargent indépendamment des destinataires : on attend aussi.
    await waitFor(() => expect(getRuesSnapshot().length).toBeGreaterThan(0));
  }

  it('liste, nom de la tournée et compteur : uniquement la tournée active', async () => {
    await ouvrir();
    expect(screen.getAllByText('Tournée principale').length).toBeGreaterThan(0);
    expect(screen.getByText('DUBOIS')).not.toBeNull();
    expect(screen.queryByText('DURAND')).toBeNull();
    expect(screen.queryByText('MARTIN')).toBeNull();
    expect(screen.getByText(/2 destinataires/)).not.toBeNull();
  });

  it('recherche admin : jamais de résultat d’une autre tournée', async () => {
    await ouvrir();
    fireEvent.change(screen.getByPlaceholderText(/Rechercher nom, prénom, adresse/), {
      target: { value: 'Bravo' },
    });
    expect(screen.queryByText('DURAND')).toBeNull();
    expect(screen.getByText('Aucune entrée.')).not.toBeNull();
  });

  it('gestion des rues : uniquement les rues de la tournée active', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Gérer les rues/ }));
    expect(screen.getByText('Rue Alpha')).not.toBeNull();
    expect(screen.queryByText('Rue Bravo')).toBeNull();
  });

  it('filtre par adresse : uniquement les adresses de la tournée active', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'FILTRER PAR ADRESSE' }));
    expect(screen.getByText('3 Rue Alpha', { selector: '.address-filter-list *' })).not.toBeNull();
    expect(screen.queryByText('8 Rue Bravo')).toBeNull();
  });

  it('formulaire d’ajout : adresses existantes et rues de la tournée active uniquement', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une personne' }));
    const adresses = within(screen.getByLabelText('Choisir une adresse existante')).getAllByRole('option');
    expect(adresses.map((o) => o.textContent)).toEqual([
      '— Nouvelle adresse / saisie manuelle —',
      '3 Rue Alpha',
      '5 Rue Alpha',
    ]);
  });

  it('ajout : enregistré dans la tournée active uniquement', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une personne' }));
    fireEvent.change(screen.getByLabelText(/^nom/i), { target: { value: 'NOUVEAU' } });
    fireEvent.change(screen.getByLabelText(/numéro \*/i), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText(/^rue \*/i), { target: { value: 'ra' } });
    fireEvent.change(screen.getByLabelText(/^colonne/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    expect(await screen.findByText('NOUVEAU')).not.toBeNull();
    const brut = (await lireBrut('persons')).find((p) => p.nom === 'NOUVEAU');
    expect(brut).toMatchObject({ tourneeId: A, rueId: 'ra' });
  });

  it('suppression collective : nom de la tournée dans la confirmation, seule cette tournée vidée', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Supprimer tous les destinataires/ }));
    expect(screen.getByText('Supprimer tous les destinataires de la tournée « Tournée principale » ?')).not.toBeNull();
    expect(screen.getByText(/les 2 destinataires de la tournée « Tournée principale »/)).not.toBeNull();
    fireEvent.click(
      screen.getByLabelText(/Je confirme vouloir supprimer tous les destinataires de la tournée « Tournée principale »/),
    );
    fireEvent.click(screen.getByRole('button', { name: 'SUPPRIMER DÉFINITIVEMENT' }));

    expect(await screen.findByText('Aucun destinataire dans la tournée « Tournée principale ».')).not.toBeNull();
    const restants = await lireBrut('persons');
    expect(restants.map((p) => p.id).sort()).toEqual(['b1', 'b2']);
    expect(await lireBrut('rues')).toHaveLength(2);
  });

  it('formulaire ouvert avant un changement de tournée : enregistrement refusé, saisie conservée, rien écrit', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'Ajouter une personne' }));
    fireEvent.change(screen.getByLabelText(/^nom/i), { target: { value: 'TARDIF' } });

    await act(async () => {
      await changerTournee(B);
    });

    // Le formulaire indique SA tournée et prévient du changement.
    expect(screen.getByText('Tournée principale')).not.toBeNull();
    expect(screen.getByText(/La tournée active a changé depuis l’ouverture de ce formulaire/)).not.toBeNull();

    // Aucune rue ni adresse de la tournée B n'est proposée dans ce formulaire.
    expect(screen.queryByText('Rue Bravo')).toBeNull();
    expect(screen.queryByText('8 Rue Bravo')).toBeNull();

    fireEvent.change(screen.getByLabelText(/numéro \*/i), { target: { value: '7' } });
    fireEvent.change(screen.getByLabelText(/^colonne/i), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));

    expect((screen.getByLabelText(/^nom/i) as HTMLInputElement).value).toBe('TARDIF');
    expect(screen.getByText('Ajouter une personne')).not.toBeNull();
    expect((await lireBrut('persons')).some((p) => p.nom === 'TARDIF')).toBe(false);
  });

  it('accès « Gérer les tournées » depuis la page PARAMÈTRES (roue dentée)', async () => {
    await ouvrir();
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Gérer les tournées\s*2/ }));
    expect(screen.getByText('Gérer les tournées')).not.toBeNull();
  });
});

describe('Gérer les tournées', () => {
  it('liste : nom, destinataires, rues, tournée active ; suppression proposée', async () => {
    await preparer();
    render(<DatabasePage openTournees />);
    expect((await screen.findAllByText('2 destinataires · 1 rue')).length).toBe(2);

    const lignes = screen.getAllByRole('listitem');
    const principale = lignes.find((l) => l.textContent?.includes('Tournée principale'))!;
    const t22 = lignes.find((l) => l.textContent?.includes('Tournée 22'))!;
    expect(within(principale).getByText('TOURNÉE ACTIVE')).not.toBeNull();
    expect(within(t22).queryByText('TOURNÉE ACTIVE')).toBeNull();
    await waitFor(() => expect(within(t22).getByText('2 destinataires · 1 rue')).not.toBeNull());

    // Suppression activée (plusieurs tournées) mais encadrée : voir les tests dédiés.
    for (const bouton of screen.getAllByRole('button', { name: 'Supprimer' })) {
      expect((bouton as HTMLButtonElement).disabled).toBe(false);
    }
    expect(screen.getByText(/exige une sauvegarde complète vérifiée et l’export de la tournée/)).not.toBeNull();
  });

  it('création avec un nom libre ; doublon refusé avec un message clair', async () => {
    await preparer();
    render(<DatabasePage openTournees />);
    const champ = await screen.findByLabelText('Nom de la nouvelle tournée');
    fireEvent.change(champ, { target: { value: 'Secteur Nord' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER UNE TOURNÉE' }));
    expect(await screen.findByText('Secteur Nord')).not.toBeNull();

    fireEvent.change(champ, { target: { value: 'tournee 22' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER UNE TOURNÉE' }));
    expect(await screen.findByText('Une tournée porte déjà ce nom.')).not.toBeNull();
  });

  it('renommage : nouvelle valeur visible, identifiant conservé', async () => {
    await preparer();
    render(<DatabasePage openTournees />);
    await screen.findByText('Tournée principale');
    const ligne = screen.getAllByRole('listitem').find((l) => l.textContent?.includes('Tournée principale'))!;
    fireEvent.click(within(ligne).getByRole('button', { name: 'Renommer' }));
    fireEvent.change(screen.getByLabelText('Nouveau nom pour Tournée principale'), {
      target: { value: 'Tournée 21' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(await screen.findByText('Tournée 21')).not.toBeNull();
    expect(getEtatTournees().tournees.find((t) => t.id === A)?.nom).toBe('Tournée 21');
  });

  it('dernière tournée : suppression impossible, explication affichée', async () => {
    await tourneePrincipale();
    render(<DatabasePage openTournees />);
    await screen.findByText('Tournée principale');
    expect((screen.getByRole('button', { name: 'Supprimer' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/La dernière tournée ne peut jamais être supprimée/)).not.toBeNull();
  });

  it('état de la migration et avertissements consultables', async () => {
    await creerBaseHeritee(2, {
      persons: [personneBrute('p1', 'ANCIEN', { rueId: 'rue-disparue' })],
      rues: [rueBrute('r1', 'Rue Gardée')],
    });
    await tourneePrincipale();
    render(<DatabasePage openTournees />);
    expect(await screen.findByText('Données disponibles et vérifiées.')).not.toBeNull();
    expect(screen.getByText(/Mise à jour vers les tournées effectuée le .* 1 destinataire et 1 rue avant/)).not.toBeNull();
    expect(await screen.findByText(/Copie de sécurité d’avant mise à jour conservée sur cet appareil \(1\)/)).not.toBeNull();
    expect(screen.getByText('Avertissements (1)')).not.toBeNull();
    expect(screen.getByText(/ANCIEN.*rue référencée introuvable/)).not.toBeNull();
    expect(screen.getByText(/Ce n’est jamais une garantie/)).not.toBeNull();
  });
});
