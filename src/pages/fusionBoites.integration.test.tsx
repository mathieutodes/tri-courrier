// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { personneBrute, reinitialiserIndexedDB, seedPersonV3, tourneePrincipale } from '../db/testSupport';
import { getPersons, setTourneeActiveId } from '../db/database';
import { __resetBoitesForTests, enregistrerBoite, lireBoites, nouvelleBoite } from '../db/boiteStore';
import { __resetPersonStoreForTests } from '../db/personStore';
import { __resetRueStoreForTests } from '../db/rueStore';
import { __resetTourneeStoreForTests } from '../db/tourneeStore';
import { __resetControleurForTests, demarrerSynchronisation } from '../sync/controleur';
import { boitesDeLAdresse, cleAdresse, reprendreOperationBoites } from '../services/controle';
import { preparerExport } from '../services/exportListes';
import { analyserSauvegarde, genererSauvegardeComplete } from '../services/sauvegardeComplete';
import type { Boite } from '../types/boite';
import ControleAdressePage from './ControleAdressePage';

/** Fusion et détachement de boîtes, écran et base locale réels (données FICTIVES, hors connexion). */

const ADR = '70 Avenue Fictive';
const CLE = cleAdresse(ADR);
let T = '';

beforeEach(async () => {
  localStorage.clear();
  reinitialiserIndexedDB();
  __resetBoitesForTests();
  __resetPersonStoreForTests();
  __resetRueStoreForTests();
  __resetTourneeStoreForTests();
  __resetControleurForTests();
  T = await tourneePrincipale();
  await setTourneeActiveId(T);
  await demarrerSynchronisation({ config: { mode: 'local' } as never });
});
afterEach(cleanup);

const semer = (id: string, nom: string, extra: Record<string, unknown> = {}) =>
  seedPersonV3(T, { ...personneBrute(id, nom, { adresse: ADR, colonne: 4, panneau: 1 }), ...extra } as never);
const fiches = async () => Object.fromEntries((await getPersons(T)).map((p) => [p.id, p]));
const vues = async () => boitesDeLAdresse(CLE, await getPersons(T), await lireBoites(T));
const bouton = (name: string | RegExp) => screen.getByRole('button', { name });

async function choisirFusion(a: RegExp, b: RegExp) {
  fireEvent.click(await screen.findByRole('button', { name: a }));
  fireEvent.click(bouton('FUSIONNER AVEC'));
  expect(screen.getByText('Sélectionnez la boîte avec laquelle fusionner')).toBeTruthy();
  expect(bouton(a).className).toContain('is-fusion');
  fireEvent.click(bouton(b));
}

describe('FUSIONNER AVEC', () => {
  it('deux boîtes individuelles, même emplacement : aperçu, aucune question, une seule case, fiches intactes', async () => {
    await semer('p1', 'EXEMPLE', { remarque: 'Au fond', reexpedition: true });
    await semer('p2', 'EXEMPLE FERMETURES');
    const avant = await fiches();
    render(<ControleAdressePage cle={CLE} />);
    // Annulation possible à tout moment.
    await choisirFusion(/EXEMPLE FERMETURES/, /EXEMPLE FERMETURES/);
    expect(screen.queryByText('Sélectionnez la boîte avec laquelle fusionner')).toBeNull();

    await choisirFusion(/EXEMPLE FERMETURES/, /EXEMPLE(?! FERMETURES)/);
    const apercu = within(screen.getByRole('list', { name: 'Occupants après la fusion' }));
    expect(apercu.getAllByRole('listitem').map((x) => x.textContent)).toEqual(['EXEMPLE', 'EXEMPLE FERMETURES']);
    expect(screen.queryByText('Quel emplacement conserver ?')).toBeNull();
    expect(await lireBoites(T)).toEqual([]); // rien avant la confirmation
    fireEvent.click(bouton('FUSIONNER'));

    await screen.findByText(/0 \/ 1 boîte/);
    const apres = await fiches();
    const [boite] = await lireBoites(T);
    for (const id of ['p1', 'p2']) expect(apres[id]).toEqual({ ...avant[id], boiteId: boite.id });
    expect(localStorage.length).toBe(0);
  });

  it('boîtes à plusieurs occupants et emplacements différents : choix obligatoire, boîte redondante retirée, à vérifier', async () => {
    const x = await enregistrerBoite(nouvelleBoite(T, { adresse: ADR, panneau: 1, colonne: 4, etat: 'confirme', signature: 's', nbAjoutes: 1 }));
    const y = await enregistrerBoite(nouvelleBoite(T, { adresse: ADR, panneau: 2, logement: 'B7', etat: 'confirme', signature: 's', nbAjoutes: 2 }));
    for (const [id, nom] of [['a1', 'ALPHA'], ['a2', 'BRAVO'], ['a3', 'CHARLIE']]) await semer(id, nom, { boiteId: x.id });
    for (const [id, nom] of [['b1', 'DELTA'], ['b2', 'ECHO']]) await semer(id, nom, { boiteId: y.id, colonne: null, panneau: 2, logement: 'B7' });
    const exporter = async () =>
      preparerExport('T', 'toutes', await getPersons(T), await lireBoites(T), []).adresses.map((a) => a.lignes.map((l) => l.nom));
    const ordre = await exporter();
    render(<ControleAdressePage cle={CLE} />);
    await choisirFusion(/ALPHA/, /DELTA/);
    expect((bouton('FUSIONNER') as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByLabelText('Panneau 1 · Colonne 4'));
    fireEvent.click(bouton('FUSIONNER'));
    await screen.findByText(/0 \/ 1 boîte/);

    const boites = await lireBoites(T);
    expect(boites).toHaveLength(1);
    expect(boites[0]).toMatchObject({ id: y.id, panneau: 1, colonne: 4, logement: null, etat: 'a-verifier', nbAjoutes: 3 });
    const tous = Object.values(await fiches());
    expect(tous).toHaveLength(5);
    for (const p of tous) expect(p).toMatchObject({ boiteId: y.id, panneau: 1, colonne: 4, logement: null });
    // Exports : une ligne par destinataire, tri alphabétique inchangé.
    expect(await exporter()).toEqual(ordre);
    expect(ordre).toEqual([['ALPHA', 'BRAVO', 'CHARLIE', 'DELTA', 'ECHO']]);
    const s = analyserSauvegarde((await genererSauvegardeComplete()).json);
    expect(s.ok).toBe(true);
    expect(s.donnees?.boites?.map((b) => b.id)).toEqual([y.id]);
    expect(s.donnees?.destinataires.every((p) => p.boiteId === y.id)).toBe(true);
  });

  it('ÉDITER → Détacher : même fiche dans une boîte distincte, les autres restent', async () => {
    const x = await enregistrerBoite(nouvelleBoite(T, { adresse: ADR, panneau: 1, colonne: 4 }));
    await semer('a1', 'ALPHA', { boiteId: x.id, remarque: 'Gardée' });
    await semer('a2', 'BRAVO', { boiteId: x.id });
    render(<ControleAdressePage cle={CLE} />);
    fireEvent.click(await screen.findByRole('button', { name: /ALPHA/ }));
    fireEvent.click(bouton('ÉDITER'));
    fireEvent.click(bouton('Détacher ALPHA'));
    fireEvent.change(screen.getByLabelText('Colonne'), { target: { value: '9' } });
    fireEvent.click(bouton('DÉTACHER'));
    await screen.findByText(/0 \/ 2 boîtes/);
    const f = await fiches();
    expect(Object.keys(f)).toHaveLength(2);
    expect(f.a1).toMatchObject({ nom: 'ALPHA', remarque: 'Gardée', colonne: 9 });
    expect(f.a1.boiteId).not.toBe(x.id);
    expect(f.a2).toMatchObject({ boiteId: x.id, colonne: 4 });
    await waitFor(async () => expect((await vues()).map((v) => v.occupants.length)).toEqual([1, 1]));
  });

  it('application fermée entre les deux écritures : fusion terminée au démarrage, une seule fois', async () => {
    const x = await enregistrerBoite(nouvelleBoite(T, { adresse: ADR, panneau: 1, colonne: 4 }));
    const y: Boite = await enregistrerBoite(nouvelleBoite(T, { adresse: ADR, panneau: 1, colonne: 5 }));
    await semer('a1', 'ALPHA', { boiteId: x.id });
    await semer('b1', 'BRAVO', { boiteId: y.id, colonne: 5 });
    const op = {
      tourneeId: T,
      deplacement: { boitesEntieres: [x.id, y.id], occupants: [], vers: { boiteId: y.id, panneau: 1, colonne: 5, logement: null } },
      ecrire: [y],
      retirer: [x.id],
    };
    localStorage.setItem('tri-courrier-fusion-en-cours', JSON.stringify(op));
    await reprendreOperationBoites();
    expect((await lireBoites(T)).map((b) => b.id)).toEqual([y.id]);
    expect(Object.values(await fiches()).map((p) => [p.boiteId, p.colonne])).toEqual([[y.id, 5], [y.id, 5]]);
    expect(localStorage.length).toBe(0);
  });

  it('ÉDITER : panneau « G » et logement conservés ; colonne facultative ; section « Emplacement non renseigné »', async () => {
    await semer('a1', 'ALPHA', { colonne: null, panneau: 2, logement: 'B7' });
    render(<ControleAdressePage cle={CLE} />);
    const ouvrir = async () => {
      fireEvent.click(await screen.findByRole('button', { name: /ALPHA/ }));
      fireEvent.click(bouton('ÉDITER'));
    };
    await ouvrir();
    fireEvent.change(screen.getByLabelText('Prénom'), { target: { value: 'Zoé' } });
    fireEvent.click(bouton('ENREGISTRER'));
    await waitFor(async () => expect((await fiches()).a1).toMatchObject({ prenom: 'Zoé', colonne: null, panneau: 2, logement: 'B7' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await ouvrir();
    fireEvent.change(screen.getByLabelText('Panneau'), { target: { value: 'G1' } });
    fireEvent.click(bouton('ENREGISTRER'));
    await waitFor(async () => expect((await fiches()).a1).toMatchObject({ colonne: null, panneau: 'G1', logement: 'B7' }));
    await waitFor(async () => expect((await lireBoites(T))[0]).toMatchObject({ colonne: null, panneau: 'G1', logement: 'B7', etat: 'modifie' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await ouvrir();
    for (const champ of ['Panneau', 'Logement']) fireEvent.change(screen.getByLabelText(champ), { target: { value: '' } });
    fireEvent.click(bouton('ENREGISTRER'));
    await waitFor(async () => expect((await fiches()).a1).toMatchObject({ colonne: null, panneau: null, logement: null }));
    expect(await screen.findByRole('heading', { name: 'Emplacement non renseigné' })).not.toBeNull();
  });
});
