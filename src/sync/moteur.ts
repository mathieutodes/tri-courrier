import { canonicalJSON } from '../db/integrity';
import { estUuid, newId } from '../db/schema';
import {
  changementsNonVides,
  changementsVides,
  ErreurServeur,
  type ChangementsLocaux,
  type ConflitLocal,
  type DepotLocal,
  type EtatPersistant,
  type MetaSync,
  type Operation,
  type PageChangements,
  type ResultatOperation,
  type SaisieHorsTournee,
  type ServeurSync,
} from './contrats';
import {
  cle,
  boiteDepuisLigne,
  planColonneDepuisLigne,
  destinataireDepuisLigne,
  donneesSync,
  egal,
  groupesModifies,
  lignesLocales,
  rebaser,
  rueDepuisLigne,
  tourneeDepuisLigne,
  valeursGroupe,
  type Ligne,
  type TableSync,
} from './modele';
import { classerAnomalies, type AnomalieClassee } from './anomalies';

/**
 * MOTEUR DE SYNCHRONISATION (hors connexion d'abord).
 *
 * L'application lit et écrit TOUJOURS dans sa base locale ; ce moteur la
 * rapproche du serveur, par cycles :
 *  1. REPRISE : un lot préparé mais dont la réponse n'est jamais arrivée
 *     (réseau coupé, application tuée) est renvoyé TEL QUEL (mêmes
 *     identifiants d'opération : le serveur ne l'applique pas deux fois).
 *  2. RÉCEPTION : changements du serveur depuis le CURSEUR SERVEUR (séquence,
 *     jamais l'horloge du téléphone). Un enregistrement modifié localement et
 *     non encore envoyé n'est jamais écrasé : sa fusion est faite par le
 *     serveur à l'envoi.
 *  3. ENVOI : les modifications locales sont DÉTECTÉES par comparaison avec
 *     la dernière version connue du serveur (aucune écriture de l'application
 *     n'a besoin de « prévenir » le moteur, rien ne peut être oublié), puis
 *     envoyées en un lot persistant AVANT l'envoi.
 *  4. Historique des conflits.
 *
 * Ordre des écritures pour résister à un arrêt brutal : d'abord les données
 * locales, ENSUITE l'état de synchronisation. Rejouer une étape interrompue
 * ne fait jamais perdre ni écraser une donnée.
 */

export type StatutSync =
  | 'non-relie'
  | 'en-cours'
  | 'synchronise'
  | 'en-attente'
  | 'hors-connexion'
  | 'erreur'
  | 'conflit'
  | 'acces-requis'
  | 'confirmation-requise'
  | 'tournee-requise';

export interface EtatSync {
  statut: StatutSync;
  /** Modifications locales pas encore acceptées par le serveur. */
  enAttente: number;
  derniereSynchro: string | null;
  erreur: string | null;
  conflitsNonLus: number;
  /** Tournées dont des suppressions massives attendent une confirmation (tournée -> nombre). */
  confirmations: Record<string, number>;
  /** Saisies d'une autre tournée gardées sur ce téléphone (en attente d'envoi). */
  horsTournee: number;
  /** Saisies d'une ancienne tournée transmises à l'administrateur. */
  transmises: number;
}

export interface SeuilsSuppression {
  suppressions: number;
  pourcentage: number;
  minimumPourcentage: number;
}

export interface OptionsMoteur {
  serveur: ServeurSync;
  depot: DepotLocal;
  meta: MetaSync;
  genererId?: () => string;
  horloge?: () => Date;
  taillePage?: number;
  tailleLot?: number;
  seuils?: SeuilsSuppression;
}

const SEUILS_PAR_DEFAUT: SeuilsSuppression = { suppressions: 20, pourcentage: 10, minimumPourcentage: 5 };
const ORDRE_CREATION: TableSync[] = ['tournees', 'rues', 'boites', 'destinataires', 'plan_colonnes'];
const ORDRE_SUPPRESSION: TableSync[] = ['plan_colonnes', 'destinataires', 'boites', 'rues', 'tournees'];
/** Historique local : les anomalies déjà traitées sont oubliées en premier. */
const MAX_CONFLITS_CONSERVES = 5000;

function tourneeDe(table: TableSync, ligne: Record<string, unknown>): string {
  return table === 'tournees' ? String(ligne.id) : String(ligne.tournee_id);
}

function ecrire(ch: ChangementsLocaux, table: TableSync, ligne: Record<string, unknown>): void {
  if (table === 'tournees') ch.tournees.ecrire.push(tourneeDepuisLigne(ligne));
  else if (table === 'rues') ch.rues.ecrire.push(rueDepuisLigne(ligne));
  else if (table === 'boites') ch.boites.ecrire.push(boiteDepuisLigne(ligne));
  else if (table === 'plan_colonnes') ch.plan_colonnes.ecrire.push(planColonneDepuisLigne(ligne));
  else ch.destinataires.ecrire.push(destinataireDepuisLigne(ligne));
}

function supprimerLocal(ch: ChangementsLocaux, table: TableSync, id: string): void {
  ch[table].supprimer.push(id);
}

export class MoteurSync {
  private readonly o: Required<Omit<OptionsMoteur, 'seuils'>> & { seuils: SeuilsSuppression };
  private enCours: Promise<void> | null = null;
  private relancer = false;
  /** File unique : un cycle et une action utilisateur n'écrivent jamais l'état en même temps. */
  private file: Promise<unknown> = Promise.resolve();
  private ecouteurs = new Set<() => void>();
  private etatCourant: EtatSync = {
    statut: 'non-relie',
    enAttente: 0,
    derniereSynchro: null,
    erreur: null,
    conflitsNonLus: 0,
    confirmations: {},
    horsTournee: 0,
    transmises: 0,
  };

  constructor(options: OptionsMoteur) {
    this.o = {
      genererId: newId,
      horloge: () => new Date(),
      taillePage: 500,
      tailleLot: 500,
      ...options,
      seuils: options.seuils ?? SEUILS_PAR_DEFAUT,
    };
  }

  // ---------- État observable ----------

  get etat(): EtatSync {
    return this.etatCourant;
  }

  abonner(e: () => void): () => void {
    this.ecouteurs.add(e);
    return () => {
      this.ecouteurs.delete(e);
    };
  }

  private maj(partiel: Partial<EtatSync>): void {
    this.etatCourant = { ...this.etatCourant, ...partiel };
    for (const e of this.ecouteurs) e();
  }

  // ---------- API ----------

  /**
   * Lance un cycle (ou rejoint celui en cours, en demandant un nouveau cycle
   * à la fin : une modification faite PENDANT une synchronisation n'attend pas).
   */
  synchroniser(): Promise<void> {
    if (this.enCours) {
      this.relancer = true;
      return this.enCours;
    }
    this.enCours = this.enFile(async () => {
      do {
        this.relancer = false;
        await this.cycleProtege();
      } while (this.relancer);
    }).finally(() => {
      this.enCours = null;
    });
    return this.enCours;
  }

  private enFile<T>(travail: () => Promise<T>): Promise<T> {
    const p = this.file.then(travail);
    this.file = p.then(
      () => undefined,
      () => undefined,
    );
    return p;
  }

  /** Lecture de l'état persistant (tournées non partagées, refus…). */
  lireEtat(): Promise<EtatPersistant> {
    return this.enFile(() => this.o.meta.charger());
  }

  /**
   * PARTAGE EXPLICITE de tournées locales (choisies par l'utilisateur) :
   * elles seront envoyées au serveur au prochain cycle.
   */
  async partagerTournees(ids: string[]): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      const a = new Set(ids);
      e.tourneesNonPartagees = e.tourneesNonPartagees.filter((t) => !a.has(t));
      await this.o.meta.enregistrer(e);
    });
    await this.synchroniser();
  }

  /** Renvoyer une saisie refusée (après correction, ou pour réessayer). */
  async reessayer(table: TableSync, id: string): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      delete e.refuses[cle(table, id)];
      await this.o.meta.enregistrer(e);
    });
    await this.synchroniser();
  }

  /**
   * Retrait d'un occupant (contrôle d'adresse) : mémorisé AVANT la
   * suppression locale, pour que l'envoi porte la boîte concernée.
   */
  async marquerRetrait(destinataireId: string, boiteId: string): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      e.retraits = { ...(e.retraits ?? {}), [destinataireId]: boiteId };
      await this.o.meta.enregistrer(e);
    });
  }

  /**
   * Fusion de boîtes : correspondances mémorisées AVANT l'écriture locale, et
   * écriture faite entre deux cycles (une réception en cours ne peut pas
   * remettre en place la boîte retirée).
   */
  async executerFusion(fusions: Record<string, string>, ecrireLocal: () => Promise<void>): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      // Fusions successives hors connexion : chaque boîte retirée désigne
      // toujours la boîte finalement conservée.
      const anciennes = Object.entries(e.fusions ?? {}).map(([source, cible]) => [source, fusions[cible] ?? cible]);
      e.fusions = { ...Object.fromEntries(anciennes), ...fusions };
      await this.o.meta.enregistrer(e);
      await ecrireLocal();
    });
  }

  async traiterConflit(id: string): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      e.conflits = e.conflits.map((c) => (c.id === id ? { ...c, traite: true } : c));
      e.conflitsNonLus = e.conflits.filter((c) => !c.traite).length;
      await this.o.meta.enregistrer(e);
      this.maj({ conflitsNonLus: e.conflitsNonLus, statut: this.statutApres(e, this.etatCourant.enAttente) });
    });
  }

  /**
   * Annule des suppressions locales retenues (suppression massive non
   * confirmée) : les fiches sont RÉTABLIES localement à partir de la
   * dernière version connue du serveur.
   */
  async annulerSuppressionsEnAttente(tourneeId: string): Promise<number> {
    const n = await this.enFile(async () => {
      const e = await this.o.meta.charger();
      const lignes = lignesLocales(await this.o.depot.lire());
      const ch = changementsVides();
      let compte = 0;
      for (const table of ['tournees', 'rues', 'destinataires'] as TableSync[]) {
        for (const [k, b] of Object.entries(e.base)) {
          if (b.table !== table || lignes.has(k) || tourneeDe(table, b.ligne) !== tourneeId) continue;
          ecrire(ch, table, b.ligne);
          if (table === 'destinataires') compte++;
        }
      }
      if (changementsNonVides(ch)) await this.o.depot.appliquer(ch);
      delete e.confirmations[tourneeId];
      delete e.jetons[tourneeId];
      await this.o.meta.enregistrer(e);
      return compte;
    });
    await this.synchroniser();
    return n;
  }

  /** Une écriture locale a eu lieu (le planificateur regroupe les rafales). */
  signalerModificationLocale(): void {
    if (this.enCours) this.relancer = true;
  }

  /**
   * L'utilisateur confirme des suppressions massives pour une tournée :
   * copie de sécurité locale, autorisation serveur (jeton à usage unique),
   * puis synchronisation.
   */
  async confirmerSuppressionMassive(tourneeId: string): Promise<void> {
    const fait = await this.enFile(async () => {
      const e = await this.o.meta.charger();
      if (!e.confirmations[tourneeId]) return false;
      const nombre = await this.suppressionsEnAttente(e, tourneeId);
      await this.o.depot.copieDeSecurite(`Avant suppression massive (${nombre} fiche(s))`);
      const { jeton } = await this.o.serveur.autoriserSuppressionMassive(tourneeId, Math.max(nombre, 1));
      e.jetons[tourneeId] = jeton;
      delete e.confirmations[tourneeId];
      await this.o.meta.enregistrer(e);
      return true;
    });
    if (fait) await this.synchroniser();
  }

  /** ADMIN : applique une saisie écartée parce que le téléphone avait changé de tournée. */
  async appliquerSaisieEcartee(conflitId: string): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      const c = e.conflits.find((x) => x.id === conflitId);
      const op = c?.valeurEcartee as Operation | null | undefined;
      if (!c || !op || !op.type || !op.table || e.perimetre !== 'tout') {
        throw new ErreurServeur('admin-requis', 'Session administrateur requise.');
      }
      e.horsTournee = [
        ...(e.horsTournee ?? []),
        { tourneeId: c.tourneeId ?? '', operation: { ...op, op_id: this.o.genererId() }, admin: true },
      ];
      e.conflits = e.conflits.map((x) => (x.id === conflitId ? { ...x, traite: true } : x));
      e.conflitsNonLus = e.conflits.filter((x) => !x.traite).length;
      await this.o.meta.enregistrer(e);
    });
    await this.synchroniser();
  }

  async marquerConflitsLus(): Promise<void> {
    await this.enFile(async () => {
      const e = await this.o.meta.charger();
      e.conflits = e.conflits.map((c) => ({ ...c, traite: true }));
      e.conflitsNonLus = 0;
      await this.o.meta.enregistrer(e);
      this.maj({ conflitsNonLus: 0, statut: this.statutApres(e, this.etatCourant.enAttente) });
    });
  }

  /**
   * ADMIN : supprime des anomalies (droit vérifié par le SERVEUR, même pour
   * des anomalies propres à ce téléphone). Seul l'historique est touché :
   * aucune fiche, aucun lot ni aucune saisie en attente d'envoi.
   */
  async supprimerAnomalies(ids: string[]): Promise<number> {
    return this.enFile(async () => {
      const e = await this.o.meta.charger();
      const cibles = new Set(ids);
      const visees = e.conflits.filter((c) => cibles.has(c.id));
      await this.o.serveur.supprimerConflits(visees.flatMap((c) => (c.serveurId === undefined ? [] : [c.serveurId])));
      e.conflits = e.conflits.filter((c) => !cibles.has(c.id));
      e.conflitsNonLus = e.conflits.filter((c) => !c.traite).length;
      await this.o.meta.enregistrer(e);
      this.maj({ conflitsNonLus: e.conflitsNonLus, statut: this.statutApres(e, this.etatCourant.enAttente) });
      return visees.length;
    });
  }

  /** Anomalies et leur situation, comparée à la dernière version connue du serveur. */
  async anomalies(): Promise<AnomalieClassee[]> {
    const e = await this.lireEtat();
    return classerAnomalies(e.conflits, e.base);
  }

  async historiqueConflits(): Promise<ConflitLocal[]> {
    return (await this.lireEtat()).conflits;
  }

  // ---------- Cycle ----------

  private async cycleProtege(): Promise<void> {
    this.maj({ statut: 'en-cours', erreur: null });
    try {
      const e = await this.cycle();
      const enAttente = await this.compterEnAttente(e);
      this.maj({
        statut: this.statutApres(e, enAttente),
        enAttente,
        derniereSynchro: this.o.horloge().toISOString(),
        conflitsNonLus: e.conflitsNonLus,
        confirmations: { ...e.confirmations },
        horsTournee: e.horsTournee?.length ?? 0,
        transmises: e.transmises ?? 0,
      });
    } catch (err) {
      const e = await this.o.meta.charger().catch(() => null);
      const enAttente = e ? await this.compterEnAttente(e).catch(() => this.etatCourant.enAttente) : this.etatCourant.enAttente;
      const code = err instanceof ErreurServeur ? err.code : 'autre';
      this.maj({
        statut:
          code === 'reseau'
            ? 'hors-connexion'
            : code === 'acces-refuse' || code === 'session-requise'
              ? 'acces-requis'
              : 'erreur',
        enAttente,
        erreur: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private statutApres(e: EtatPersistant, enAttente: number): StatutSync {
    if (e.perimetre === 'aucun') return 'tournee-requise';
    if (Object.keys(e.confirmations).length > 0) return 'confirmation-requise';
    if (e.conflitsNonLus > 0) return 'conflit';
    return enAttente > 0 ? 'en-attente' : 'synchronise';
  }

  private async cycle(): Promise<EtatPersistant> {
    let e = await this.o.meta.charger();
    if (e.curseur === null) {
      // PREMIÈRE LIAISON : rien n'est envoyé ni fusionné automatiquement ;
      // les tournées déjà présentes restent locales (choix ultérieur).
      const local = await this.o.depot.lire();
      e.tourneesNonPartagees = local.tournees.map((t) => t.id);
      e.tourneesTelechargees = [];
      e.curseur = 0;
      e.lecturePlans = true;
      await this.o.meta.enregistrer(e);
    } else if (!e.lecturePlans) {
      // Mise à jour vers la version avec PLAN DES BOÎTES : relecture complète
      // unique (les lignes reçues identiques ne changent rien localement).
      e.curseur = 0;
      e.lecturePlans = true;
      await this.o.meta.enregistrer(e);
    }
    if (e.aPurger) e = await this.purger(e);
    // Périmètre vérifié AVANT tout renvoi : une saisie préparée pour une
    // tournée devenue inaccessible est mise de côté, jamais perdue.
    if (e.lot || e.horsTournee?.length) {
      const page = await this.o.serveur.changementsDepuis(e.curseur ?? 0, 1, e.perimetre ?? '');
      if (page.changement_perimetre) e = await this.changerPerimetre(e, page);
      if (e.perimetre === 'aucun') return e;
    }
    e = await this.envoyerHorsTournee(e);
    if (e.lot) e = await this.envoyerLot(e);
    e = await this.recevoir(e);
    if (e.perimetre === 'aucun') return e;
    e = await this.preparerEtEnvoyer(e);
    e = await this.recupererConflits(e);
    return e;
  }

  // ---------- Périmètre (tournée du téléphone) ----------

  /**
   * Le SERVEUR a changé ce que ce téléphone peut consulter.
   *  - 'aucun' : tout reste en place (l'application se verrouille et demande
   *    de choisir une tournée) ; rien n'est envoyé ni supprimé.
   *  - 'tout' (ADMIN) ou 'rouleur' (toutes les tournées, droits d'un
   *    facteur) : relecture complète, rien n'est retiré.
   *  - une tournée : les saisies non envoyées des AUTRES tournées sont mises
   *    de côté, puis leurs données retirées du téléphone. La dernière version
   *    connue du serveur est oubliée dans la MÊME écriture d'état : ce retrait
   *    local n'est jamais pris pour une suppression à envoyer.
   */
  private async changerPerimetre(e: EtatPersistant, page: PageChangements): Promise<EtatPersistant> {
    const ancien = e.perimetre;
    const nouveau = page.perimetre;
    if (page.role) e.role = page.role;
    // Tournées déjà entièrement reçues (version antérieure : celles connues).
    const dejaRecues = e.tourneesTelechargees ?? this.tourneesConnues(e);
    // Version antérieure de l'application : elle avait tout lu jusque-là.
    if (ancien === undefined) e.curseursConflits = { tout: e.dernierConflitServeur };
    e.tourneeAffectee = page.tournee?.id ?? null;
    if (page.effacee && ancien) {
      // Suppression DÉFINITIVE de l'ancienne tournée : aucune valeur conservée.
      this.oublierTournees(e, (t) => t === ancien);
      e.conflits = e.conflits.filter((c) => c.tourneeId !== ancien);
      e.horsTournee = (e.horsTournee ?? []).filter((h) => h.tourneeId !== ancien);
      if (e.lot) {
        const gardees = e.lot.operations.filter((op) => this.tourneeOperation(e, op) !== ancien);
        e.lot = gardees.length > 0 ? { ...e.lot, operations: gardees } : null;
      }
      e.aPurger = { tournees: [ancien], garder: null };
    }
    if (nouveau === ancien) {
      await this.o.meta.enregistrer(e);
      return e.aPurger ? this.purger(e) : e;
    }
    if (nouveau !== 'aucun' && nouveau !== 'tout' && nouveau !== 'rouleur') {
      if (!page.tournee) throw new ErreurServeur('autre', 'Réponse du serveur incomplète.');
      const locales = await this.o.depot.lire();
      const nonPartagees = new Set(e.tourneesNonPartagees);
      const hors = (t: string) => t !== nouveau && !nonPartagees.has(t);
      const effacee = page.effacee ? ancien : undefined;
      await this.mettreDeCote(e, (t) => hors(t) && t !== effacee);
      this.oublierTournees(e, hors);
      const aRetirer = new Set([...locales.tournees.map((t) => t.id).filter(hors), ...(effacee ? [effacee] : [])]);
      for (const b of locales.boites ?? []) if (hors(b.tourneeId)) aRetirer.add(b.tourneeId);
      for (const l of locales.planColonnes ?? []) if (hors(l.tourneeId)) aRetirer.add(l.tourneeId);
      e.aPurger = {
        tournees: [...aRetirer],
        garder: locales.tournees.some((t) => t.id === nouveau)
          ? null
          : { id: nouveau, nom: page.tournee.nom, creeLe: page.tournee.cree_le },
      };
      e.etaitAdmin = false;
    }
    if (nouveau === 'tout') e.etaitAdmin = true;
    if (nouveau !== 'aucun') {
      e.curseur = 0; // relecture complète du nouveau périmètre
      // Seules les tournées encore accessibles ET déjà reçues restent
      // « téléchargées » ; les autres le seront à la fin de cette relecture.
      e.tourneesTelechargees =
        nouveau === 'tout' || nouveau === 'rouleur' ? dejaRecues : dejaRecues.filter((t) => t === nouveau);
      if (ancien && ancien !== 'aucun') {
        e.curseursConflits = { ...(e.curseursConflits ?? {}), [ancien]: e.dernierConflitServeur };
      }
      const connus = e.curseursConflits ?? {};
      e.dernierConflitServeur = connus[nouveau] ?? connus.tout ?? 0;
    }
    e.perimetre = nouveau;
    e.conflitsNonLus = e.conflits.filter((c) => !c.traite).length;
    await this.o.meta.enregistrer(e); // l'état D'ABORD : voir `aPurger`
    return e.aPurger ? this.purger(e) : e;
  }

  /** Retrait local (repris tel quel après un arrêt brutal). */
  private async purger(e: EtatPersistant): Promise<EtatPersistant> {
    const p = e.aPurger!;
    const locales = await this.o.depot.lire();
    const ch = changementsVides();
    ch.tournees.supprimer.push(...p.tournees);
    if (p.garder && !locales.tournees.some((t) => t.id === p.garder!.id)) ch.tournees.ecrire.push(p.garder);
    const retirees = new Set(p.tournees);
    const lignes = lignesLocales(locales);
    for (const [k, { table, ligne }] of lignes) if (retirees.has(tourneeDe(table, ligne))) lignes.delete(k);
    this.garderAuMoinsUneTournee(e, lignes, ch);
    if (ch.tournees.ecrire.some((t) => t.id !== p.garder?.id)) await this.o.meta.enregistrer(e);
    if (changementsNonVides(ch)) await this.o.depot.appliquer(ch);
    delete e.aPurger;
    await this.o.meta.enregistrer(e);
    return e;
  }

  /** Tournées du serveur connues de ce téléphone (dernière version reçue). */
  private tourneesConnues(e: EtatPersistant): string[] {
    return Object.values(e.base)
      .filter((b) => b.table === 'tournees')
      .map((b) => String(b.ligne.id));
  }

  /** Oublie tout ce que l'état de synchronisation connaît de ces tournées. */
  private oublierTournees(e: EtatPersistant, cible: (tournee: string) => boolean): void {
    for (const [k, b] of Object.entries(e.base)) {
      if (!cible(tourneeDe(b.table, b.ligne))) continue;
      delete e.base[k];
      delete e.refuses[k];
      if (e.retraits) delete e.retraits[b.ligne.id];
      if (e.fusions) delete e.fusions[b.ligne.id];
    }
    for (const t of Object.keys(e.confirmations)) if (cible(t)) delete e.confirmations[t];
    for (const t of Object.keys(e.jetons)) if (cible(t)) delete e.jetons[t];
    // Anomalies venues du serveur : relisibles par une session ADMIN. Celles
    // de CE téléphone (saisies écartées) restent, derrière l'accès ADMIN.
    e.conflits = e.conflits.filter((c) => c.origine !== 'serveur' || !c.tourneeId || !cible(c.tourneeId));
  }

  private tourneeOperation(e: EtatPersistant, op: Operation): string {
    if (op.table === 'tournees') return op.id;
    if (op.type === 'creer') return String(op.valeurs.tournee_id);
    const k = cle(op.table, op.id);
    return String(e.base[k]?.ligne.tournee_id ?? e.lot?.preparation[k]?.tournee_id ?? '');
  }

  /** Met de côté TOUTES les saisies non envoyées des tournées visées. */
  private async mettreDeCote(e: EtatPersistant, cible: (tournee: string) => boolean): Promise<void> {
    const admin = e.etaitAdmin === true;
    const deCote = [...(e.horsTournee ?? [])];
    // Lot déjà préparé (peut-être reçu par le serveur) : mêmes identifiants
    // d'opération, donc jamais appliqué deux fois.
    if (e.lot) {
      const gardees: Operation[] = [];
      for (const op of e.lot.operations) {
        const t = this.tourneeOperation(e, op);
        if (!cible(t)) {
          gardees.push(op);
          continue;
        }
        deCote.push({ tourneeId: t, operation: op, admin });
        const k = cle(op.table, op.id);
        const p = e.lot.preparation[k];
        if (op.type === 'supprimer' || !p) delete e.base[k];
        else e.base[k] = { table: op.table, ligne: p, version: e.base[k]?.version ?? 0 };
      }
      e.lot = gardees.length > 0 ? { ...e.lot, operations: gardees } : null;
    }
    const { operations, tourneeOp } = await this.calculerOperations(e, true);
    for (const op of operations) {
      const t = tourneeOp.get(op.op_id) as string;
      if (cible(t)) deCote.push({ tourneeId: t, operation: op, admin });
    }
    e.horsTournee = deCote;
  }

  /**
   * Envoie les saisies mises de côté : appliquées si ce téléphone a de nouveau
   * accès à leur tournée, sinon conservées par le serveur dans les anomalies
   * de l'administrateur. Celles d'une session ADMIN attendent la suivante.
   */
  private async envoyerHorsTournee(e: EtatPersistant): Promise<EtatPersistant> {
    for (;;) {
      const lot = (e.horsTournee ?? [])
        .filter((h) => e.perimetre === 'tout' || h.tourneeId === e.perimetre || !h.admin)
        .slice(0, this.o.tailleLot);
      if (lot.length === 0) return e;
      let resultats: ResultatOperation[];
      try {
        resultats = await this.transmettre(lot.map((h) => h.operation), []);
      } catch (err) {
        if (!(err instanceof ErreurServeur) || err.code !== 'suppression-massive') throw err;
        // Suppressions massives anciennes : jamais rejouées sans confirmation.
        const t = String(err.detail?.tournee_id ?? '');
        const estVisee = (h: SaisieHorsTournee) => h.operation.type === 'supprimer' && (t === '' || h.tourneeId === t);
        const visees = (e.horsTournee ?? []).filter(estVisee);
        if (visees.length === 0) throw err;
        e.horsTournee = (e.horsTournee ?? []).filter((h) => !estVisee(h));
        this.noterConflit(e, {
          origine: 'local',
          table: 'tournees',
          enregistrementId: t,
          tourneeId: t,
          type: 'refus',
          groupe: null,
          valeurRetenue: null,
          valeurEcartee: null,
          message: `${visees.length} suppression(s) en attente n’ont pas été appliquées : les fiches sont conservées. Refaites-les si nécessaire.`,
        });
        await this.o.meta.enregistrer(e);
        continue;
      }
      const recus = new Map(resultats.map((r) => [r.op_id, r]));
      for (const h of lot) {
        const r = recus.get(h.operation.op_id);
        if (r?.statut !== 'refuse') continue;
        if (r.message === 'tournee-non-autorisee') {
          if (!r.rejoue) e.transmises = (e.transmises ?? 0) + 1;
          continue;
        }
        this.noterConflit(e, {
          origine: 'local',
          table: h.operation.table,
          enregistrementId: h.operation.id,
          tourneeId: h.tourneeId,
          type: 'refus',
          groupe: null,
          valeurRetenue: null,
          valeurEcartee: h.operation.type === 'creer' ? h.operation.valeurs : h.operation.type === 'modifier' ? h.operation.apres : null,
          message: r.message ?? 'Modification refusée par le serveur.',
        });
      }
      const traitees = new Set(lot.map((h) => h.operation.op_id));
      e.horsTournee = (e.horsTournee ?? []).filter((h) => !traitees.has(h.operation.op_id));
      await this.o.meta.enregistrer(e);
    }
  }

  // ---------- Réception ----------

  private async recevoir(e: EtatPersistant): Promise<EtatPersistant> {
    for (;;) {
      const page = await this.o.serveur.changementsDepuis(e.curseur ?? 0, this.o.taillePage, e.perimetre ?? '');
      if (page.changement_perimetre) {
        e = await this.changerPerimetre(e, page);
        if (e.perimetre === 'aucun') return e;
        if (e.horsTournee?.length) this.relancer = true; // envoyées au cycle suivant
        continue;
      }
      e.tourneeAffectee = page.tournee?.id ?? null;
      if (page.role) e.role = page.role;
      if (page.changements.length > 0) {
        const lignes = lignesLocales(await this.o.depot.lire());
        const ch = changementsVides();
        const suppressions = new Map<string, number>();
        const actifs = this.actifsParTournee(e);
        const tourneesSupprimees = new Set<string>();
        const tourneesEffacees = new Set<string>();

        for (const { table, ligne } of page.changements) {
          const k = cle(table, ligne.id);
          const L = lignes.get(k)?.ligne;
          const B = e.base[k];
          if (ligne.efface) {
            // SUPPRESSION DÉFINITIVE (ADMIN) : aucune valeur conservée, aucune
            // copie de sécurité, aucun conflit noté.
            if (L) {
              supprimerLocal(ch, table, ligne.id);
              lignes.delete(k);
            }
            if (table === 'tournees') tourneesEffacees.add(ligne.id);
            delete e.base[k];
            delete e.refuses[k];
            continue;
          }
          if (ligne.supprime) {
            if (L) {
              if (B && !egal(table, L, B.ligne)) {
                this.noterConflit(e, {
                  origine: 'local',
                  table,
                  enregistrementId: ligne.id,
                  tourneeId: tourneeDe(table, L),
                  type: 'modification-sur-supprime',
                  groupe: null,
                  valeurRetenue: null,
                  valeurEcartee: donneesSync(table, L),
                  message: (ligne as Record<string, unknown>).fusionne_dans
                    ? 'Fiche fusionnée avec un doublon par l’administrateur : vos modifications non envoyées sont conservées ici (à reporter sur la fiche conservée si besoin).'
                    : 'Fiche supprimée sur un autre téléphone : vos modifications non envoyées sont conservées ici.',
                });
              }
              supprimerLocal(ch, table, ligne.id);
              lignes.delete(k);
              if (table === 'tournees') tourneesSupprimees.add(ligne.id);
              if (table === 'destinataires') {
                const t = tourneeDe(table, L);
                suppressions.set(t, (suppressions.get(t) ?? 0) + 1);
              }
            }
            delete e.base[k];
            delete e.refuses[k];
            continue;
          }
          const S = donneesSync(table, ligne);
          const version = Number(ligne.version ?? 0);
          if (!L) {
            // Nouvelle fiche, ou suppression locale en attente (elle gagnera à l'envoi).
            if (!B) ecrire(ch, table, ligne);
            e.base[k] = { table, ligne: S, version };
          } else if (!B || egal(table, L, B.ligne)) {
            if (!egal(table, L, S)) ecrire(ch, table, ligne);
            e.base[k] = { table, ligne: S, version };
          }
          // Sinon : modification locale non envoyée -> ni la saisie ni la base
          // ne changent ; le serveur fusionnera à l'envoi (aucun écrasement).
        }

        // Tournée supprimée ailleurs : ses fiches locales JAMAIS envoyées ou
        // modifiées sans être envoyées disparaissent avec elle (cascade) —
        // leurs valeurs sont conservées dans l'historique.
        if (tourneesSupprimees.size > 0) {
          for (const [k, { table, ligne: L }] of lignes) {
            if (table === 'tournees' || !tourneesSupprimees.has(tourneeDe(table, L))) continue;
            const B = e.base[k];
            if (!B || !egal(table, L, B.ligne)) {
              this.noterConflit(e, {
                origine: 'local',
                table,
                enregistrementId: L.id,
                tourneeId: tourneeDe(table, L),
                type: 'modification-sur-supprime',
                groupe: null,
                valeurRetenue: null,
                valeurEcartee: donneesSync(table, L),
                message: 'Tournée supprimée sur un autre téléphone : cette fiche non envoyée est conservée ici.',
              });
            }
            if (table === 'destinataires') {
              const t = tourneeDe(table, L);
              suppressions.set(t, (suppressions.get(t) ?? 0) + 1);
            }
            delete e.base[k];
          }
        }

        // Tournée effacée : TOUT ce qui lui appartient sur ce téléphone (même
        // jamais envoyé) disparaît, ainsi que son historique local de conflits.
        if (tourneesEffacees.size > 0) {
          for (const [k, { table, ligne: L }] of lignes) {
            if (table === 'tournees' || !tourneesEffacees.has(tourneeDe(table, L))) continue;
            supprimerLocal(ch, table, L.id);
            lignes.delete(k);
            delete e.base[k];
            delete e.refuses[k];
          }
          for (const [k, b] of Object.entries(e.base)) {
            if (b.table !== 'tournees' && tourneesEffacees.has(String(b.ligne.tournee_id))) delete e.base[k];
          }
          e.conflits = e.conflits.filter((c) => !c.tourneeId || !tourneesEffacees.has(c.tourneeId));
          e.conflitsNonLus = e.conflits.filter((x) => !x.traite).length;
          for (const t of tourneesEffacees) {
            delete e.confirmations[t];
            delete e.jetons[t];
          }
        }

        // Suppressions massives reçues : copie de sécurité locale AVANT.
        for (const [t, n] of suppressions) {
          if (this.estMassif(n, actifs.get(t) ?? n)) {
            await this.o.depot.copieDeSecurite(`Avant application de ${n} suppression(s) reçue(s) du serveur`);
            break;
          }
        }
        this.garderAuMoinsUneTournee(e, lignes, ch);
        if (changementsNonVides(ch)) await this.o.depot.appliquer(ch);
      }
      e.curseur = page.curseur;
      // Lecture complète jusqu'au dernier changement : toutes les tournées
      // connues sont désormais entièrement reçues.
      if (page.termine) e.tourneesTelechargees = this.tourneesConnues(e);
      await this.o.meta.enregistrer(e);
      if (page.termine) return e;
    }
  }

  // ---------- Envoi ----------

  private async preparerEtEnvoyer(e: EtatPersistant): Promise<EtatPersistant> {
    const ops = await this.calculerOperations(e);
    if (ops.operations.length === 0) {
      if (ops.confirmationsModifiees) await this.o.meta.enregistrer(e);
      return e;
    }
    const operations = ops.operations.slice(0, this.o.tailleLot);
    if (ops.operations.length > this.o.tailleLot) this.relancer = true;
    const preparation: Record<string, Ligne | null> = {};
    for (const op of operations) preparation[cle(op.table, op.id)] = ops.lignes.get(cle(op.table, op.id)) ?? null;
    const tourneesConcernees = new Set(
      operations.filter((op) => op.type === 'supprimer').map((op) => ops.tourneeOp.get(op.op_id) as string),
    );
    e.lot = {
      operations,
      preparation,
      jetons: [...tourneesConcernees].map((t) => e.jetons[t]).filter((j): j is string => !!j),
    };
    await this.o.meta.enregistrer(e); // persistant AVANT l'envoi (idempotence)
    return this.envoyerLot(e);
  }

  private async calculerOperations(e: EtatPersistant, toutes = false): Promise<{
    operations: Operation[];
    lignes: Map<string, Ligne>;
    tourneeOp: Map<string, string>;
    confirmationsModifiees: boolean;
    /** Créations retenues : leur tournée est refusée par le serveur. */
    orphelines: Operation[];
  }> {
    const locales = lignesLocales(await this.o.depot.lire());
    // Tournées en cours de retrait local : leurs fiches ne sont ni des créations ni des suppressions.
    const nonPartagees = new Set([...e.tourneesNonPartagees, ...(e.aPurger?.tournees ?? [])]);
    const lignes = new Map<string, Ligne>();
    const tourneeOp = new Map<string, string>();
    const creations: Record<TableSync, Operation[]> = { tournees: [], rues: [], destinataires: [], boites: [], plan_colonnes: [] };
    const modifications: Operation[] = [];
    const suppressions: Record<TableSync, Operation[]> = { tournees: [], rues: [], destinataires: [], boites: [], plan_colonnes: [] };
    const retraits = e.retraits ?? {};
    const nouvelOp = (op: Operation, tournee: string) => {
      tourneeOp.set(op.op_id, tournee);
      return op;
    };

    for (const [k, { table, ligne }] of locales) {
      const t = tourneeDe(table, ligne);
      if (nonPartagees.has(t)) continue;
      // Identifiants non conformes (anciennes données) : jamais envoyés ; le
      // partage les ré-identifie d'abord (voir reidentifierTourneeSiNecessaire).
      if (!estUuid(ligne.id) || !estUuid(t)) continue;
      const donnees = donneesSync(table, ligne);
      lignes.set(k, donnees);
      if (e.refuses[k] === canonicalJSON(donnees)) continue;
      const B = e.base[k];
      if (!B) {
        creations[table].push(
          nouvelOp({ op_id: this.o.genererId(), type: 'creer', table, id: ligne.id, valeurs: donnees }, t),
        );
      } else if (!egal(table, donnees, B.ligne)) {
        const avant: Record<string, unknown> = {};
        const apres: Record<string, unknown> = {};
        for (const champs of groupesModifies(table, donnees, B.ligne)) {
          Object.assign(avant, valeursGroupe(B.ligne, champs));
          Object.assign(apres, valeursGroupe(donnees, champs));
        }
        modifications.push(
          nouvelOp({ op_id: this.o.genererId(), type: 'modifier', table, id: ligne.id, avant, apres }, t),
        );
      }
    }

    const tourneesSupprimees = new Set(
      Object.entries(e.base)
        .filter(([k, b]) => b.table === 'tournees' && !locales.has(k))
        .map(([, b]) => b.ligne.id),
    );
    for (const [k, b] of Object.entries(e.base)) {
      if (locales.has(k)) continue;
      const t = tourneeDe(b.table, b.ligne);
      if (nonPartagees.has(t)) continue;
      if (b.table !== 'tournees' && tourneesSupprimees.has(t)) continue; // supprimés en cascade
      // Retrait d'occupant : la boîte CONNUE DU SERVEUR (ou la fiche elle-même
      // si elle n'en a pas encore), seule vérifiable côté serveur.
      const retrait =
        b.table === 'destinataires' && retraits[b.ligne.id]
          ? String(b.ligne.boite_id ?? b.ligne.id)
          : undefined;
      const fusion = b.table === 'boites' ? e.fusions?.[b.ligne.id] : undefined;
      if (fusion) {
        suppressions.boites.push(
          nouvelOp({ op_id: this.o.genererId(), type: 'supprimer', table: 'boites', id: b.ligne.id, fusion_vers: fusion }, t),
        );
        continue;
      }
      suppressions[b.table].push(
        nouvelOp(
          retrait
            ? { op_id: this.o.genererId(), type: 'supprimer', table: b.table, id: b.ligne.id, retrait_boite: retrait }
            : { op_id: this.o.genererId(), type: 'supprimer', table: b.table, id: b.ligne.id },
          t,
        ),
      );
    }

    // Garde-fou client (le serveur l'impose aussi, avec le cumul).
    const actifs = this.actifsParTournee(e);
    const parTournee = new Map<string, number>();
    for (const op of suppressions.destinataires) {
      // Retraits individuels d'occupants : plafonnés par le serveur, jamais massifs.
      if (op.type === 'supprimer' && op.retrait_boite) continue;
      const t = tourneeOp.get(op.op_id) as string;
      parTournee.set(t, (parTournee.get(t) ?? 0) + 1);
    }
    for (const op of suppressions.tournees) {
      parTournee.set(op.id, (parTournee.get(op.id) ?? 0) + (actifs.get(op.id) ?? 0));
    }
    let confirmationsModifiees = false;
    const retenues = new Set<string>();
    for (const [t, n] of parTournee) {
      const exigeConfirmation = e.confirmations[t] !== undefined || this.estMassif(n, actifs.get(t) ?? n);
      if (exigeConfirmation && !e.jetons[t]) {
        retenues.add(t);
        if (e.confirmations[t] !== n) {
          e.confirmations[t] = n;
          confirmationsModifiees = true;
        }
      }
    }
    // Tournée que le serveur ne connaît pas et dont la création est refusée :
    // ses rues, boîtes et fiches seraient TOUTES refusées. Elles attendent ici
    // (comptées « en attente ») que la tournée soit acceptée.
    const creees = new Set(creations.tournees.map((op) => op.id));
    const orpheline = (op: Operation) => {
      const t = tourneeOp.get(op.op_id) as string;
      return op.table !== 'tournees' && !e.base[cle('tournees', t)] && !creees.has(t) && !!e.refuses[cle('tournees', t)];
    };
    const enfants = ORDRE_CREATION.flatMap((t) => creations[t]);
    const garder = (op: Operation) =>
      toutes || (op.type === 'supprimer' && !!op.fusion_vers) || !retenues.has(tourneeOp.get(op.op_id) as string);

    return {
      operations: [
        ...(toutes ? enfants : enfants.filter((op) => !orpheline(op))),
        ...modifications,
        ...ORDRE_SUPPRESSION.flatMap((t) => suppressions[t].filter(garder)),
      ],
      lignes,
      tourneeOp,
      confirmationsModifiees,
      orphelines: toutes ? [] : enfants.filter(orpheline),
    };
  }

  /**
   * Envoi d'un lot. Si une opération contient une donnée que la base ne peut
   * pas lire, le lot ENTIER est rejeté : il est alors divisé pour isoler cette
   * opération, seule refusée (sans quoi le lot repartirait indéfiniment et
   * bloquerait toutes les saisies suivantes). Les identifiants d'opération
   * sont inchangés : rien n'est appliqué deux fois.
   */
  private async transmettre(operations: Operation[], jetons: string[]): Promise<ResultatOperation[]> {
    try {
      return await this.o.serveur.appliquerOperations({ operations, jetons_suppression: jetons });
    } catch (err) {
      if (!(err instanceof ErreurServeur) || err.code !== 'donnee-illisible' || operations.length === 0) throw err;
      if (operations.length === 1) {
        return [{
          op_id: operations[0].op_id,
          statut: 'refuse',
          ligne: null,
          message: 'Caractère illisible pour le serveur : corrigez cette fiche.',
        }];
      }
      const milieu = Math.ceil(operations.length / 2);
      const debut = await this.transmettre(operations.slice(0, milieu), jetons);
      return [...debut, ...(await this.transmettre(operations.slice(milieu), jetons))];
    }
  }

  private async envoyerLot(e: EtatPersistant): Promise<EtatPersistant> {
    const lot = e.lot!;
    let resultats;
    try {
      resultats = await this.transmettre(lot.operations, lot.jetons);
    } catch (err) {
      if (err instanceof ErreurServeur && err.code === 'suppression-massive') {
        // Cumul atteint côté serveur : les suppressions de cette tournée
        // attendent une confirmation ; le reste repartira au cycle suivant.
        const t = String(err.detail?.tournee_id ?? '');
        if (t) {
          e.confirmations[t] = Number(err.detail?.nombre ?? 1) + Number(err.detail?.cumul ?? 0);
          delete e.jetons[t];
        }
        e.lot = null;
        await this.o.meta.enregistrer(e);
        this.relancer = true;
        return e;
      }
      throw err; // réseau, accès : le lot reste persistant et sera renvoyé tel quel
    }

    const lignes = lignesLocales(await this.o.depot.lire());
    const ch = changementsVides();
    for (const r of resultats) {
      const op = lot.operations.find((o) => o.op_id === r.op_id);
      if (!op) continue;
      const k = cle(op.table, op.id);
      const L = lignes.get(k)?.ligne;
      const P = lot.preparation[k] ?? null;
      const S = r.ligne && !r.ligne.supprime ? donneesSync(op.table, r.ligne) : null;

      if (op.type === 'supprimer' && op.fusion_vers) {
        if (e.fusions) delete e.fusions[op.id];
        if (S) {
          // Boîte toujours active sur le serveur (fusion inverse faite ailleurs,
          // ou fusion refusée) : rétablie ici.
          e.base[k] = { table: op.table, ligne: S, version: Number(r.ligne?.version ?? 0) };
          if (!L) ecrire(ch, op.table, { ...r.ligne, ...S });
          if (r.statut === 'refuse') {
            this.noterConflit(e, {
              origine: 'local',
              table: op.table,
              enregistrementId: op.id,
              tourneeId: tourneeDe(op.table, S),
              type: 'refus',
              groupe: null,
              valeurRetenue: S,
              valeurEcartee: null,
              message: 'Fusion de boîtes refusée par le serveur : la boîte a été rétablie, aucun destinataire n’est supprimé.',
            });
          }
          continue;
        }
      }
      if (r.statut === 'applique' || r.statut === 'deja-applique' || r.statut === 'conflit-resolu') {
        if (!S) {
          delete e.base[k];
          if (L && op.type !== 'supprimer') supprimerLocal(ch, op.table, op.id);
          if (op.table === 'tournees') {
            // Rues et destinataires supprimés en cascade par le serveur.
            for (const [kb, b] of Object.entries(e.base)) {
              if (b.table !== 'tournees' && String(b.ligne.tournee_id) === op.id) delete e.base[kb];
            }
          }
        } else {
          e.base[k] = { table: op.table, ligne: S, version: Number(r.ligne?.version ?? 0) };
          delete e.refuses[k];
          if (L) {
            const fusion = rebaser(op.table, L, P, S);
            if (!egal(op.table, fusion, L) || op.table === 'tournees') {
              ecrire(ch, op.table, { ...r.ligne, ...fusion });
            }
          }
        }
      } else if (r.statut === 'efface') {
        // Tournée supprimée définitivement : la fiche locale disparaît, sans
        // conserver aucune valeur.
        delete e.base[k];
        delete e.refuses[k];
        if (L) supprimerLocal(ch, op.table, op.id);
      } else if (r.statut === 'refuse-supprime') {
        delete e.base[k];
        delete e.refuses[k];
        if (L) {
          this.noterConflit(e, {
            origine: 'local',
            table: op.table,
            enregistrementId: op.id,
            tourneeId: tourneeDe(op.table, L),
            type: 'modification-sur-supprime',
            groupe: null,
            valeurRetenue: null,
            valeurEcartee: donneesSync(op.table, L),
            message: 'Fiche supprimée entre-temps : vos modifications sont conservées ici.',
          });
          supprimerLocal(ch, op.table, op.id);
        }
      } else if (r.message === 'tournee-non-autorisee') {
        // Réaffectation survenue pendant l'envoi : la saisie est déjà chez
        // l'administrateur (ou déjà appliquée) ; le nettoyage suit.
        if (!r.rejoue) e.transmises = (e.transmises ?? 0) + 1;
        if (op.type === 'supprimer' || !P) delete e.base[k];
        else e.base[k] = { table: op.table, ligne: P, version: 0 };
        this.relancer = true;
      } else if (r.message === 'admin-requis' && S) {
        // Action réservée à l'administrateur (suppression, tournée, rue), par
        // exemple préparée hors connexion pendant une session ADMIN expirée
        // depuis : la version du serveur est RÉTABLIE sur ce téléphone (rien
        // ne disparaît), la saisie écartée reste consultable.
        e.base[k] = { table: op.table, ligne: S, version: Number(r.ligne?.version ?? 0) };
        delete e.refuses[k];
        ecrire(ch, op.table, { ...r.ligne, ...S });
        this.noterConflit(e, {
          origine: 'local',
          table: op.table,
          enregistrementId: op.id,
          tourneeId: tourneeDe(op.table, L ?? r.ligne ?? S),
          type: 'refus',
          groupe: null,
          valeurRetenue: S,
          valeurEcartee: L ? donneesSync(op.table, L) : null,
          message:
            op.type === 'supprimer'
              ? 'Suppression réservée à l’administrateur : la fiche a été rétablie.'
              : 'Modification réservée à l’administrateur : la version commune a été rétablie.',
        });
      } else {
        // Refus (contrainte, cloisonnement…) : la saisie locale est CONSERVÉE
        // et n'est plus renvoyée tant qu'elle ne change pas.
        if (S) e.base[k] = { table: op.table, ligne: S, version: Number(r.ligne?.version ?? 0) };
        if (L) {
          e.refuses[k] = canonicalJSON(donneesSync(op.table, L));
          this.noterConflit(e, {
            origine: 'local',
            table: op.table,
            enregistrementId: op.id,
            tourneeId: tourneeDe(op.table, L),
            type: 'refus',
            groupe: null,
            valeurRetenue: S,
            valeurEcartee: donneesSync(op.table, L),
            message: r.message ?? 'Modification refusée par le serveur.',
          });
        }
      }
    }
    for (const j of lot.jetons) {
      for (const [t, jt] of Object.entries(e.jetons)) if (jt === j) delete e.jetons[t];
    }
    if (changementsNonVides(ch)) await this.o.depot.appliquer(ch); // données d'abord…
    e.lot = null;
    await this.o.meta.enregistrer(e); // … puis l'état
    return e;
  }

  /**
   * L'application exige au moins une tournée. Si les données reçues
   * suppriment la DERNIÈRE tournée du téléphone, une tournée vide, locale et
   * non partagée, est créée dans la MÊME écriture atomique.
   */
  private garderAuMoinsUneTournee(
    e: EtatPersistant,
    lignes: Map<string, { table: TableSync; ligne: Ligne }>,
    ch: ChangementsLocaux,
  ): void {
    const restantes = [...lignes.values()].filter((x) => x.table === 'tournees').length;
    if (restantes + ch.tournees.ecrire.length > 0) return;
    const id = this.o.genererId();
    ch.tournees.ecrire.push({ id, nom: 'Tournée principale', creeLe: this.o.horloge().toISOString() });
    e.tourneesNonPartagees = [...e.tourneesNonPartagees, id];
  }

  // ---------- Conflits ----------

  private async recupererConflits(e: EtatPersistant): Promise<EtatPersistant> {
    // Anomalies lues par une version antérieure, sans identifiant serveur :
    // relecture complète, qui leur attribue le leur.
    const sansId = (c: ConflitLocal) => c.origine === 'serveur' && c.serveurId === undefined;
    const relecture = e.conflits.some(sansId);
    if (relecture) e.dernierConflitServeur = 0;
    for (;;) {
      const liste = await this.o.serveur.conflitsDepuis(e.dernierConflitServeur);
      if (liste.length === 0) break;
      for (const c of liste) {
        // Déjà connu (relecture après un changement de périmètre).
        if (e.conflits.some((x) => x.serveurId === c.id)) continue;
        const ancien = e.conflits.find(
          (x) => sansId(x) && x.le === c.le && x.enregistrementId === c.enregistrement_id && x.groupe === c.groupe && x.type === c.type,
        );
        if (ancien) {
          ancien.serveurId = c.id;
          continue;
        }
        this.noterConflit(e, {
          origine: 'serveur',
          serveurId: c.id,
          table: c.table_nom,
          enregistrementId: c.enregistrement_id,
          tourneeId: c.tournee_id,
          type: c.type,
          groupe: c.groupe,
          valeurRetenue: c.valeur_retenue,
          valeurEcartee: c.valeur_ecartee,
          message: c.message,
          le: c.le,
        });
      }
      e.dernierConflitServeur = Math.max(...liste.map((c) => c.id));
      await this.o.meta.enregistrer(e);
    }
    // Anomalies supprimées du serveur par l'administrateur : retirées ici aussi.
    const ids = e.conflits.flatMap((c) => (c.serveurId === undefined ? [] : [c.serveurId]));
    if (ids.length === 0 && !relecture) return e;
    const presents = new Set(ids.length > 0 ? await this.o.serveur.conflitsPresents(ids) : []);
    const gardes = e.conflits.filter((c) => c.origine !== 'serveur' || (c.serveurId !== undefined && presents.has(c.serveurId)));
    if (gardes.length !== e.conflits.length || relecture) {
      e.conflits = gardes;
      e.conflitsNonLus = gardes.filter((x) => !x.traite).length;
      await this.o.meta.enregistrer(e);
    }
    return e;
  }

  private noterConflit(e: EtatPersistant, c: Omit<ConflitLocal, 'le' | 'id' | 'traite'> & { le?: string }): void {
    e.conflits = [
      ...e.conflits,
      { ...c, id: this.o.genererId(), traite: false, le: c.le ?? this.o.horloge().toISOString() },
    ];
    if (e.conflits.length > MAX_CONFLITS_CONSERVES) {
      const i = e.conflits.findIndex((x) => x.traite);
      e.conflits.splice(Math.max(i, 0), 1);
    }
    e.conflitsNonLus = e.conflits.filter((x) => !x.traite).length;
  }

  // ---------- Outils ----------

  private estMassif(n: number, actifs: number): boolean {
    const s = this.o.seuils;
    return n >= s.suppressions || (n >= s.minimumPourcentage && n * 100 >= s.pourcentage * actifs);
  }

  /** Nombre de destinataires connus du serveur, par tournée. */
  private actifsParTournee(e: EtatPersistant): Map<string, number> {
    const m = new Map<string, number>();
    for (const b of Object.values(e.base)) {
      if (b.table !== 'destinataires') continue;
      const t = String(b.ligne.tournee_id);
      m.set(t, (m.get(t) ?? 0) + 1);
    }
    return m;
  }

  private async suppressionsEnAttente(e: EtatPersistant, tourneeId: string): Promise<number> {
    const { operations, tourneeOp } = await this.calculerOperations({ ...e, confirmations: {}, jetons: { [tourneeId]: 'x' } });
    const actifs = this.actifsParTournee(e);
    return operations
      .filter((op) => op.type === 'supprimer' && tourneeOp.get(op.op_id) === tourneeId)
      .reduce((n, op) => n + (op.table === 'tournees' ? (actifs.get(op.id) ?? 0) : op.table === 'destinataires' ? 1 : 0), 0);
  }

  /** Parmi ces destinataires, combien ont été effectivement acceptés par le serveur. */
  async compterAcceptes(ids: string[]): Promise<number> {
    // Lecture directe, sans attendre la fin du cycle : l'avancement reste visible.
    const { base } = await this.o.meta.charger();
    return ids.filter((id) => base[cle('destinataires', id)]).length;
  }

  /** Modifications locales non encore acceptées (lot en cours compris). */
  async compterEnAttente(e?: EtatPersistant): Promise<number> {
    const etat = e ?? (await this.lireEtat());
    if (etat.curseur === null) return 0;
    const { operations, orphelines } = await this.calculerOperations({ ...etat, confirmations: {}, jetons: {} });
    const enLot = new Set((etat.lot?.operations ?? []).map((op) => cle(op.table, op.id)));
    const cles = new Set([...[...operations, ...orphelines].map((op) => cle(op.table, op.id)), ...enLot]);
    return cles.size;
  }
}
