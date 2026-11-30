// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, tourneePrincipale } from '../db/testSupport';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests } from '../db/tourneeStore';
import App from '../App';
import { __resetControleurForTests, initialiserMotDePasseLocal } from '../sync/controleur';

/**
 * Non-régression : le lien « Voir les détails » du bandeau Lecture seule
 * (`#/database/tournees`, désormais servi par la page ADMIN) doit ouvrir
 * « Gérer les tournées » MÊME quand la page ADMIN est déjà affichée, et
 * fonctionner à chaque clic. Session ADMIN locale ouverte (mot de passe fictif).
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
  __resetControleurForTests();
  localStorage.clear();
  expect(initialiserMotDePasseLocal('mot-de-passe-local-fictif', 'mot-de-passe-local-fictif')).toEqual({ ok: true });
  window.location.hash = '#/database';
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
  localStorage.clear();
  __resetControleurForTests();
});

describe('Navigation vers « Gérer les tournées »', () => {
  it('depuis la Base de données déjà affichée, à chaque clic', async () => {
    render(<App />);
    expect(await screen.findByText('DUPONT')).not.toBeNull();

    allerA('#/database/tournees');
    expect(await screen.findByText('Gérer les tournées')).not.toBeNull();
    // Lien consommé : un nouveau clic changera à nouveau l'adresse.
    await waitFor(() => expect(window.location.hash).toBe('#/admin'));
    expect(screen.getByText('Gérer les tournées')).not.toBeNull();

    // Retour : PARAMÈTRES, puis la liste des destinataires.
    fireEvent.click(screen.getByRole('button', { name: /Retour/ }));
    expect(await screen.findByText('Paramètres')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Destinataires/ }));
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
