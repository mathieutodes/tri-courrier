// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { EtatControleur } from '../sync/controleur';
import type { EtatTournees } from '../db/tourneeStore';

/** Écrans de synchronisation et d'administration (contrôleur et tournées simulés). Données fictives. */

let mockEtat: EtatControleur;
let mockTournees: EtatTournees;
const mocks = vi.hoisted(() => ({
  synchroniserMaintenant: vi.fn(async () => {}),
  apercuEnvoi: vi.fn(),
  envoyerDonneesTelephone: vi.fn(async () => {}),
  anomaliesClassees: vi.fn(async () => []),
  supprimerAnomalies: vi.fn(async (ids: string[]) => ids.length),
  confirmerSuppressions: vi.fn(async () => {}),
  annulerSuppressions: vi.fn(async () => 3),
  traiterConflit: vi.fn(async () => {}),
  reessayer: vi.fn(async () => {}),
  ouvrirSessionAdmin: vi.fn(async () => ({ ok: true })),
  initialiserMotDePasseLocal: vi.fn(() => ({ ok: true })),
  fermerSessionAdmin: vi.fn(async () => {}),
  creerLienInscription: vi.fn(async () => ({ lien: 'http://localhost/#/inscription/jeton-fictif', expire_le: '2027-03-05T09:22:00.000Z' })),
  listerAppareils: vi.fn(async () => [
    { user_id: 'u1', libelle: 'Téléphone 1', autorise_le: '', dernier_acces: '2027-03-05T09:07:00.000Z', admin: true, revoque: false, actuel: true },
    { user_id: 'u2', libelle: 'Téléphone 2', autorise_le: '', dernier_acces: '2027-03-05T09:07:00.000Z', admin: false, revoque: false, actuel: false },
  ]),
  alertesActivite: vi.fn(async () => [] as { user_id: string; libelle: string | null; nombre: number }[]),
  affecterTournee: vi.fn(async () => {}),
  definirRoleTelephone: vi.fn(async () => {}),
  estTelechargee: vi.fn(
    (e: { tourneesTelechargees: string[] | null }, id: string | null | undefined) =>
      e.tourneesTelechargees === null || (!!id && e.tourneesTelechargees.includes(id)),
  ),
  preparerInscription: vi.fn(async () => ({ role: 'facteur', tournees: [{ id: 'T1', nom: 'Tournée 21' }] })),
  appliquerSaisieEcartee: vi.fn(async () => {}),
  revoquerAppareil: vi.fn(async () => {}),
  revoquerTousLesAutres: vi.fn(async () => {}),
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

import { ErreurServeur } from '../sync/contrats';
import IndicateurSync from './IndicateurSync';
import EnvoiDonneesTelephone from './EnvoiDonneesTelephone';
import AnomaliesSync from './AnomaliesSync';
import PorteAdmin from './PorteAdmin';
import TelephonesAdmin from './TelephonesAdmin';
import EcranVerrouille from './EcranVerrouille';
import TourneeSelector from './TourneeSelector';

const SYNC = { statut: 'synchronise' as const, enAttente: 0, derniereSynchro: '2027-03-05T09:07:00.000Z', erreur: null, conflitsNonLus: 0, confirmations: {}, horsTournee: 0, transmises: 0 };

beforeEach(() => {
  mockEtat = {
    mode: 'supabase',
    pret: true,
    acces: 'inscrit',
    admin: { actif: false, jusqua: null },
    motDePasseLocalAInitialiser: false,
    relie: true,
    donneesNonEnvoyees: [],
    messageInscription: null,
    lienRecu: null,
    tourneeFixe: null,
    choixTourneeRequis: false,
    rouleur: false,
    tourneesTelechargees: null,
    sync: { ...SYNC },
  };
  mockTournees = { tournees: [{ id: 'T1', nom: 'Tournée 21', creeLe: '' }], activeId: 'T1', statut: 'pret', erreur: null };
  Object.values(mocks).forEach((m) => m.mockClear());
});

afterEach(() => cleanup());

describe('Porte ADMIN', () => {
  it('mode serveur : mot de passe vérifié par le serveur ; message d’erreur compréhensible', async () => {
    mocks.ouvrirSessionAdmin.mockResolvedValueOnce({ ok: false, message: 'Mot de passe incorrect.' } as never);
    render(<PorteAdmin />);
    expect(screen.getByText(/vérifié par le serveur/)).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: 'mauvais' } });
    fireEvent.click(screen.getByRole('button', { name: 'OUVRIR LA SESSION ADMIN' }));
    expect(await screen.findByText('Mot de passe incorrect.')).not.toBeNull();
    expect(mocks.ouvrirSessionAdmin).toHaveBeenCalledWith('mauvais');
  });

  it('mode local, première ouverture : création du mot de passe (saisie confirmée)', async () => {
    mockEtat = { ...mockEtat, mode: 'local', motDePasseLocalAInitialiser: true };
    render(<PorteAdmin />);
    expect(screen.getByText(/Vos données ne sont pas modifiées/)).not.toBeNull();
    fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: 'mot-de-passe-local' } });
    fireEvent.change(screen.getByLabelText('Confirmer le mot de passe'), { target: { value: 'mot-de-passe-local' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER LE MOT DE PASSE' }));
    await waitFor(() => expect(mocks.initialiserMotDePasseLocal).toHaveBeenCalledWith('mot-de-passe-local', 'mot-de-passe-local'));
  });
});

describe('Écran d’explication (téléphone non inscrit ou retiré)', () => {
  it('aucune saisie pour le facteur, données conservées', () => {
    mockEtat = { ...mockEtat, acces: 'revoque' };
    render(<EcranVerrouille />);
    expect(screen.getByText(/Vos données et vos modifications en attente sont conservées/)).not.toBeNull();
    // Seule saisie possible : coller le lien d'inscription (iPhone).
    expect(screen.getAllByRole('textbox').map((x) => x.getAttribute('aria-label'))).toEqual(['Lien d’inscription']);
  });
});

describe('Téléphones et alertes (ADMIN)', () => {
  it('lien d’inscription individuel, liste, alerte d’activité, retrait d’accès confirmé', async () => {
    mocks.alertesActivite.mockResolvedValueOnce([{ user_id: 'u2', libelle: 'Téléphone 2', nombre: 250 }]);
    render(<TelephonesAdmin onBack={() => {}} />);
    expect(await screen.findByText(/Téléphone 2 : 250 modifications/)).not.toBeNull();
    expect(screen.getByText('Téléphone 1 (ce téléphone)')).not.toBeNull();

    fireEvent.change(screen.getByLabelText('Nom du téléphone'), { target: { value: 'Téléphone 3' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER UN LIEN D’INSCRIPTION' }));
    await waitFor(() => expect(mocks.creerLienInscription).toHaveBeenCalledWith('Téléphone 3', 'facteur'));
    expect(((await screen.findByLabelText('Lien d’inscription')) as HTMLInputElement).value).toContain('#/inscription/');

    fireEvent.click(screen.getByRole('button', { name: 'Retirer l’accès' }));
    fireEvent.click(screen.getByRole('button', { name: 'RETIRER L’ACCÈS' }));
    await waitFor(() => expect(mocks.revoquerAppareil).toHaveBeenCalledWith('u2'));
    // Confirmation, et liste à jour sans attendre.
    expect((await screen.findAllByText(/^Accès retiré : « Téléphone 2 »/)).length).toBeGreaterThan(0);
    await waitFor(() => expect(mocks.listerAppareils.mock.calls.length).toBeGreaterThan(1));
  });

  it('mode local : explication, aucun appel serveur', () => {
    mockEtat = { ...mockEtat, mode: 'local' };
    render(<TelephonesAdmin onBack={() => {}} />);
    expect(screen.getByText(/Aucun serveur n’est configuré/)).not.toBeNull();
    expect(mocks.listerAppareils).not.toHaveBeenCalled();
  });
});

describe('Indicateur de synchronisation', () => {
  it('absent en mode local', () => {
    mockEtat = { ...mockEtat, mode: 'local' };
    render(<IndicateurSync />);
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    ['synchronise', 'inscrit', 'Synchronisé'],
    ['en-cours', 'inscrit', 'Synchronisation en cours'],
    ['hors-connexion', 'inscrit', 'Hors connexion'],
    ['en-attente', 'inscrit', 'Modifications en attente'],
    ['erreur', 'inscrit', 'Erreur de synchronisation'],
    ['conflit', 'inscrit', 'Conflit à vérifier'],
    ['confirmation-requise', 'inscrit', 'Confirmation requise'],
    ['synchronise', 'revoque', 'Téléphone non inscrit'],
    ['synchronise', 'non-inscrit', 'Téléphone non inscrit'],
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

  it('téléphone non inscrit : aucune saisie demandée ; anomalies renvoyées vers ADMIN, aucun partage', () => {
    mockEtat = { ...mockEtat, acces: 'revoque' };
    render(<IndicateurSync />);
    fireEvent.click(screen.getByRole('button', { name: /Synchronisation :/ }));
    expect(screen.getByText(/demandez un lien d’inscription/)).not.toBeNull();
    // Seule saisie possible : coller le lien d'inscription (iPhone).
    expect(screen.getAllByRole('textbox').map((x) => x.getAttribute('aria-label'))).toEqual(['Lien d’inscription']);
    expect(screen.queryByRole('button', { name: 'SYNCHRONISER MAINTENANT' })).toBeNull();

    cleanup();
    mockEtat = { ...mockEtat, acces: 'inscrit', donneesNonEnvoyees: ['L1'], sync: { ...SYNC, conflitsNonLus: 2 } };
    render(<IndicateurSync />);
    fireEvent.click(screen.getByRole('button', { name: /Synchronisation :/ }));
    expect(screen.queryByRole('button', { name: /PARTAGER/ })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ANOMALIES (ADMIN) (2)' }));
    expect(window.location.hash).toBe('#/admin/anomalies');
  });
});

describe('Outil de migration : envoyer les données de ce téléphone (ADMIN)', () => {
  it('choix, aperçu (références invalides, conflit de nom bloquant), confirmation', async () => {
    mockEtat = { ...mockEtat, donneesNonEnvoyees: ['L1', 'L2'] };
    mockTournees = {
      ...mockTournees,
      tournees: [
        { id: 'T1', nom: 'Tournée 21', creeLe: '' },
        { id: 'L1', nom: 'Ma tournée', creeLe: '' },
        { id: 'L2', nom: 'Tournée 21', creeLe: '' },
      ],
    };
    mocks.apercuEnvoi.mockResolvedValueOnce([
      { tournee: { id: 'L1', nom: 'Ma tournée', creeLe: '' }, destinataires: 12, rues: 3, referencesInvalides: 2, conflitNom: false },
    ]);
    render(<EnvoiDonneesTelephone onBack={() => {}} />);
    expect(screen.queryByText('Tournée 21', { selector: 'label span' })).not.toBeNull(); // L2 (locale)
    fireEvent.click(screen.getByLabelText('Ma tournée'));
    fireEvent.click(screen.getByRole('button', { name: 'VOIR L’APERÇU' }));
    expect(await screen.findByText(/12 destinataires, 3 rues/)).not.toBeNull();
    expect(screen.getByText(/2 fiches avec une rue introuvable/)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ENVOYER 1 TOURNÉE' }));
    expect(screen.getByText(/copie de sécurité vérifiée/)).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ENVOYER' }));
    await waitFor(() => expect(mocks.envoyerDonneesTelephone).toHaveBeenCalledWith(['L1']));
    expect(await screen.findByText(/copie de sécurité a été enregistrée/)).not.toBeNull();
  });

  it('conflit de nom : envoi impossible tant que non renommée', async () => {
    mockEtat = { ...mockEtat, donneesNonEnvoyees: ['L2'] };
    mockTournees = { ...mockTournees, tournees: [{ id: 'L2', nom: 'Tournée 21', creeLe: '' }] };
    mocks.apercuEnvoi.mockResolvedValueOnce([
      { tournee: { id: 'L2', nom: 'Tournée 21', creeLe: '' }, destinataires: 1, rues: 0, referencesInvalides: 0, conflitNom: true },
    ]);
    render(<EnvoiDonneesTelephone onBack={() => {}} />);
    fireEvent.click(screen.getByLabelText('Tournée 21'));
    fireEvent.click(screen.getByRole('button', { name: 'VOIR L’APERÇU' }));
    expect(await screen.findByText(/renommez cette tournée/)).not.toBeNull();
    expect((screen.getByRole('button', { name: 'ENVOYER 1 TOURNÉE' }) as HTMLButtonElement).disabled).toBe(true);
  });
});

describe('Anomalies', () => {
  it('suppressions à confirmer ou à annuler ; conflit avec valeur retenue et écartée', async () => {
    mockEtat = { ...mockEtat, sync: { ...SYNC, confirmations: { T1: 25 } } };
    mocks.anomaliesClassees.mockResolvedValue([
      {
        situation: 'non-synchronisee',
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

  it('sélection, suppression en masse confirmée, avertissement de perte', async () => {
    const a = (id: string, situation: string, traite = false) => ({
      id, situation, traite, le: '2027-03-05T09:07:00.000Z', origine: 'serveur', table: 'destinataires', enregistrementId: id,
      tourneeId: 'T1', type: 'refus', groupe: null, valeurRetenue: null,
      valeurEcartee: { op_id: 'o', type: 'creer', valeurs: { nom: `FICTIF ${id}` } }, message: 'tournee-introuvable-ou-supprimee',
    });
    mocks.anomaliesClassees.mockResolvedValue([a('a', 'resolue'), a('b', 'obsolete'), a('c', 'non-synchronisee'), a('d', 'resolue', true)] as never);
    render(<AnomaliesSync onBack={() => {}} />);
    expect(await screen.findByText('3 anomalies à traiter')).not.toBeNull();
    expect(screen.getByText('Nom : FICTIF a')).not.toBeNull();
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect((screen.getByRole('button', { name: 'SUPPRIMER LA SÉLECTION' }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(screen.getAllByRole('checkbox')[2]); // a (ordre : plus récente en premier)
    fireEvent.click(screen.getByRole('button', { name: 'SUPPRIMER LA SÉLECTION (1)' }));
    expect(screen.getByText('Supprimer 1 anomalie ?')).not.toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'ANNULER' }));
    expect(mocks.supprimerAnomalies).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'TOUT SÉLECTIONNER' }));
    fireEvent.click(screen.getByRole('button', { name: 'SUPPRIMER LA SÉLECTION (3)' }));
    expect(screen.getByRole('alert').textContent).toContain('ATTENTION : 1 contient');
    fireEvent.click(screen.getByRole('button', { name: 'GARDER LES NON SYNCHRONISÉES' }));
    await waitFor(() => expect(mocks.supprimerAnomalies).toHaveBeenCalledWith(['b', 'a']));

    await waitFor(() => expect((screen.getByRole('button', { name: 'VIDER LES ANOMALIES' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(screen.getByRole('button', { name: 'VIDER LES ANOMALIES' }));
    fireEvent.click(screen.getByRole('button', { name: 'SUPPRIMER LES 4' }));
    await waitFor(() => expect(mocks.supprimerAnomalies).toHaveBeenLastCalledWith(['c', 'b', 'a', 'd']));
  });
});

describe('Tournée du téléphone', () => {
  it('facteur : affichage fixe, aucun sélecteur ; sinon sélecteur inchangé', () => {
    const { unmount } = render(<TourneeSelector />);
    expect(screen.getByRole('combobox')).not.toBeNull();
    unmount();
    mockEtat = { ...mockEtat, tourneeFixe: 'T1' };
    render(<TourneeSelector />);
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.getByText('Tournée 21')).not.toBeNull();
  });

  it('ADMIN → Téléphones : tournée, statut, dernière activité, réaffectation', async () => {
    mockTournees = { ...mockTournees, tournees: [{ id: 'T1', nom: 'Tournée 21', creeLe: '' }, { id: 'T2', nom: 'Tournée 22', creeLe: '' }] };
    render(<TelephonesAdmin onBack={() => {}} />);
    await screen.findByText('Téléphone 2');
    expect(screen.getAllByText('Tournée : non choisie')).toHaveLength(2);
    expect(screen.getByText('Statut : En attente de tournée')).not.toBeNull();
    expect(screen.getAllByText(/Dernière activité : 05\/03\/2027/)).toHaveLength(2);
    fireEvent.click(screen.getAllByText('CHANGER DE TOURNÉE')[1]);
    fireEvent.change(screen.getByLabelText('Nouvelle tournée'), { target: { value: 'T2' } });
    fireEvent.click(screen.getAllByText('CHANGER DE TOURNÉE').at(-1)!);
    await waitFor(() => expect(mocks.affecterTournee).toHaveBeenCalledWith('u2', 'T2'));
  });
});

describe('Rôle ROULEUR', () => {
  it('sélecteur libre pour le rouleur ; tournée pas encore téléchargée signalée', () => {
    mockEtat = { ...mockEtat, rouleur: true, tourneesTelechargees: ['T1'] };
    mockTournees = { ...mockTournees, tournees: [{ id: 'T1', nom: 'Tournée 21', creeLe: '' }, { id: 'T2', nom: 'Tournée 22', creeLe: '' }] };
    render(<TourneeSelector />);
    const options = within(screen.getByRole('combobox')).getAllByRole('option').map((o) => o.textContent);
    expect(options).toEqual(['Tournée 21', 'Tournée 22 (pas encore téléchargée)']);
  });

  it('ADMIN → Téléphones : invitation ROULEUR, rôle affiché, changements de rôle confirmés', async () => {
    mockTournees = { ...mockTournees, tournees: [{ id: 'T1', nom: 'Tournée 21', creeLe: '' }, { id: 'T2', nom: 'Tournée 22', creeLe: '' }] };
    const liste = [
      { user_id: 'u1', libelle: 'Téléphone 1', autorise_le: '', dernier_acces: '2027-03-05T09:07:00.000Z', admin: true, revoque: false, actuel: true },
      { user_id: 'u2', libelle: 'Téléphone 2', autorise_le: '', dernier_acces: '2027-03-05T09:07:00.000Z', admin: false, revoque: false, actuel: false, role: 'facteur', tournee_id: 'T1', tournee_nom: 'Tournée 21' },
      { user_id: 'u3', libelle: 'Rouleur 3', autorise_le: '', dernier_acces: '2027-03-05T09:07:00.000Z', admin: false, revoque: false, actuel: false, role: 'rouleur' },
    ] as never;
    // Liste relue après chaque action (création de lien, changement de rôle).
    for (let i = 0; i < 4; i++) mocks.listerAppareils.mockResolvedValueOnce(liste);
    render(<TelephonesAdmin onBack={() => {}} />);
    await screen.findByText('Rouleur 3');
    expect(screen.getAllByText('Rôle : FACTEUR')).toHaveLength(2);
    expect(screen.getByText('Rôle : ROULEUR')).not.toBeNull();
    expect(screen.getByText('Tournées : toutes')).not.toBeNull();
    // Le rouleur n'a pas de tournée à changer.
    expect(screen.getAllByText('CHANGER DE TOURNÉE')).toHaveLength(2);

    // Invitation : type d'accès ROULEUR.
    fireEvent.click(screen.getByRole('radio', { name: 'ROULEUR' }));
    fireEvent.change(screen.getByLabelText('Nom du téléphone'), { target: { value: 'Remplaçant' } });
    fireEvent.click(screen.getByRole('button', { name: 'CRÉER UN LIEN D’INSCRIPTION' }));
    await waitFor(() => expect(mocks.creerLienInscription).toHaveBeenCalledWith('Remplaçant', 'rouleur'));
    expect(await screen.findByText('Accès : ROULEUR (toutes les tournées)')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'FERMER' }));

    // FACTEUR -> ROULEUR : confirmation demandée, rien avant.
    fireEvent.click(screen.getAllByText('PASSER EN ROULEUR')[1]);
    expect(screen.getByText('Passer « Téléphone 2 » en ROULEUR ?')).not.toBeNull();
    expect(mocks.definirRoleTelephone).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'CONFIRMER' }));
    await waitFor(() => expect(mocks.definirRoleTelephone).toHaveBeenCalledWith('u2', 'rouleur', null));

    // ROULEUR -> FACTEUR : tournée obligatoire.
    fireEvent.click(await screen.findByText('PASSER EN FACTEUR'));
    const confirmer = screen.getByRole('button', { name: 'CONFIRMER' }) as HTMLButtonElement;
    expect(confirmer.disabled).toBe(true);
    fireEvent.change(screen.getByLabelText('Tournée du facteur'), { target: { value: 'T2' } });
    fireEvent.click(confirmer);
    await waitFor(() => expect(mocks.definirRoleTelephone).toHaveBeenLastCalledWith('u3', 'facteur', 'T2'));
  });
});

describe('Téléphones révoqués masqués', () => {
  const tel = (n: number, revoque = false) => ({
    user_id: `u${n}`, libelle: `Téléphone ${n}`, autorise_le: '', dernier_acces: '2027-03-05T09:07:00.000Z', admin: n === 1, revoque, actuel: n === 1,
  });

  it('jamais affichés, retirés aussitôt (un seul ou tous), compteur à jour, réinscription visible', async () => {
    mocks.listerAppareils.mockResolvedValueOnce([tel(1), tel(2), tel(3), tel(4), tel(5, true)]);
    const { unmount } = render(<TelephonesAdmin onBack={() => {}} />);
    expect(await screen.findByText('Téléphones inscrits (4)')).not.toBeNull();
    expect(screen.queryByText('Téléphone 5')).toBeNull();

    // Relectures en attente : la liste change dès la confirmation du serveur.
    mocks.listerAppareils.mockReturnValueOnce(new Promise(() => {})).mockReturnValueOnce(new Promise(() => {}));
    fireEvent.click(screen.getAllByRole('button', { name: 'Retirer l’accès' })[0]);
    expect(screen.getByText('Téléphones inscrits (4)')).not.toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'RETIRER L’ACCÈS' }));
    expect(await screen.findByText('Téléphones inscrits (3)')).not.toBeNull();
    expect(screen.queryByText('Téléphone 2')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'RETIRER L’ACCÈS À TOUS LES AUTRES TÉLÉPHONES' }));
    fireEvent.click(screen.getByRole('button', { name: 'RETIRER L’ACCÈS' }));
    expect(await screen.findByText('Téléphones inscrits (1)')).not.toBeNull();
    expect(screen.getByText('Téléphone 1 (ce téléphone)')).not.toBeNull();
    unmount();

    mocks.listerAppareils.mockResolvedValueOnce([tel(1), tel(2)]);
    render(<TelephonesAdmin onBack={() => {}} />);
    expect(await screen.findByText('Téléphone 2')).not.toBeNull();
  });
});

describe('Échec du retrait d’accès', () => {
  it('cause explicite affichée dans la fenêtre, qui reste ouverte', async () => {
    mocks.revoquerAppareil.mockRejectedValueOnce(new ErreurServeur('admin-requis', 'admin-requis'));
    render(<TelephonesAdmin onBack={() => {}} />);
    fireEvent.click(await screen.findByRole('button', { name: 'Retirer l’accès' }));
    fireEvent.click(screen.getByRole('button', { name: 'RETIRER L’ACCÈS' }));
    expect((await screen.findAllByText(/Session administrateur expirée/)).length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'RETIRER L’ACCÈS' })).not.toBeNull();
    expect(screen.queryByText(/^Accès retiré :/)).toBeNull();
  });
});
