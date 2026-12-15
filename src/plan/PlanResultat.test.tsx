// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Person } from '../types/person';
import { nouvelleColonnePlan, type PlanColonne } from './modele';
import PlanResultat from './PlanResultat';

// Données FICTIVES.
const T = 'aaaaaaaa-0000-4000-8000-000000000027';
const ADR = '37 Rue Fictive';
const pers = (nom: string, extra: Partial<Person> = {}) =>
  ({ id: nom, tourneeId: T, nom, prenom: null, adresse: ADR, numeroRue: 37, rueId: null, colonne: 4, panneau: null, logement: null, reexpedition: false, reexpeditionDebut: null, reexpeditionFin: null, remarque: null, ...extra }) as Person;
const personnes = [pers('MARTIN'), pers('DUPONT'), pers('NOUVEAU')];
let plans: PlanColonne[] = [];

vi.mock('../db/boiteStore', () => ({ useBoites: () => [], useColonnesPlan: () => plans }));
vi.mock('../db/personStore', () => ({ usePersonsState: () => ({ tourneeId: T, persons: personnes, statut: 'pret', erreur: null }) }));
vi.mock('../db/tourneeStore', () => ({ useTourneeActive: () => ({ id: T, nom: 'Tournée 27' }), participerAuChangementDeTournee: () => () => {} }));

afterEach(cleanup);
const colonne4 = () => ({ ...nouvelleColonnePlan(T, ADR, null, 4, 3), emplacements: ['implicite:MARTIN', null, 'implicite:DUPONT'] });

describe('Plan sous le résultat de recherche', () => {
  it('boîte positionnée : plan affiché, boîte surlignée, lecture seule', () => {
    plans = [colonne4()];
    render(<PlanResultat person={personnes[1]} rfx={false} />);
    const c = screen.getByRole('button', { name: /position 3 : DUPONT$/ });
    expect(c.className).toContain('is-cible');
    expect(screen.queryByText(/Appui long/)).toBeNull();
  });

  it('RFX actif : aucun plan (le résultat RFX reste prioritaire)', () => {
    plans = [colonne4()];
    render(<PlanResultat person={personnes[1]} rfx />);
    expect(screen.queryByRole('grid')).toBeNull();
  });

  it('destinataire non positionné ou adresse sans plan : résultat classique, aucun surlignage approximatif', () => {
    plans = [colonne4()];
    const { unmount } = render(<PlanResultat person={personnes[2]} rfx={false} />);
    expect(screen.queryByRole('grid')).toBeNull();
    unmount();
    plans = [];
    render(<PlanResultat person={personnes[1]} rfx={false} />);
    expect(screen.queryByRole('grid')).toBeNull();
  });
});
