// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EtatControleur } from '../sync/controleur';
import type { EtatTournees } from '../db/tourneeStore';

/** Écrans de synchronisation (contrôleur et tournées simulés). Données fictives. */

let mockEtat: EtatControleur;
let mockTournees: EtatTournees;
const mocks = vi.hoisted(() => ({
  validerCode: vi.fn(),
  reporterAcces: vi.fn(),
  demanderCode: vi.fn(),
  synchroniserMaintenant: vi.fn(async () => {}),
  apercuPartage: vi.fn(),
  partagerTournees: vi.fn(async () => {}),
  historiqueConflits: vi.fn(async () => []),
  confirmerSuppressions: vi.fn(async () => {}),
  annulerSuppressions: vi.fn(async () => 3),
  traiterConflit: vi.fn(async () => {}),
  reessayer: vi.fn(async () => {}),
}));

vi.mock('../sync/controleur', () => ({ ...mocks, useEtatControleur: () => mockEtat }));
vi.mock('../db/tourneeStore', () => ({
  useTourneesState: () => mockTournees,
  renommerTournee: vi.fn(),
  chargerTournees: vi.fn(async () => {}),
  getTourneeActiveSnapshot: () => 'T1',
  resoudreTourneeActive: vi.fn(async () => 'T1'),
  participerAuChangementDeTournee: () => () => {},
}));

import PorteAcces from './PorteAcces';
import IndicateurSync from './IndicateurSync';
import PartageTournees from './PartageTournees';
import AnomaliesSync from './AnomaliesSync';

const SYNC = { statut: 'synchronise' as const, enAttente: 0, derniereSynchro: '2027-03-05T09:07:00.000Z', erreur: null, conflitsNonLus: 0, confirmations: {} };

beforeEach(() => {
  mockEtat = { mode: 'supabase', pret: true, acces: 'autorise', reporte: false, relie: true, tourneesNonPartagees: [], sync: { ...SYNC } };
  mockTournees = { tournees: [{ id: 'T1', nom: 'Tournée 21', creeLe: '' }], activeId: 'T1', statut: 'pret', erreur: null };
  Object.values(mocks).forEach((m) => m.mockClear());
});

afterEach(() => cleanup());

const Appli = () => (
  <PorteAcces>
    <p>APPLICATION</p>
  </PorteAcces>
);

describe('Porte d’accès commun', () => {
  it('mode local : jamais d’écran de code', () => {
    mockEtat = { ...mockEtat, mode: 'local', acces: 'requis' };
    render(<Appli />);
    expect(screen.getByText('APPLICATION')).not.toBeNull();
  });

  it('accès autorisé : application directement', () => {
    render(<Appli />);
    expect(screen.getByText('APPLICATION')).not.toBeNull();
  });

  it('code requis : écran minimal (titre, code, valider), aucun nom ni e-mail ; continuer en local possible', () => {
    mockEtat = { ...mockEtat, acces: 'requis' };
    render(<Appli />);
    expect(screen.getByText('TRI COURRIER')).not.toBeNull();
    expect(screen.getByLabelText('Code commun')).not.toBeNull();
    expect(screen.queryAllByRole('textbox')).toHaveLength(0); // champ masqué (mot de passe), aucun autre champ
    expect(document.querySelectorAll('input')).toHaveLength(1);
    expect(screen.queryByText(/e-mail|identifiant|nom d’utilisateur/i)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Continuer sans synchronisation/ }));
    expect(mocks.reporterAcces).toHaveBeenCalled();
  });

  it('message d’erreur compréhensible renvoyé par la validation', async () => {
    mockEtat = { ...mockEtat, acces: 'requis' };
    mocks.validerCode.mockResolvedValueOnce({ ok: false, message: 'Code incorrect. Encore 4 essais.' });
    render(<Appli />);
    fireEvent.change(screen.getByLabelText('Code commun'), { target: { value: 'mauvais' } });
    fireEvent.click(screen.getByRole('button', { name: 'VALIDER' }));
    expect(await screen.findByRole('alert')).toHaveProperty('textContent', 'Code incorrect. Encore 4 essais.');
    expect(mocks.validerCode).toHaveBeenCalledWith('mauvais');
  });

  it('code renouvelé et tout est partagé : seul l’écran du code, avec message rassurant', () => {
    mockEtat = { ...mockEtat, acces: 'revoque' };
    mockTournees = { ...mockTournees, tournees: [], activeId: null, statut: 'verrouille' };
    render(<Appli />);
    expect(screen.getByText(/Le code commun a été renouvelé/)).not.toBeNull();
    expect(screen.getByText(/modifications en attente sont conservées/)).not.toBeNull();
    expect(screen.queryByRole('button', { name: /Continuer sans synchronisation/ })).toBeNull();
    expect(screen.queryByText('APPLICATION')).toBeNull();
  });

  it('« continuer sans synchronisation » choisi : application avec les tournées locales', () => {
    mockEtat = { ...mockEtat, acces: 'revoque', reporte: true };
    render(<Appli />);
    expect(screen.getByText('APPLICATION')).not.toBeNull();
  });
});

describe('Indicateur de synchronisation', () => {
  it('absent en mode local', () => {
    mockEtat = { ...mockEtat, mode: 'local' };
    render(<IndicateurSync />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['synchronise', 'autorise', 'Synchronisé'],
    ['en-cours', 'autorise', 'Synchronisation en cours'],
    ['hors-connexion', 'autorise', 'Hors connexion'],
    ['en-attente', 'autorise', 'Modifications en attente'],
    ['erreur', 'autorise', 'Erreur de synchronisation'],
    ['conflit', 'autorise', 'Conflit à vérifier'],
    ['confirmation-requise', 'autorise', 'Confirmation requise'],
    ['synchronise', 'revoque', 'Accès requis'],
  ] as const)('%s / %s : « %s »', (statut, acces, libelle) => {
    mockEtat = { ...mockEtat, acces, sync: { ...SYNC, statut } };
    render(<IndicateurSync />);
    expect(screen.getByRole('button', { name: `Synchronisation : ${libelle}` })).not.toBeNull();
  });

  it('détail : date de dernière synchronisation, modifications en attente, synchronisation manuelle', async () => {
    mockEtat = { ...mockEtat, sync: { ...SYNC, statut: 'en-attente', enAttente: 3 } };
    render(<IndicateurSync />);
    fireEvent.click(screen.getByRole('button', { name: /Synchronisation :/ }));
    const d = screen.getByRole('dialog', { name: 'Synchronisation' });
    expect(within(d).getByText(/Dernière synchronisation : 05\/03\/2027 à/)).not.toBeNull();
    expect(within(d).getByText('3 modifications en attente d’envoi.')).not.toBeNull();
    fireEvent.click(within(d).getByRole('button', { name: 'SYNCHRONISER MAINTENANT' }));
    await waitFor(() => expect(mocks.synchroniserMaintenant).toHaveBeenCalled());
  });

  it('accès requis : bouton pour saisir le code ; anomalies et partage accessibles', () => {
    mockEtat = { ...mockEtat, acces: 'revoque', sync: { ...SYNC, conflitsNonLus: 2 } };
    render(<IndicateurSync />);
    fireEvent.click(screen.getByRole('button', { name: /Synchronisation :/ }));
    fireEvent.click(screen.getByRole('button', { name: 'SAISIR LE CODE COMMUN' }));
    expect(mocks.demanderCode).toHaveBeenCalled();

    cleanup();
    mockEtat = { ...mockEtat, acces: 'autorise', tourneesNonPartagees: ['L1'], sync: { ...SYNC, conflitsNonLus: 2 } };
    render(<IndicateurSync />);
    fireEvent.click(screen.getByRole('button', { name: /Synchronisation :/ }));
    expect(screen.getByRole('button', { name: 'VOIR LES ANOMALIES (2)' })).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'PARTAGER DES TOURNÉES' }));
    expect(window.location.hash).toBe('#/database/partage');
  });
});

describe('Partage explicite', () => {
  it('choix, aperçu (références invalides, conflit de nom bloquant), confirmation', async () => {
    mockEtat = { ...mockEtat, tourneesNonPartagees: ['L1', 'L2'] };
    mockTournees = {
      ...mockTournees,
      tournees: [
        { id: 'T1', nom: 'Tournée 21', creeLe: '' },
        { id: 'L1', nom: 'Ma tournée', creeLe: '' },
        { id: 'L2', nom: 'Tournée 21', creeLe: '' },
      ],
    };
    mocks.apercuPartage.mockResolvedValueOnce([
      { tournee: { id: 'L1', nom: 'Ma tournée', creeLe: '' }, destinataires: 12, rues: 3, referencesInvalides: 2, conflitNom: false },
    ]);
    render(<PartageTournees onBack={() => {}} />);
    expect(screen.queryByText('Tournée 21', { selector: 'label span' })).not.toBeNull(); // L2 (locale)
    fireEvent.click(screen.getByLabelText('Ma tournée'));
    fireEvent.click(screen.getByRole('button', { name: 'VOIR L’APERÇU' }));
    expect(await screen.findByText(/12 destinataires, 3 rues/)).not.toBeNull();
    expect(screen.getByText(/2 fiches avec une rue introuvable/)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'PARTAGER 1 TOURNÉE' }));
    fireEvent.click(screen.getByRole('button', { name: 'PARTAGER' }));
    await waitFor(() => expect(mocks.partagerTournees).toHaveBeenCalledWith(['L1']));
    expect(await screen.findByText(/copie de sécurité a été enregistrée/)).not.toBeNull();
  });

  it('conflit de nom : partage impossible tant que non renommée', async () => {
    mockEtat = { ...mockEtat, tourneesNonPartagees: ['L2'] };
    mockTournees = { ...mockTournees, tournees: [{ id: 'L2', nom: 'Tournée 21', creeLe: '' }] };
    mocks.apercuPartage.mockResolvedValueOnce([
      { tournee: { id: 'L2', nom: 'Tournée 21', creeLe: '' }, destinataires: 1, rues: 0, referencesInvalides: 0, conflitNom: true },
    ]);
    render(<PartageTournees onBack={() => {}} />);
    fireEvent.click(screen.getByLabelText('Tournée 21'));
    fireEvent.click(screen.getByRole('button', { name: 'VOIR L’APERÇU' }));
    expect(await screen.findByText(/renommez cette tournée/)).not.toBeNull();
    expect((screen.getByRole('button', { name: 'PARTAGER 1 TOURNÉE' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Anomalies', () => {
  it('suppressions à confirmer ou à annuler ; conflit avec valeur retenue et écartée', async () => {
    mockEtat = { ...mockEtat, sync: { ...SYNC, confirmations: { T1: 25 } } };
    mocks.historiqueConflits.mockResolvedValue([
      {
        id: 'c1',
        traite: false,
        le: '2027-03-05T09:07:00.000Z',
        origine: 'serveur',
        table: 'destinataires',
        enregistrementId: 'p1',
        tourneeId: 'T1',
        type: 'meme-champ',
        groupe: 'remarque',
        valeurRetenue: { remarque: 'Version B' },
        valeurEcartee: { remarque: 'Version A' },
        message: null,
      },
    ] as never);
    render(<AnomaliesSync onBack={() => {}} />);
    expect(screen.getByText(/25 suppressions dans « Tournée 21 »/)).not.toBeNull();
    expect(await screen.findByText('Conflit de modification')).not.toBeNull();
    expect(screen.getByText('Remarque : Version B')).not.toBeNull();
    expect(screen.getByText('Remarque : Version A')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ANNULER ET RÉTABLIR LES FICHES' }));
    await waitFor(() => expect(mocks.annulerSuppressions).toHaveBeenCalledWith('T1'));
    fireEvent.click(screen.getByRole('button', { name: 'Garder' }));
    await waitFor(() => expect(mocks.traiterConflit).toHaveBeenCalledWith('c1'));
  });
});
