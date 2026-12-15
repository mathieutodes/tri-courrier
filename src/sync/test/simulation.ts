/**
 * Simulation de PLUSIEURS TÉLÉPHONES face au serveur PGlite (vrai SQL).
 * Chaque téléphone a : sa base locale (mémoire, mêmes contrôles d'intégrité
 * que l'application), son état de synchronisation persistant (survit à un
 * « redémarrage »), sa session anonyme, et un réseau dans lequel on peut
 * injecter des pannes. Données fictives uniquement.
 */
import type { DonneesCompletes } from '../../db/empreintes';
import { verifierRelations } from '../../db/integrity';
import type { Person, PersonInput } from '../../types/person';
import {
  etatInitial,
  type ChangementsLocaux,
  type DepotLocal,
  type EtatPersistant,
  type MetaSync,
} from '../contrats';
import { MoteurSync, type SeuilsSuppression } from '../moteur';
import type { ServeurPglite } from '../simulation/serveurPglite';

const clone = <T>(v: T): T => structuredClone(v);

export class DepotMemoire implements DepotLocal {
  donnees: DonneesCompletes = { tournees: [], rues: [], destinataires: [] };
  copies: { raison: string; donnees: DonneesCompletes }[] = [];
  /** Panne simulée APRÈS application (arrêt brutal avant la mise à jour de l'état). */
  panneApresAppliquer = false;

  async lire(): Promise<DonneesCompletes> {
    return clone(this.donnees);
  }

  async appliquer(c: ChangementsLocaux): Promise<void> {
    const d = clone(this.donnees);
    const remplacer = <T extends { id: string }>(liste: T[], ecrire: T[]) => {
      const m = new Map(liste.map((x) => [x.id, x]));
      for (const x of ecrire) m.set(x.id, x);
      return [...m.values()];
    };
    d.tournees = remplacer(d.tournees, c.tournees.ecrire);
    d.rues = remplacer(d.rues, c.rues.ecrire);
    d.destinataires = remplacer(d.destinataires, c.destinataires.ecrire);
    d.boites = remplacer(d.boites ?? [], c.boites.ecrire);
    const tSup = new Set(c.tournees.supprimer);
    const rSup = new Set(c.rues.supprimer);
    const dSup = new Set(c.destinataires.supprimer);
    d.tournees = d.tournees.filter((t) => !tSup.has(t.id));
    d.rues = d.rues.filter((r) => !rSup.has(r.id) && !tSup.has(r.tourneeId));
    d.destinataires = d.destinataires.filter((p) => !dSup.has(p.id) && !tSup.has(p.tourneeId));
    const bSup = new Set(c.boites.supprimer);
    d.boites = (d.boites ?? []).filter((b) => !bSup.has(b.id) && !tSup.has(b.tourneeId));
    d.planColonnes = remplacer(d.planColonnes ?? [], c.plan_colonnes.ecrire);
    const pSup = new Set(c.plan_colonnes.supprimer);
    d.planColonnes = d.planColonnes.filter((l) => !pSup.has(l.id) && !tSup.has(l.tourneeId));
    // Mêmes règles que la base de l'application : aucune relation entre tournées.
    const rapport = verifierRelations({
      tournees: d.tournees as never,
      persons: d.destinataires as never,
      rues: d.rues as never,
    });
    if (rapport.erreurs.length > 0) {
      throw new Error(`Intégrité locale : ${rapport.erreurs.map((x) => x.detail).join(' ; ')}`);
    }
    this.donnees = d;
    if (this.panneApresAppliquer) {
      this.panneApresAppliquer = false;
      throw new Error('Arrêt brutal simulé');
    }
  }

  async copieDeSecurite(raison: string): Promise<void> {
    this.copies.push({ raison, donnees: clone(this.donnees) });
  }

  // ---- Écritures « de l'application » (comme l'utilisateur) ----

  ajouterTournee(id: string, nom: string): void {
    this.donnees.tournees.push({ id, nom, creeLe: '2027-01-01T00:00:00.000Z' });
  }

  ajouterRue(id: string, tourneeId: string, nom: string): void {
    this.donnees.rues.push({ id, nom, tourneeId });
  }

  ajouter(id: string, tourneeId: string, extra: Partial<PersonInput> = {}): void {
    this.donnees.destinataires.push({
      id,
      tourneeId,
      nom: 'FICTIF',
      prenom: null,
      adresse: '1 Rue Test',
      numeroRue: 1,
      rueId: null,
      colonne: 3,
      panneau: null,
      logement: null,
      reexpedition: false,
      reexpeditionDebut: null,
      reexpeditionFin: null,
      remarque: null,
      ...extra,
    });
  }

  modifier(id: string, changement: Partial<Person>): void {
    const p = this.donnees.destinataires.find((x) => x.id === id);
    if (!p) throw new Error(`Destinataire ${id} absent`);
    Object.assign(p, changement);
  }

  supprimer(id: string): void {
    this.donnees.destinataires = this.donnees.destinataires.filter((p) => p.id !== id);
  }

  supprimerTournee(id: string): void {
    this.donnees.tournees = this.donnees.tournees.filter((t) => t.id !== id);
    this.donnees.rues = this.donnees.rues.filter((r) => r.tourneeId !== id);
    this.donnees.destinataires = this.donnees.destinataires.filter((p) => p.tourneeId !== id);
  }

  destinataire(id: string): (Person & { tourneeId: string }) | undefined {
    return this.donnees.destinataires.find((p) => p.id === id);
  }
}

export class MetaMemoire implements MetaSync {
  private etat: EtatPersistant = etatInitial();
  panneProchainEnregistrement = false;

  async charger(): Promise<EtatPersistant> {
    return clone(this.etat);
  }

  async enregistrer(etat: EtatPersistant): Promise<void> {
    if (this.panneProchainEnregistrement) {
      this.panneProchainEnregistrement = false;
      throw new Error('Arrêt brutal simulé (état non enregistré)');
    }
    this.etat = clone(etat);
  }

  lireDirect(): EtatPersistant {
    return clone(this.etat);
  }
}

export { TransportPglite } from '../simulation/transportPglite';
export type { Panne } from '../simulation/transportPglite';
import { TransportPglite } from '../simulation/transportPglite';

let ids = 0;
export const uuid = (prefixe = 'e'): string =>
  `${prefixe.repeat(8).slice(0, 8)}-0000-4000-8000-${String(++ids).padStart(12, '0')}`;

/** Un téléphone simulé. `redemarrer()` = application tuée puis relancée. */
export class Telephone {
  readonly depot = new DepotMemoire();
  readonly meta = new MetaMemoire();
  readonly reseau: TransportPglite;
  moteur: MoteurSync;
  private readonly seuils?: SeuilsSuppression;

  readonly session: string;

  constructor(serveur: ServeurPglite, session: string, seuils?: SeuilsSuppression) {
    this.session = session;
    this.reseau = new TransportPglite(serveur, session);
    this.seuils = seuils;
    this.moteur = this.creerMoteur();
  }

  private creerMoteur(): MoteurSync {
    return new MoteurSync({
      serveur: this.reseau,
      depot: this.depot,
      meta: this.meta,
      genererId: () => uuid('f'),
      taillePage: 50,
      seuils: this.seuils,
    });
  }

  redemarrer(): void {
    this.moteur = this.creerMoteur();
  }

  sync(): Promise<void> {
    return this.moteur.synchroniser();
  }
}
