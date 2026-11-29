// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import PersonForm from './PersonForm';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';

const rues: Rue[] = [{ id: 'r1', nom: 'Rue des Tilleuls' }];

const DEBUT = 'Date de début de réexpédition';
const FIN = 'Date de fin de réexpédition';

function existingPerson(overrides: Partial<Person> = {}): Person {
  return {
    id: 'p1',
    nom: 'LEROY',
    prenom: 'Camille',
    adresse: '3 Rue des Tilleuls',
    numeroRue: 3,
    rueId: 'r1',
    colonne: 5,
    panneau: null,
    logement: null,
    reexpedition: false,
    remarque: null,
    ...overrides,
  };
}

function dateInput(label: string): HTMLInputElement {
  return screen.getByLabelText(label) as HTMLInputElement;
}

function fillNewPerson() {
  fireEvent.change(screen.getByLabelText(/^nom/i), { target: { value: 'DUPONT' } });
  fireEvent.change(screen.getByLabelText(/numéro \*/i), { target: { value: '3' } });
  fireEvent.change(screen.getByLabelText(/^rue/i), { target: { value: 'r1' } });
  fireEvent.change(screen.getByLabelText(/colonne \*/i), { target: { value: '5' } });
}

function submit() {
  fireEvent.click(screen.getByRole('button', { name: 'ENREGISTRER' }));
}

beforeEach(() => {
  // Fige « aujourd'hui » pour les messages de statut (Date uniquement :
  // les minuteries restent réelles).
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2027, 2, 15, 10, 0, 0)); // 15/03/2027
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('PersonForm — réexpédition programmée', () => {
  it('les champs de dates n’apparaissent que si Réexpédition est cochée', () => {
    render(<PersonForm rues={rues} onSubmit={() => {}} onCancel={() => {}} />);
    expect(screen.queryByLabelText(DEBUT)).toBeNull();
    expect(screen.queryByLabelText(FIN)).toBeNull();

    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    expect(dateInput(DEBUT).type).toBe('date'); // sélecteur natif iPhone
    expect(dateInput(FIN).type).toBe('date');
  });

  it('affiche JJ/MM/AAAA tant qu’aucune date n’est choisie, puis la date au format français', () => {
    render(<PersonForm rues={rues} onSubmit={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    expect(screen.getAllByText('JJ/MM/AAAA')).toHaveLength(2);

    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-01-01' } });
    expect(screen.getByText('01/01/2027')).not.toBeNull();
    expect(screen.getAllByText('JJ/MM/AAAA')).toHaveLength(1);
  });

  it('nouvelle fiche : enregistre la période (ISO)', () => {
    const onSubmit = vi.fn();
    render(<PersonForm rues={rues} onSubmit={onSubmit} onCancel={() => {}} />);
    fillNewPerson();
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-01-01' } });
    fireEvent.change(dateInput(FIN), { target: { value: '2027-06-30' } });
    submit();

    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
    });
  });

  it('cochée sans dates : réexpédition permanente (dates null)', () => {
    const onSubmit = vi.fn();
    render(<PersonForm rues={rues} onSubmit={onSubmit} onCancel={() => {}} />);
    fillNewPerson();
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    expect(screen.getByText(/sans dates, l’alerte est affichée en permanence/i)).not.toBeNull();
    submit();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: null,
      reexpeditionFin: null,
    });
  });

  it('refuse une date de fin antérieure à la date de début', () => {
    const onSubmit = vi.fn();
    render(<PersonForm rues={rues} onSubmit={onSubmit} onCancel={() => {}} />);
    fillNewPerson();
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-06-30' } });
    fireEvent.change(dateInput(FIN), { target: { value: '2027-06-01' } });
    submit();

    expect(onSubmit).not.toHaveBeenCalled();
    expect(
      screen.getByText('La date de fin ne peut pas être antérieure à la date de début.'),
    ).not.toBeNull();
  });

  it('refuse une seule date renseignée', () => {
    const onSubmit = vi.fn();
    render(<PersonForm rues={rues} onSubmit={onSubmit} onCancel={() => {}} />);
    fillNewPerson();
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-01-01' } });
    submit();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(screen.getByText(/indiquez aussi la date de fin/i)).not.toBeNull();
  });

  it('accepte une réexpédition d’une seule journée', () => {
    const onSubmit = vi.fn();
    render(<PersonForm rues={rues} onSubmit={onSubmit} onCancel={() => {}} />);
    fillNewPerson();
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-03-15' } });
    fireEvent.change(dateInput(FIN), { target: { value: '2027-03-15' } });
    submit();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpeditionDebut: '2027-03-15',
      reexpeditionFin: '2027-03-15',
    });
  });

  it('modification : affiche les dates enregistrées et le statut (période expirée)', () => {
    render(
      <PersonForm
        initial={existingPerson({
          reexpedition: true,
          reexpeditionDebut: '2026-01-01',
          reexpeditionFin: '2026-06-30',
        })}
        rues={rues}
        onSubmit={() => {}}
        onCancel={() => {}}
      />,
    );
    expect(dateInput(DEBUT).value).toBe('2026-01-01');
    expect(dateInput(FIN).value).toBe('2026-06-30');
    expect(screen.getByText('01/01/2026')).not.toBeNull();
    expect(screen.getByText('30/06/2026')).not.toBeNull();
    expect(screen.getByText(/terminée le 30\/06\/2026/i)).not.toBeNull();
  });

  it('statut « programmée » pour une période future, « active » pour une période en cours', () => {
    render(<PersonForm rues={rues} onSubmit={() => {}} onCancel={() => {}} />);
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-04-01' } });
    fireEvent.change(dateInput(FIN), { target: { value: '2027-04-30' } });
    expect(screen.getByText(/programmée : alerte à partir du 01\/04\/2027/i)).not.toBeNull();

    fireEvent.change(dateInput(DEBUT), { target: { value: '2027-03-15' } });
    expect(screen.getByText(/alerte active aujourd’hui/i)).not.toBeNull();
  });

  it('modification d’une période expirée sans toucher aux dates : dates conservées', () => {
    const onSubmit = vi.fn();
    render(
      <PersonForm
        initial={existingPerson({
          reexpedition: true,
          reexpeditionDebut: '2026-01-01',
          reexpeditionFin: '2026-06-30',
        })}
        rues={rues}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    fireEvent.change(screen.getByLabelText(/^remarque/i), { target: { value: 'Nouvelle note' } });
    submit();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: '2026-01-01',
      reexpeditionFin: '2026-06-30',
      remarque: 'Nouvelle note',
    });
  });

  it('décocher Réexpédition ne supprime pas les dates', () => {
    const onSubmit = vi.fn();
    render(
      <PersonForm
        initial={existingPerson({
          reexpedition: true,
          reexpeditionDebut: '2027-01-01',
          reexpeditionFin: '2027-06-30',
        })}
        rues={rues}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    fireEvent.click(screen.getByLabelText(/^réexpédition$/i));
    expect(screen.queryByLabelText(DEBUT)).toBeNull();
    submit();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpedition: false,
      reexpeditionDebut: '2027-01-01',
      reexpeditionFin: '2027-06-30',
    });
  });

  it('« Effacer les dates » repasse en réexpédition permanente', () => {
    const onSubmit = vi.fn();
    render(
      <PersonForm
        initial={existingPerson({
          reexpedition: true,
          reexpeditionDebut: '2027-01-01',
          reexpeditionFin: '2027-06-30',
        })}
        rues={rues}
        onSubmit={onSubmit}
        onCancel={() => {}}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Effacer les dates' }));
    expect(dateInput(DEBUT).value).toBe('');
    expect(screen.queryByRole('button', { name: 'Effacer les dates' })).toBeNull();
    submit();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: null,
      reexpeditionFin: null,
    });
  });

  it('ancienne fiche en réexpédition sans dates : champs vides, enregistrement inchangé', () => {
    const onSubmit = vi.fn();
    const legacy = existingPerson({ reexpedition: true });
    delete (legacy as Partial<Person>).reexpeditionDebut;
    delete (legacy as Partial<Person>).reexpeditionFin;
    render(<PersonForm initial={legacy} rues={rues} onSubmit={onSubmit} onCancel={() => {}} />);
    expect(dateInput(DEBUT).value).toBe('');
    expect(dateInput(FIN).value).toBe('');
    submit();
    expect(onSubmit.mock.calls[0][0]).toMatchObject({
      reexpedition: true,
      reexpeditionDebut: null,
      reexpeditionFin: null,
    });
  });
});
