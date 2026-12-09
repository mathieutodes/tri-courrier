// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import SearchPage from './SearchPage';
import type { Person } from '../types/person';

// Couche données simulée : ce test vérifie uniquement le PARCOURS de
// l'interface (recherche → résultat → NOUVELLE RECHERCHE → accueil). Aucun
// accès à IndexedDB réel, aucune donnée lue, écrite ni supprimée.
const DUPONT: Person = {
  id: 'p1',
  nom: 'DUPONT',
  prenom: 'Jean',
  adresse: '12 Rue Victor Hugo',
  numeroRue: 12,
  rueId: 'r1',
  colonne: 5,
  panneau: null,
  logement: null,
  reexpedition: false,
  remarque: null,
};

const mocks = vi.hoisted(() => ({
  searchByNom: vi.fn(),
  deletePersonSynced: vi.fn(async () => {}),
}));

vi.mock('../db/tourneeStore', () => ({
  useTourneeActive: () => ({ id: 'T1', nom: 'Tournée test', creeLe: '' }),
  useTourneesState: () => ({
    tournees: [{ id: 'T1', nom: 'Tournée test', creeLe: '' }],
    activeId: 'T1',
    statut: 'pret',
    erreur: null,
  }),
  getTourneeActiveSnapshot: () => 'T1',
  changerTournee: vi.fn(),
  participerAuChangementDeTournee: () => () => {},
}));

vi.mock('../db/personStore', () => ({
  usePersons: () => [DUPONT],
  usePersonsState: () => ({ tourneeId: 'T1', persons: [DUPONT], statut: 'pret', erreur: null }),
  ensurePersonsLoaded: () => {},
  refreshPersons: async () => {},
  // v3 : la recherche passe par le store (tournée chargée).
  searchPersonsByNom: mocks.searchByNom,
  deletePersonSynced: mocks.deletePersonSynced,
}));

function searchInput(): HTMLInputElement {
  return screen.getByPlaceholderText('Nom ou prénom') as HTMLInputElement;
}

async function openResult() {
  fireEvent.change(searchInput(), { target: { value: 'DUPONT' } });
  fireEvent.click(screen.getByRole('button', { name: 'RECHERCHER' }));
  await screen.findByText('DUPONT Jean');
}

beforeEach(() => {
  mocks.searchByNom.mockReset();
  mocks.searchByNom.mockResolvedValue([DUPONT]);
  mocks.deletePersonSynced.mockClear();
});

afterEach(() => {
  cleanup();
  window.location.hash = '';
});

describe('SearchPage — NOUVELLE RECHERCHE depuis l’écran résultat', () => {
  it('vide la recherche, revient à l’accueil et remet le focus sur le champ', async () => {
    render(<SearchPage />);
    await openResult();

    // Le focus n'est plus sur le champ (il n'existe plus sur l'écran résultat).
    (document.activeElement as HTMLElement | null)?.blur();

    fireEvent.click(screen.getByRole('button', { name: /nouvelle recherche/i }));

    // Retour à l'accueil.
    expect(screen.getByRole('heading', { name: 'TRI COURRIER' })).not.toBeNull();
    expect(screen.queryByText('DUPONT Jean')).toBeNull();
    // Recherche précédente vidée (plus de suggestions affichées).
    expect(searchInput().value).toBe('');
    expect(screen.queryByRole('listbox', { name: 'Suggestions' })).toBeNull();
    // Focus remis sur le champ de recherche (après le repaint).
    await waitFor(() => expect(document.activeElement).toBe(searchInput()));
  });

  it('se comporte exactement comme le retour "‹ Recherche"', async () => {
    render(<SearchPage />);
    await openResult();
    (document.activeElement as HTMLElement | null)?.blur();

    fireEvent.click(screen.getByRole('button', { name: /^recherche$/i }));

    expect(searchInput().value).toBe('');
    await waitFor(() => expect(document.activeElement).toBe(searchInput()));
  });

  it('permet d’enchaîner immédiatement une nouvelle recherche', async () => {
    render(<SearchPage />);
    await openResult();
    fireEvent.click(screen.getByRole('button', { name: /nouvelle recherche/i }));

    await openResult();
    expect(mocks.searchByNom).toHaveBeenCalledTimes(2);
  });

  it('ne touche à aucune donnée', async () => {
    render(<SearchPage />);
    await openResult();
    fireEvent.click(screen.getByRole('button', { name: /nouvelle recherche/i }));
    expect(mocks.deletePersonSynced).not.toHaveBeenCalled();
    expect(window.location.hash).toBe('');
  });
});

describe('SearchPage — croix d’effacement', () => {
  const croix = () => screen.queryByRole('button', { name: 'Effacer la recherche' });

  it('visible seulement avec du texte ; efface texte et suggestions, garde le focus', () => {
    render(<SearchPage />);
    expect(croix()).toBeNull();
    searchInput().focus();
    fireEvent.change(searchInput(), { target: { value: 'DUP' } });
    expect(screen.getByRole('listbox', { name: 'Suggestions' })).not.toBeNull();
    // Appui : le champ ne perd pas le focus (clavier conservé).
    expect(fireEvent.mouseDown(croix()!)).toBe(false);
    fireEvent.click(croix()!);
    expect(searchInput().value).toBe('');
    expect(screen.queryByRole('listbox', { name: 'Suggestions' })).toBeNull();
    expect(document.activeElement).toBe(searchInput());
    expect(croix()).toBeNull();
    expect(mocks.searchByNom).not.toHaveBeenCalled();
  });

  it('une recherche encore en cours n’affiche plus son résultat', async () => {
    let repondre: (p: Person[]) => void = () => {};
    mocks.searchByNom.mockReturnValue(new Promise<Person[]>((r) => (repondre = r)));
    render(<SearchPage />);
    fireEvent.change(searchInput(), { target: { value: 'DUPONT' } });
    fireEvent.click(screen.getByRole('button', { name: 'RECHERCHER' }));
    fireEvent.click(croix()!);
    repondre([DUPONT]);
    await waitFor(() => expect((screen.getByRole('button', { name: 'RECHERCHER' }) as HTMLButtonElement).disabled).toBe(false));
    expect(screen.queryByText('DUPONT Jean')).toBeNull();
    expect(searchInput().value).toBe('');
  });
});

describe('SearchPage — RFX dans les résultats unique et multiples', () => {
  const rfx: Person = { ...DUPONT, id: 'p2', prenom: 'Léa', panneau: 'G1', colonne: 4, logement: '12', rfx: true };
  const classique: Person = { ...DUPONT, id: 'p3', prenom: 'Marc', panneau: 'D2', colonne: null, logement: 'G214' };

  it('résultat unique : seule la mention RFX dans la carte d’emplacement', async () => {
    mocks.searchByNom.mockResolvedValue([rfx]);
    const { container } = render(<SearchPage />);
    fireEvent.change(searchInput(), { target: { value: 'DUPONT' } });
    fireEvent.click(screen.getByRole('button', { name: 'RECHERCHER' }));
    await screen.findByText('DUPONT Léa');
    expect(container.querySelector('.result-card')?.textContent).toBe('RFX');
  });

  it('résultats multiples : RFX pour la fiche RFX, emplacement classique pour l’autre', async () => {
    mocks.searchByNom.mockResolvedValue([rfx, classique]);
    const { container } = render(<SearchPage />);
    fireEvent.change(searchInput(), { target: { value: 'DUPONT' } });
    fireEvent.click(screen.getByRole('button', { name: 'RECHERCHER' }));
    fireEvent.click(await screen.findByText('DUPONT Léa'));
    await waitFor(() => expect(container.querySelector('.result-card')?.textContent).toBe('RFX'));
    fireEvent.click(screen.getByRole('button', { name: /Recherche|Destinataires/ }));
    fireEvent.change(searchInput(), { target: { value: 'DUPONT' } });
    fireEvent.click(screen.getByRole('button', { name: 'RECHERCHER' }));
    fireEvent.click(await screen.findByText('DUPONT Marc'));
    await screen.findByText('G214');
    expect(screen.getByText('D2')).not.toBeNull();
    expect(container.querySelector('.rfx-mention')).toBeNull();
  });
});
