// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen } from '@testing-library/react';
import SearchResultView from './SearchResultView';
import type { Person } from '../types/person';

vi.mock('../db/personStore', () => ({
  deletePersonSynced: vi.fn(async () => {}),

  // Plan des boîtes : destinataires non chargés -> aucun plan affiché.
  usePersonsState: () => ({ tourneeId: null, persons: [], statut: 'chargement', erreur: null }),
}));

function person(overrides: Partial<Person> = {}): Person {
  return {
    id: 'p1',
    nom: 'DUPONT',
    prenom: 'Jean',
    adresse: '12 Rue Victor Hugo',
    numeroRue: 12,
    rueId: 'r1',
    colonne: 5,
    panneau: null,
    logement: null,
    reexpedition: true,
    reexpeditionDebut: '2027-01-01',
    reexpeditionFin: '2027-06-30',
    remarque: null,
    ...overrides,
  };
}

function renderOn(date: Date, p: Person = person()) {
  vi.setSystemTime(date);
  return render(<SearchResultView person={p} onNewSearch={() => {}} />);
}

const alerte = () => screen.queryByText('RÉEXPÉDITION');

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('SearchResultView — alerte de réexpédition programmée (01/01/2027 → 30/06/2027)', () => {
  it('31/12/2026 : aucune alerte', () => {
    renderOn(new Date(2026, 11, 31, 18, 0));
    expect(alerte()).toBeNull();
  });

  it('01/01/2027 (début inclus) : alerte + période affichée sous l’alerte', () => {
    renderOn(new Date(2027, 0, 1, 7, 0));
    expect(alerte()).not.toBeNull();
    const periode = screen.getByText('Du 01/01/2027 au 30/06/2027');
    expect(periode.closest('.reexpedition-banner')).not.toBeNull();
  });

  it('30/06/2027 (fin incluse) : alerte active', () => {
    renderOn(new Date(2027, 5, 30, 23, 0));
    expect(alerte()).not.toBeNull();
  });

  it('01/07/2027 : aucune alerte (période expirée)', () => {
    renderOn(new Date(2027, 6, 1, 0, 5));
    expect(alerte()).toBeNull();
    expect(screen.queryByText(/Du 01\/01\/2027/)).toBeNull();
  });

  it('l’alerte apparaît à minuit, application restée ouverte', () => {
    renderOn(new Date(2026, 11, 31, 23, 59, 30));
    expect(alerte()).toBeNull();
    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(alerte()).not.toBeNull();
  });

  it('l’alerte disparaît le lendemain de la fin, application restée ouverte', () => {
    renderOn(new Date(2027, 5, 30, 23, 59, 30));
    expect(alerte()).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(60 * 1000);
    });
    expect(alerte()).toBeNull();
  });

  it('une seule journée : « Le 15/03/2027 »', () => {
    renderOn(
      new Date(2027, 2, 15, 9, 0),
      person({ reexpeditionDebut: '2027-03-15', reexpeditionFin: '2027-03-15' }),
    );
    expect(alerte()).not.toBeNull();
    expect(screen.getByText('Le 15/03/2027')).not.toBeNull();
  });

  it('ancienne fiche sans dates : alerte permanente, sans ligne de période', () => {
    const legacy = person();
    delete (legacy as Partial<Person>).reexpeditionDebut;
    delete (legacy as Partial<Person>).reexpeditionFin;
    renderOn(new Date(2030, 0, 1, 12, 0), legacy);
    expect(alerte()).not.toBeNull();
    expect(screen.getByText('Vérifiez vos ordres de réexpédition actifs')).not.toBeNull();
    expect(document.querySelector('.reexpedition-banner-period')).toBeNull();
  });

  it('case décochée : jamais d’alerte, même pendant la période', () => {
    renderOn(new Date(2027, 2, 15, 9, 0), person({ reexpedition: false }));
    expect(alerte()).toBeNull();
  });
});
