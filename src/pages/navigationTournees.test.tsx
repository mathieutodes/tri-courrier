// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, tourneePrincipale } from '../db/testSupport';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests } from '../db/tourneeStore';
import App from '../App';

/**
 * Non-régression : le lien « Voir les détails » du bandeau Lecture seule
 * (`#/database/tournees`) doit ouvrir « Gérer les tournées » MÊME quand la
 * page Base de données est déjà affichée, et fonctionner à chaque clic.
 */

function allerA(hash: string) {
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
}

beforeEach(async () => {
  reinitialiserIndexedDB();
  const A = await tourneePrincipale();
  await seedPersonV3(A, personneBrute('a1', 'DUPONT'));
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  window.location.hash = '#/database';
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('Navigation vers « Gérer les tournées »', () => {
  it('depuis la Base de données déjà affichée, à chaque clic', async () => {
    render(<App />);
    expect(await screen.findByText('DUPONT')).not.toBeNull();

    allerA('#/database/tournees');
    expect(await screen.findByText('Gérer les tournées')).not.toBeNull();
    // Lien consommé : un nouveau clic changera à nouveau l'adresse.
    await waitFor(() => expect(window.location.hash).toBe('#/database'));
    expect(screen.getByText('Gérer les tournées')).not.toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /Retour/ }));
    expect(await screen.findByText('DUPONT')).not.toBeNull();

    allerA('#/database/tournees');
    expect(await screen.findByText('Gérer les tournées')).not.toBeNull();
  });

  it('depuis l’accueil, ouverture directe', async () => {
    window.location.hash = '#/';
    render(<App />);
    await screen.findByPlaceholderText('Nom du destinataire');
    allerA('#/database/tournees');
    expect(await screen.findByText('Gérer les tournées')).not.toBeNull();
  });
});
