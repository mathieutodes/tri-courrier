// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boitesDeLAdresse, cleAdresse } from '../services/controle';
import type { Person } from '../types/person';
import { construirePlan, nouvelleColonnePlan } from './modele';
import PlanBoites, { DELAI_APPUI_LONG } from './PlanBoites';

// Données FICTIVES.
const T = 'aaaaaaaa-0000-4000-8000-000000000027';
const ADR = '37 Rue Fictive';
const noms = ['MARTIN', 'DUPONT', 'PETIT', 'ROBERT', 'DURAND'];
const pers = (nom: string, colonne: number, extra: Partial<Person> = {}) =>
  ({ id: `${nom}-${colonne}`, nom, prenom: null, adresse: ADR, numeroRue: 37, rueId: null, colonne, panneau: 1, logement: null, reexpedition: false, reexpeditionDebut: null, reexpeditionFin: null, remarque: null, ...extra }) as Person;

function planDeTest() {
  const personnes = [...noms.map((n) => pers(n, 1)), pers('VOISIN', 2)];
  const vues = boitesDeLAdresse(cleAdresse(ADR), personnes, []);
  const c1 = { ...nouvelleColonnePlan(T, ADR, 1, 1, 5, 'Hall A'), emplacements: noms.map((n) => `implicite:${n}-1`) };
  const c2 = { ...nouvelleColonnePlan(T, ADR, 1, 2, 5), emplacements: ['implicite:VOISIN-2', null, null, null, null] };
  return construirePlan([c1, c2], vues);
}

const caseDe = (nom: string) => screen.getByRole('button', { name: new RegExp(`: ${nom}$`) });
const pointeur = (x: number, y: number) => ({ pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y });

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PlanBoites', () => {
  it('affiche panneau, numéros de colonnes et de positions, noms dans les cases, emplacements vides neutres', () => {
    render(<PlanBoites plan={planDeTest()} />);
    expect(screen.getByText('Hall A')).toBeTruthy();
    expect(screen.getAllByRole('columnheader').map((e) => e.textContent)).toEqual(['1', '2']);
    expect(screen.getAllByRole('rowheader').map((e) => e.textContent)).toEqual(['1', '2', '3', '4', '5']);
    expect(caseDe('DUPONT').getAttribute('aria-label')).toBe('Colonne 1, position 2 : DUPONT');
    expect(screen.getAllByRole('button', { name: /Emplacement vide/ })).toHaveLength(4);
  });

  it('boîte recherchée surlignée, les autres neutres', () => {
    render(<PlanBoites plan={planDeTest()} cible="implicite:PETIT-1" />);
    expect(caseDe('PETIT').className).toContain('is-cible');
    expect(caseDe('MARTIN').className).not.toContain('is-cible');
  });

  it('appui long puis glissement : déplacement VERTICAL seulement, le mouvement horizontal est ignoré', () => {
    const onDeplacer = vi.fn();
    render(<PlanBoites plan={planDeTest()} edition onDeplacer={onDeplacer} />);
    const dupont = caseDe('DUPONT');
    fireEvent.pointerDown(dupont, pointeur(100, 100));
    act(() => void vi.advanceTimersByTime(DELAI_APPUI_LONG));
    // Le doigt part très loin à droite (vers la colonne 2) et descend de deux cases.
    fireEvent.pointerMove(dupont, pointeur(900, 100 + 2 * 52));
    expect(dupont.style.transform).toContain('translate3d(0, 104px, 0)');
    fireEvent.pointerUp(dupont, pointeur(900, 100 + 2 * 52));
    expect(onDeplacer).toHaveBeenCalledTimes(1);
    const [colonne, de, vers] = onDeplacer.mock.calls[0];
    expect([colonne.colonne, de, vers]).toEqual([1, 1, 3]); // même colonne, toujours
  });

  it('glissement uniquement horizontal après l’appui long : aucune modification', () => {
    const onDeplacer = vi.fn();
    render(<PlanBoites plan={planDeTest()} edition onDeplacer={onDeplacer} />);
    const dupont = caseDe('DUPONT');
    fireEvent.pointerDown(dupont, pointeur(100, 100));
    act(() => void vi.advanceTimersByTime(DELAI_APPUI_LONG));
    fireEvent.pointerMove(dupont, pointeur(600, 110));
    fireEvent.pointerUp(dupont, pointeur(600, 110));
    expect(onDeplacer).not.toHaveBeenCalled();
  });

  it('défilement (le doigt bouge avant l’appui long) : jamais de déplacement', () => {
    const onDeplacer = vi.fn();
    render(<PlanBoites plan={planDeTest()} edition onDeplacer={onDeplacer} />);
    const dupont = caseDe('DUPONT');
    fireEvent.pointerDown(dupont, pointeur(100, 100));
    fireEvent.pointerMove(dupont, pointeur(100, 130));
    act(() => void vi.advanceTimersByTime(DELAI_APPUI_LONG * 2));
    fireEvent.pointerMove(dupont, pointeur(100, 300));
    fireEvent.pointerUp(dupont, pointeur(100, 300));
    expect(onDeplacer).not.toHaveBeenCalled();
    expect(dupont.style.transform).toBe('');
  });

  it('défilement interrompu par le navigateur (pointercancel) : rien n’est enregistré', () => {
    const onDeplacer = vi.fn();
    render(<PlanBoites plan={planDeTest()} edition onDeplacer={onDeplacer} />);
    const dupont = caseDe('DUPONT');
    fireEvent.pointerDown(dupont, pointeur(100, 100));
    act(() => void vi.advanceTimersByTime(DELAI_APPUI_LONG));
    fireEvent.pointerMove(dupont, pointeur(100, 200));
    fireEvent.pointerCancel(dupont, pointeur(100, 200));
    expect(onDeplacer).not.toHaveBeenCalled();
  });

  it('bornes : impossible de sortir de la colonne par le haut ou le bas', () => {
    const onDeplacer = vi.fn();
    render(<PlanBoites plan={planDeTest()} edition onDeplacer={onDeplacer} />);
    const dupont = caseDe('DUPONT');
    fireEvent.pointerDown(dupont, pointeur(100, 100));
    act(() => void vi.advanceTimersByTime(DELAI_APPUI_LONG));
    fireEvent.pointerMove(dupont, pointeur(100, 5000));
    fireEvent.pointerUp(dupont, pointeur(100, 5000));
    expect(onDeplacer.mock.calls[0].slice(1)).toEqual([1, 4]);
  });

  it('toucher court : ouvre la fiche, sans déplacement ; lecture seule : jamais de déplacement', () => {
    const onToucher = vi.fn();
    const onDeplacer = vi.fn();
    const { rerender } = render(<PlanBoites plan={planDeTest()} edition onToucher={onToucher} onDeplacer={onDeplacer} />);
    fireEvent.pointerDown(caseDe('PETIT'), pointeur(10, 10));
    fireEvent.pointerUp(caseDe('PETIT'), pointeur(10, 10));
    fireEvent.click(caseDe('PETIT'));
    expect(onToucher).toHaveBeenCalledWith(expect.objectContaining({ emplacement: expect.objectContaining({ position: 3 }) }));
    rerender(<PlanBoites plan={planDeTest()} onToucher={onToucher} onDeplacer={onDeplacer} />);
    fireEvent.pointerDown(caseDe('PETIT'), pointeur(10, 10));
    act(() => void vi.advanceTimersByTime(DELAI_APPUI_LONG));
    fireEvent.pointerMove(caseDe('PETIT'), pointeur(10, 200));
    fireEvent.pointerUp(caseDe('PETIT'), pointeur(10, 200));
    expect(onDeplacer).not.toHaveBeenCalled();
  });

  it('plusieurs destinataires dans une boîte : même case ; RFX signalé', () => {
    const personnes = [pers('A', 1, { boiteId: 'b1' } as never), pers('B', 1, { boiteId: 'b1' } as never), pers('C', 1, { rfx: true })];
    const vues = boitesDeLAdresse(cleAdresse(ADR), personnes, [
      { id: 'b1', tourneeId: T, adresse: ADR, numeroRue: 37, rueId: null, panneau: 1, colonne: 1, logement: null, etat: 'a-verifier', verifieLe: null, signature: null, controleCompletLe: null, nbAjoutes: 0, nbModifies: 0, nbRetires: 0 },
    ]);
    const plan = construirePlan([{ ...nouvelleColonnePlan(T, ADR, 1, 1, 2), emplacements: ['b1', 'implicite:C-1'] }], vues);
    render(<PlanBoites plan={plan} />);
    expect(screen.getByRole('button', { name: /position 1 : A, B$/ }).className).toContain('is-multi');
    expect(screen.getByRole('button', { name: /position 2 : C$/ }).textContent).toContain('RFX');
  });
});
