// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { reinitialiserIndexedDB, tourneePrincipale } from '../db/testSupport';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests, changerTournee, chargerTournees, getEtatTournees } from '../db/tourneeStore';
import {
  __resetControleurForTests,
  demarrerSynchronisation,
  fermerSessionAdmin,
  getEtatControleur,
  inscrireAvecLienColle,
  ouvrirSessionAdmin,
  synchroniserMaintenant,
} from '../sync/controleur';
import { MOT_DE_PASSE_ADMIN_TEST, serveurDeTest } from '../sync/simulation/serveurPglite';
import { TransportPglite } from '../sync/simulation/transportPglite';
import { Telephone, uuid } from '../sync/test/simulation';
import App from '../App';

/**
 * BASE DE DONNÉES ouverte aux facteurs : vrai contrôleur, vrai SQL (PGlite),
 * vrais écrans. Le téléphone ne montre QUE sa tournée, y compris hors
 * connexion et juste après une session ADMIN. Données fictives.
 */

afterEach(() => {
  cleanup();
  window.location.hash = '';
  localStorage.clear();
  __resetControleurForTests();
});

it('facteur, hors connexion, ADMIN puis fin de session : jamais une autre tournée sans session', async () => {
  const s = await serveurDeTest();
  await s.reinitialiser();
  reinitialiserIndexedDB();
  __resetControleurForTests();
  __resetTourneeStoreForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  const admin = new Telephone(s, uuid('a'));
  await admin.reseau.ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
  await admin.sync();
  const [t1, t2] = [uuid('b'), uuid('b')];
  admin.depot.ajouterTournee(t1, 'Tournée 21');
  admin.depot.ajouterTournee(t2, 'Tournée 22');
  admin.depot.ajouter(uuid('d'), t1, { nom: 'MIEN' });
  admin.depot.ajouter(uuid('d'), t2, { nom: 'AUTRUI' });
  await admin.sync();

  await tourneePrincipale();
  const reseau = new TransportPglite(s, uuid('a'));
  await demarrerSynchronisation({ config: { mode: 'simule' }, serveur: reseau, planificateur: false, hash: '' });
  await chargerTournees();
  await inscrireAvecLienColle((await admin.reseau.creerInvitation('Fictif')).jeton, t1);
  await synchroniserMaintenant();
  await vi.waitFor(() => expect(getEtatTournees().activeId).toBe(t1));

  // Facteur, hors connexion.
  reseau.horsLigne = true;
  window.location.hash = '#/base';
  render(<App />);
  expect(await screen.findByText('MIEN')).not.toBeNull();
  expect(screen.queryByLabelText(/Changer de tournée/)).toBeNull();
  expect(screen.queryByRole('button', { name: 'Supprimer' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Paramètres' }));
  fireEvent.change(screen.getByLabelText('Mot de passe administrateur'), { target: { value: MOT_DE_PASSE_ADMIN_TEST } });
  fireEvent.click(screen.getByRole('button', { name: 'OUVRIR LA SESSION ADMIN' }));
  expect(await screen.findByText(/Connexion Internet nécessaire :/)).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'ANNULER' }));
  expect(screen.getByText('MIEN')).not.toBeNull();

  // ADMIN : toutes les tournées.
  reseau.horsLigne = false;
  await act(async () => {
    await ouvrirSessionAdmin(MOT_DE_PASSE_ADMIN_TEST);
    await synchroniserMaintenant();
  });
  await waitFor(() => expect(getEtatTournees().tournees).toHaveLength(2));
  await act(() => changerTournee(t2));
  expect(await screen.findByText('AUTRUI')).not.toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Consulter' }));
  expect(screen.getByText('AUTRUI')).not.toBeNull();

  // Fin de session hors connexion : masqué AUSSITÔT, avant même le recalcul.
  reseau.horsLigne = true;
  let vuApresFin = false;
  const observateur = new MutationObserver(() => {
    if (!getEtatControleur().admin.actif && document.body.textContent?.includes('AUTRUI')) vuApresFin = true;
  });
  observateur.observe(document.body, { childList: true, subtree: true, characterData: true });
  await act(() => fermerSessionAdmin());
  expect(screen.queryByText('AUTRUI')).toBeNull();
  expect(await screen.findByText('MIEN')).not.toBeNull();
  observateur.disconnect();
  expect(vuApresFin).toBe(false);
  expect(getEtatControleur()).toMatchObject({ tourneeFixe: t1, perimetreEnCours: false });
}, 60000);
