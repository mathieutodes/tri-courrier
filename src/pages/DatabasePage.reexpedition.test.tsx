// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, within } from '@testing-library/react';
import type { Person } from '../types/person';

/**
 * Badge RÉEXPÉDITION de la liste Base de données : mêmes règles que l'écran
 * résultat (src/utils/reexpedition.ts). Stockage entièrement simulé :
 * aucune lecture ni écriture réelle.
 */

let mockPersons: Person[] = [];

vi.mock('../App', () => ({ navigate: vi.fn() }));

// v3 : une tournée fictive active « Tournée test » (id T1).
vi.mock('../db/tourneeStore', () => ({
  useTourneeActive: () => ({ id: 'T1', nom: 'Tournée test', creeLe: '2027-01-01T00:00:00.000Z' }),
  useTourneesState: () => ({
    tournees: [{ id: 'T1', nom: 'Tournée test', creeLe: '2027-01-01T00:00:00.000Z' }],
    activeId: 'T1',
    statut: 'pret',
    erreur: null,
  }),
  getTourneeActiveSnapshot: () => 'T1',
}));

vi.mock('../db/personStore', () => ({
  usePersons: () => mockPersons,
  usePersonsState: () => ({ tourneeId: 'T1', persons: mockPersons, statut: 'pret', erreur: null }),
  arePersonsLoaded: () => true,
  ensurePersonsLoaded: vi.fn(),
  refreshPersons: vi.fn(async () => {}),
  addPersonSynced: vi.fn(async () => {}),
  updatePersonSynced: vi.fn(async () => {}),
  deletePersonSynced: vi.fn(async () => {}),
  bulkAddPersonsSynced: vi.fn(async () => 0),
  bulkImportPersonsSynced: vi.fn(async () => ({ count: 0, ruesCreated: 0 })),
  deleteAllPersonsSynced: vi.fn(async () => {}),
}));

vi.mock('../db/rueStore', () => ({
  useRues: () => [],
  ensureRuesLoaded: vi.fn(),
  refreshRues: vi.fn(async () => {}),
  addRueSynced: vi.fn(async () => ({ id: 'r', nom: '' })),
  updateRueSynced: vi.fn(async () => {}),
  deleteRueSynced: vi.fn(async () => {}),
}));

vi.mock('../services/importExport', () => ({
  buildImportPreview: vi.fn(),
  downloadFile: vi.fn(),
  personsToCSV: vi.fn(() => ''),
  personsToJSON: vi.fn(() => ''),
  timestampedName: vi.fn(() => 'tri-courrier.csv'),
}));

import DatabasePage from './DatabasePage';

function person(nom: string, overrides: Partial<Person>): Person {
  return {
    id: nom,
    nom,
    prenom: null,
    adresse: '1 Rue Test',
    numeroRue: 1,
    rueId: null,
    colonne: 1,
    panneau: null,
    logement: null,
    reexpedition: true,
    remarque: null,
    ...overrides,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 2, 15, 10, 0, 0)); // 15/03/2027
  mockPersons = [
    person('ACTIVE', { reexpeditionDebut: '2027-01-01', reexpeditionFin: '2027-06-30' }),
    person('AVENIR', { reexpeditionDebut: '2027-04-01', reexpeditionFin: '2027-04-30' }),
    person('EXPIREE', { reexpeditionDebut: '2026-01-01', reexpeditionFin: '2026-06-30' }),
    person('PERMANENTE', {}),
    person('SANS', { reexpedition: false }),
  ];
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function rowOf(nom: string): HTMLElement {
  return screen.getByText(nom).closest('li') as HTMLElement;
}

describe('DatabasePage — badge RÉEXPÉDITION selon la période', () => {
  it('badge pour une période en cours et pour une ancienne fiche sans dates uniquement', () => {
    render(<DatabasePage />);
    expect(within(rowOf('ACTIVE')).queryByText('RÉEXPÉDITION')).not.toBeNull();
    expect(within(rowOf('PERMANENTE')).queryByText('RÉEXPÉDITION')).not.toBeNull();
    expect(within(rowOf('AVENIR')).queryByText('RÉEXPÉDITION')).toBeNull();
    expect(within(rowOf('EXPIREE')).queryByText('RÉEXPÉDITION')).toBeNull();
    expect(within(rowOf('SANS')).queryByText('RÉEXPÉDITION')).toBeNull();
  });
});
