// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { DataLayerError } from '../db/errors';
import type { EtatBase } from '../db/connection';
import type { EtatTournees } from '../db/tourneeStore';

/**
 * États d'interface de la base : une base qui charge, sauvegarde, migre,
 * attend, échoue ou est incohérente n'est JAMAIS présentée comme une base
 * vide fonctionnelle. États simulés (aucune base réelle).
 */

let mockBase: EtatBase;
let mockTournees: EtatTournees;

vi.mock('../db/messages', () => ({
  useEtatBase: () => mockBase,
}));
vi.mock('../db/connection', () => ({
  getDB: vi.fn(async () => ({})),
}));
vi.mock('../db/tourneeStore', () => ({
  useTourneesState: () => mockTournees,
  chargerTournees: vi.fn(async () => {}),
}));

import EtatApplication from './EtatApplication';

const BASE: EtatBase = {
  phase: 'prete',
  erreur: null,
  anomalies: [],
  avertissements: [],
  journal: null,
  stockagePersistant: null,
};
const TOURNEES_PRETES: EtatTournees = {
  tournees: [{ id: 'T1', nom: 'Tournée test', creeLe: '' }],
  activeId: 'T1',
  statut: 'pret',
  erreur: null,
};

function rendre(onReessayer = vi.fn()) {
  render(
    <EtatApplication onReessayer={onReessayer}>
      <p>CONTENU DE L’APPLICATION</p>
    </EtatApplication>,
  );
  return onReessayer;
}

const contenu = () => screen.queryByText('CONTENU DE L’APPLICATION');
/** Aucun message ne doit pousser à détruire des données. */
const CONSEIL_DESTRUCTEUR = /supprimez|supprimer l.application|videz|vider le cache|effacez|effacer (vos|les) données|désinstall|réinstall/i;

beforeEach(() => {
  mockBase = { ...BASE };
  mockTournees = { ...TOURNEES_PRETES };
});

afterEach(() => {
  cleanup();
  document.body.classList.remove('app-lecture-seule');
});

describe('EtatApplication — écrans d’état distincts', () => {
  it.each([
    ['ouverture', 'Chargement des données…'],
    ['fermee', 'Chargement des données…'],
    ['sauvegarde', 'Sauvegarde de sécurité'],
    ['migration', 'Mise à jour de vos données'],
    ['bloquee-par-autre-onglet', 'Mise à jour en attente'],
    ['remplacee', 'Nouvelle version disponible'],
  ] as const)('phase « %s » : « %s », application masquée', (phase, titre) => {
    mockBase = { ...BASE, phase };
    rendre();
    expect(screen.getByText(titre)).not.toBeNull();
    expect(contenu()).toBeNull();
    expect(document.body.textContent).not.toMatch(CONSEIL_DESTRUCTEUR);
  });

  it('autre onglet : explique quoi faire et rassure sur les données', () => {
    mockBase = { ...BASE, phase: 'bloquee-par-autre-onglet' };
    rendre();
    expect(screen.getByText(/fermez-le/i)).not.toBeNull();
    expect(screen.getByText(/vos données ne sont pas modifiées/i)).not.toBeNull();
  });

  it.each([
    ['sauvegarde-echec', 'Mise à jour reportée'],
    ['migration-echec', 'Mise à jour annulée'],
    ['base-indisponible', 'Données momentanément inaccessibles'],
  ] as const)('échec « %s » : « %s », bouton RÉESSAYER, détails techniques repliés', (code, titre) => {
    mockBase = {
      ...BASE,
      phase: 'echec',
      erreur: new DataLayerError(code, 'Résumé', { cause: new Error('Cause technique') }),
    };
    const onReessayer = rendre();
    expect(screen.getByText(titre)).not.toBeNull();
    expect(contenu()).toBeNull();
    expect(screen.getByText(/ne sont pas effacées|n’ont pas été modifiées|restées exactement comme avant/)).not.toBeNull();
    expect(screen.getByText('Détails techniques')).not.toBeNull();
    expect(screen.getByText(/Cause technique/)).not.toBeNull();
    expect(document.body.textContent).not.toMatch(CONSEIL_DESTRUCTEUR);
    fireEvent.click(screen.getByRole('button', { name: 'RÉESSAYER' }));
    expect(onReessayer).toHaveBeenCalledTimes(1);
  });

  it('base prête mais tournées encore en chargement : écran de chargement', () => {
    mockTournees = { ...TOURNEES_PRETES, statut: 'chargement' };
    rendre();
    expect(screen.getByText('Chargement des données…')).not.toBeNull();
    expect(contenu()).toBeNull();
  });

  it('liste des tournées impossible à charger : erreur, jamais une base vide', () => {
    mockTournees = { tournees: [], activeId: null, statut: 'erreur', erreur: new Error('x') };
    rendre();
    expect(screen.getByText('Données momentanément inaccessibles')).not.toBeNull();
    expect(contenu()).toBeNull();
  });

  it('base prête : l’application s’affiche normalement, sans bandeau', () => {
    rendre();
    expect(contenu()).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(document.body.classList.contains('app-lecture-seule')).toBe(false);
  });

  it('incohérence détectée : application consultable + bandeau lecture seule avec lien vers les détails', () => {
    mockBase = {
      ...BASE,
      phase: 'ecritures-bloquees',
      anomalies: [{ code: 'destinataire-orphelin', id: 'x', detail: 'Orphelin' }],
    };
    rendre();
    expect(contenu()).not.toBeNull();
    const bandeau = screen.getByRole('alert');
    expect(bandeau.textContent).toMatch(/Lecture seule/);
    expect(bandeau.textContent).toMatch(/vos données sont conservées/);
    expect(screen.getByRole('link', { name: 'Voir les détails' }).getAttribute('href')).toBe(
      '#/database/tournees',
    );
    expect(document.body.classList.contains('app-lecture-seule')).toBe(true);
    expect(document.body.textContent).not.toMatch(CONSEIL_DESTRUCTEUR);
  });
});
