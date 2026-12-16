// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';

const m = vi.hoisted(() => ({
  etat: { acces: 'non-inscrit', lienRecu: 'https://x.test/#/inscription/0a1b2c3d4e5f6071', messageInscription: null },
  inscrireAvecLienColle: vi.fn(async () => ({ ok: true, texte: '' })),
  preparerInscription: vi.fn(async () => ({ role: 'facteur', tournees: [{ id: 'T1', nom: 'Tournée 21' }, { id: 'T2', nom: 'Tournée 22' }] })),
  plateforme: vi.fn(),
  installee: vi.fn(),
}));
vi.mock('../sync/controleur', () => ({
  useEtatControleur: () => m.etat,
  inscrireAvecLienColle: m.inscrireAvecLienColle,
  preparerInscription: m.preparerInscription,
  fermerInvitationRecue: vi.fn(),
}));
vi.mock('../utils/plateforme', () => ({ plateforme: m.plateforme, estApplicationInstallee: m.installee }));

import InvitationRecue from './InvitationRecue';

function ouvrir(plateforme: string, installee: boolean) {
  m.plateforme.mockReturnValue(plateforme);
  m.installee.mockReturnValue(installee);
  render(<InvitationRecue />);
}

afterEach(() => {
  cleanup();
  m.inscrireAvecLienColle.mockClear();
  m.etat.acces = 'non-inscrit';
});

describe('Lien d’invitation ouvert', () => {
  it('iPhone, navigateur : guide iPhone, copie, aucune inscription possible ici', () => {
    ouvrir('ios', false);
    expect(screen.getByText(/Sur l’écran d’accueil/)).not.toBeNull();
    expect(screen.getByText('COPIER LE LIEN')).not.toBeNull();
    expect(screen.queryByText(/^INSCRIRE/)).toBeNull();
  });

  it('Android, navigateur : guide Android, rien n’est consommé à l’ouverture', () => {
    ouvrir('android', false);
    expect(screen.getByText(/Installer l’application/)).not.toBeNull();
    expect(screen.getByText('COPIER LE LIEN')).not.toBeNull();
    expect(m.inscrireAvecLienColle).not.toHaveBeenCalled();
  });

  it.each(['ios', 'android'])('%s, application installée : inscription après choix de la tournée puis validation seulement', async (p) => {
    ouvrir(p, true);
    expect(m.inscrireAvecLienColle).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText('INSCRIRE CE TÉLÉPHONE'));
    const select = await screen.findByLabelText('Votre tournée');
    const valider = screen.getByText('VALIDER MA TOURNÉE') as HTMLButtonElement;
    expect(valider.disabled).toBe(true); // jamais présélectionnée
    fireEvent.change(select, { target: { value: 'T2' } });
    expect(m.inscrireAvecLienColle).not.toHaveBeenCalled();
    fireEvent.click(valider);
    expect(m.inscrireAvecLienColle).toHaveBeenCalledWith(m.etat.lienRecu, 'T2');
  });

  it('téléphone déjà inscrit : invitation préservée', () => {
    m.etat.acces = 'inscrit';
    ouvrir('android', true);
    expect(screen.getByText(/déjà inscrit/)).not.toBeNull();
    expect(screen.queryByText(/^INSCRIRE/)).toBeNull();
  });
});
