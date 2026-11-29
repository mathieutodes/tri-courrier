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
  ErreurServeur,
  etatInitial,
  type ChangementsLocaux,
  type ConflitServeur,
  type DepotLocal,
  type EtatPersistant,
  type MetaSync,
  type Operation,
  type PageChangements,
  type ResultatOperation,
  type ServeurSync,
} from '../contrats';
import { MoteurSync, type SeuilsSuppression } from '../moteur';
import { ErreurSql, type ServeurPglite } from './serveurPglite';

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
    const tSup = new Set(c.tournees.supprimer);
    const rSup = new Set(c.rues.supprimer);
    const dSup = new Set(c.destinataires.supprimer);
    d.tournees = d.tournees.filter((t) => !tSup.has(t.id));
    d.rues = d.rues.filter((r) => !rSup.has(r.id) && !tSup.has(r.tourneeId));
    d.destinataires = d.destinataires.filter((p) => !dSup.has(p.id) && !tSup.has(p.tourneeId));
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

export type Panne = 'reseau-coupe' | 'reponse-perdue';

/** Transport vers le serveur PGlite, avec injection de pannes réseau. */
export class TransportPglite implements ServeurSync {
  horsLigne = false;
  /** Panne appliquée au PROCHAIN appel d'envoi d'opérations seulement. */
  prochainePanneEnvoi: Panne | null = null;
  appelsEnvoi = 0;
  /** Action exécutée juste avant l'envoi (ex. saisie pendant une synchronisation). */
  pendantEnvoi: (() => void) | null = null;
  private readonly serveur: ServeurPglite;
  private readonly session: string;

  constructor(serveur: ServeurPglite, session: string) {
    this.serveur = serveur;
    this.session = session;
  }

  private async rpc<T>(fn: string, args: unknown[]): Promise<T> {
    if (this.horsLigne) throw new ErreurServeur('reseau', 'Réseau indisponible');
    try {
      return (await this.serveur.rpc(this.session, fn, args)) as T;
    } catch (e) {
      if (e instanceof ErreurSql) {
        if (e.message === 'suppression-massive') {
          throw new ErreurServeur('suppression-massive', e.message, e.detail ? JSON.parse(e.detail) : null);
        }
        if (e.message === 'acces-refuse' || e.message === 'session-requise') {
          throw new ErreurServeur(e.message, e.message);
        }
      }
      throw new ErreurServeur('autre', e instanceof Error ? e.message : String(e));
    }
  }

  validerCode(code: string) {
    return this.rpc<{ ok: boolean; raison?: string }>('valider_code', [code]);
  }

  changementsDepuis(curseur: number, limite: number): Promise<PageChangements> {
    return this.rpc<PageChangements>('changements_depuis', [curseur, limite]);
  }

  async appliquerOperations(lot: { operations: Operation[]; jetons_suppression: string[] }): Promise<ResultatOperation[]> {
    this.appelsEnvoi++;
    this.pendantEnvoi?.();
    this.pendantEnvoi = null;
    const panne = this.prochainePanneEnvoi;
    this.prochainePanneEnvoi = null;
    if (panne === 'reseau-coupe') throw new ErreurServeur('reseau', 'Réseau coupé avant l’envoi');
    const r = await this.rpc<{ resultats: ResultatOperation[] }>('appliquer_operations', [JSON.stringify(lot)]);
    if (panne === 'reponse-perdue') throw new ErreurServeur('reseau', 'Réponse perdue');
    return r.resultats;
  }

  autoriserSuppressionMassive(tourneeId: string, nombre: number) {
    return this.rpc<{ jeton: string }>('autoriser_suppression_massive', [tourneeId, nombre]);
  }

  conflitsDepuis(id: number): Promise<ConflitServeur[]> {
    return this.rpc<ConflitServeur[]>('conflits_depuis', [id]);
  }
}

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
