// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, seedRueV3, tourneePrincipale } from '../db/testSupport';
import { createTournee, getPersons, getTourneeActiveId, setTourneeActiveId } from '../db/database';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests } from '../db/tourneeStore';
import { __resetControleurForTests, demarrerSynchronisation } from '../sync/controleur';
import App from '../App';

/**
 * Parcours FACTEUR et accès ADMIN (mode local, données FICTIVES) :
 *  - le facteur modifie une fiche (remarque) sans aucun mot de passe ;
 *  - la page ADMIN exige le mot de passe (créé à la première ouverture,
 *    sans toucher aux données) ; la suppression n'existe que dans ADMIN.
 */

let A = '';

function allerA(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  localStorage.clear();
  A = await tourneePrincipale();
  await seedRueV3(A, 'ra', 'Rue Alpha');
  await seedPersonV3(A, personneBrute('a1', 'DUPONT', { adresse: '3 Rue Alpha', rueId: 'ra', numeroRue: 3, colonne: 3 }));
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  __resetControleurForTests();
  await demarrerSynchronisation({ config: { mode: 'local' } });
  window.location.hash = '#/';
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
  localStorage.clear();
  __resetControleurForTests();
});

describe('Facteur : fiche', () => {
  it('modifier une fiche (remarque) par son ID, sans mot de passe, puis retour à la recherche', async () => {
    render(<App />);
    await screen.findByPlaceholderText('Nom ou prénom');
    allerA('#/fiche/a1');
    expect(await screen.findByText('Modifier la fiche')).not.toBeNull();
    const remarque = (await screen.findByPlaceholderText(/Boîte au nom de MARTIN/)) as HTMLTextAreaElement;
    fireEvent.change(remarque, { target: { value: 'Boîte au fond de la cour' } });
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    expect((await getPersons(A))[0].remarque).toBe('Boîte au fond de la cour');
  });

  it('fiche inexistante : message, aucun plantage', async () => {
    render(<App />);
    allerA('#/fiche/inconnue');
    expect(await screen.findByText(/Cette fiche n’existe plus/)).not.toBeNull();
  });

  it('bouton + de l’accueil : formulaire d’ajout (page facteur, pas la page ADMIN)', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une personne' }));
    expect(await screen.findByText('Ajouter un destinataire')).not.toBeNull();
    expect(screen.queryByLabelText('Mot de passe administrateur')).toBeNull();
  });
});

describe('Facteur : ajout avec choix de la tournée', () => {
  let B = '';
  beforeEach(async () => {
    B = (await createTournee('Tournée 21')).id;
    await setTourneeActiveId(A);
    await seedRueV3(B, 'rb', 'Rue Bravo');
    await seedPersonV3(B, personneBrute('b1', 'DURAND', { adresse: '8 Rue Bravo', rueId: 'rb', numeroRue: 8, colonne: 3 }));
    __resetTourneeStoreForTests();
    __resetPersonStoreForTests();
    __resetRueStoreForTests();
  });

  const tournee = () => screen.getByLabelText(/^Tournée/) as HTMLSelectElement;
  const rue = () => screen.getByLabelText(/^Rue/) as HTMLSelectElement;
  const libelles = (s: HTMLSelectElement) => [...s.options].map((o) => o.textContent);
  const saisir = (label: RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

  async function ouvrir() {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Ajouter une personne' }));
    await screen.findByLabelText(/^Nom/);
  }

  it('active présélectionnée ; rues de la destination ; enregistré dans B ; A reste active', async () => {
    await ouvrir();
    expect(tournee().value).toBe(A);
    expect(libelles(rue())).toContain('Rue Alpha');
    saisir(/^Nom/, 'GEDEON');
    saisir(/^Prénom/, 'Isley');
    saisir(/^Numéro/, '3');
    saisir(/^Rue/, 'ra');
    saisir(/^Colonne/, '4');

    fireEvent.change(tournee(), { target: { value: B } });
    await waitFor(() => expect(tournee().value).toBe(B));
    expect(libelles(rue())).toEqual(['— Choisir une rue —', 'Rue Bravo']);
    expect(rue().value).toBe('');
    expect((screen.getByLabelText(/^Colonne/) as HTMLInputElement).value).toBe('');
    expect((screen.getByLabelText(/^Nom/) as HTMLInputElement).value).toBe('GEDEON');
    expect((screen.getByLabelText(/^Prénom/) as HTMLInputElement).value).toBe('Isley');

    saisir(/^Numéro/, '8');
    saisir(/^Rue/, 'rb');
    saisir(/^Colonne/, '5');
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    expect(await screen.findByText('Destinataire ajouté à la tournée 21')).not.toBeNull();
    expect((await getPersons(B)).find((p) => p.nom === 'GEDEON')).toMatchObject({ rueId: 'rb', tourneeId: B, colonne: 5 });
    expect((await getPersons(A)).map((p) => p.nom)).toEqual(['DUPONT']);
    expect(await getTourneeActiveId()).toBe(A);
    expect(screen.getByLabelText(/^Tournée active/)).toMatchObject({ value: A });
  });

  it('doublon recherché dans la tournée de destination, ajout possible après confirmation', async () => {
    await ouvrir();
    fireEvent.change(tournee(), { target: { value: B } });
    await waitFor(() => expect(tournee().value).toBe(B));
    saisir(/^Nom/, 'durand');
    saisir(/^Numéro/, '8');
    saisir(/^Rue/, 'rb');
    saisir(/^Colonne/, '3');
    fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
    expect(await screen.findByRole('dialog', { name: 'Doublon possible' })).not.toBeNull();
    expect(await getPersons(B)).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'AJOUTER QUAND MÊME' }));
    await waitFor(async () => expect(await getPersons(B)).toHaveLength(2));
  });
});

describe('Accès ADMIN (mode local)', () => {
  it('bouton ADMIN discret : mot de passe créé à la première ouverture, données intactes, déconnexion', async () => {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Administration' }));
    expect(await screen.findByText('Créer le mot de passe administrateur')).not.toBeNull();
    expect(screen.queryByText('DUPONT')).toBeNull(); // rien d'affiché avant la session

    fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'autre-saisie-fictive' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    expect(await screen.findByText('Les deux saisies ne correspondent pas.')).not.toBeNull();

    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    expect(await screen.findByText('DUPONT')).not.toBeNull(); // données intactes
    expect(screen.getByRole('button', { name: 'Supprimer' })).not.toBeNull(); // suppression : ADMIN uniquement
    // Session et déconnexion : page PARAMÈTRES (roue dentée).
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    expect(screen.getByText(/Session administrateur jusqu’à/)).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Se déconnecter' }));
    await waitFor(() => expect(window.location.hash).toBe('#/'));
    allerA('#/admin');
    expect(await screen.findByText('Mot de passe administrateur')).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: 'mauvais-mot-de-passe' } });
    fireEvent.click(screen.getByRole('button', { name: 'OUVRIR LA SESSION ADMIN' }));
    expect(await screen.findByText('Mot de passe incorrect.')).not.toBeNull();
    expect(screen.queryByText('DUPONT')).toBeNull();
  });
});

describe('Page PARAMÈTRES (roue dentée)', () => {
  async function ouvrirAdmin() {
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Administration' }));
    fireEvent.change(await screen.findByLabelText('Mot de passe administrateur'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'mot-de-passe-local-fictif' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    await screen.findByText('DUPONT');
  }

  it('adresse ouverte directement sans session ADMIN : mot de passe demandé, aucun réglage visible', async () => {
    window.location.hash = '#/admin/parametres';
    render(<App />);
    expect(await screen.findByText('Créer le mot de passe administrateur')).not.toBeNull();
    expect(screen.queryByText('Gestion des données')).toBeNull();
  });

  it('la liste ne contient plus les outils ; la roue dentée ouvre les sections façon iOS', async () => {
    await ouvrirAdmin();
    expect(screen.queryByText(/Supprimer tous les destinataires/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Se déconnecter' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    for (const titre of ['Gestion des données', 'Équipe et synchronisation', 'Zone de danger', 'Session administrateur']) {
      expect(screen.getByText(titre)).not.toBeNull();
    }
    expect(screen.getByRole('button', { name: /Gérer les tournées/ })).not.toBeNull();
    expect(screen.getByRole('button', { name: /Sauvegardes et restaurations/ })).not.toBeNull();
    expect(screen.getByRole('button', { name: 'Se déconnecter' })).not.toBeNull();
  });

  it('retour vers la liste : recherche conservée', async () => {
    await ouvrirAdmin();
    fireEvent.change(screen.getByPlaceholderText('Rechercher nom, prénom, adresse…'), { target: { value: 'DUP' } });
    fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
    fireEvent.click(screen.getByRole('button', { name: /Destinataires/ }));
    expect((screen.getByPlaceholderText('Rechercher nom, prénom, adresse…') as HTMLInputElement).value).toBe('DUP');
    expect(screen.getByText('DUPONT')).not.toBeNull();
  });
});

