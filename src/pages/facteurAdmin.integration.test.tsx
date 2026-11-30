// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, seedRueV3, tourneePrincipale } from '../db/testSupport';
import { getPersons } from '../db/database';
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
    await screen.findByPlaceholderText('Nom du destinataire');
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
