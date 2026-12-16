import type { PlanColonne } from '../plan/modele';
import type { Boite } from '../types/boite';
import type { DonneesCompletes } from '../db/empreintes';
import type { Person } from '../types/person';
import type { Rue } from '../types/rue';
import type { Tournee } from '../types/tournee';
import type { Ligne, TableSync } from './modele';

// ---------------------------------------------------------------------------
// Serveur (fonctions publiques de supabase/migrations/0001_tri_courrier.sql)
// ---------------------------------------------------------------------------

export interface ChangementServeur {
  table: TableSync;
  /** Ligne complète, ou `{ id, tournee_id, supprime: true }` pour une suppression. */
  ligne: Ligne & { supprime?: boolean; definitif?: boolean; efface?: boolean; version?: number; cree_le?: string };
}

export interface PageChangements {
  changements: ChangementServeur[];
  curseur: number;
  termine: boolean;
  /**
   * Périmètre décidé par le SERVEUR : 'tout' (ADMIN), 'rouleur' (toutes les
   * tournées, droits d'un facteur), tournée, ou 'aucun'.
   */
  perimetre: string;
  /** Rôle du téléphone (absent : serveur antérieur, donc facteur). */
  role?: RoleTelephone;
  /** Tournée d'affectation de ce téléphone (même pendant une session ADMIN). */
  tournee: { id: string; nom: string; cree_le: string } | null;
  /** Le périmètre annoncé n'est plus le bon : aucune donnée n'a été transmise. */
  changement_perimetre?: boolean;
  /** L'ancienne tournée a été supprimée définitivement. */
  effacee?: boolean;
}

export interface TourneeProposee {
  id: string;
  nom: string;
}

/** Rôle d'un téléphone inscrit, attribué par le SERVEUR (invitation ou ADMIN). */
export type RoleTelephone = 'facteur' | 'rouleur';

export type ReponseTournees = {
  ok: boolean;
  raison?: string;
  tournees?: TourneeProposee[];
  /** Rôle de l'invitation (absent : serveur antérieur, donc facteur). */
  role?: RoleTelephone;
};

export type Operation =
  | { op_id: string; type: 'creer'; table: TableSync; id: string; valeurs: Ligne }
  | {
      op_id: string;
      type: 'modifier';
      table: TableSync;
      id: string;
      avant: Record<string, unknown>;
      apres: Record<string, unknown>;
    }
  | {
      op_id: string;
      type: 'supprimer';
      table: TableSync;
      id: string;
      /** Retrait d'un occupant de SA boîte par un facteur (contrôle d'adresse). */
      retrait_boite?: string;
      /** Fusion de boîtes : boîte conservée, qui reçoit tous les occupants. */
      fusion_vers?: string;
    };

export type StatutOperation = 'applique' | 'deja-applique' | 'conflit-resolu' | 'refuse-supprime' | 'refuse' | 'efface';

export interface ResultatOperation {
  op_id: string;
  statut: StatutOperation;
  ligne: ChangementServeur['ligne'] | null;
  message?: string;
  rejoue?: boolean;
}

export interface ConflitServeur {
  id: number;
  le: string;
  table_nom: string;
  enregistrement_id: string;
  tournee_id: string | null;
  type: 'meme-champ' | 'modification-sur-supprime' | 'refus';
  groupe: string | null;
  valeur_retenue: unknown;
  valeur_ecartee: unknown;
  message: string | null;
}

export interface EtatAccesServeur {
  session: boolean;
  autorise: boolean;
  admin: boolean;
  admin_jusqua: string | null;
}

export interface AppareilServeur {
  user_id: string;
  libelle: string | null;
  autorise_le: string;
  dernier_acces: string;
  admin: boolean;
  revoque: boolean;
  actuel: boolean;
  /** Plus de 90 jours sans contact : accès expiré. */
  inactif?: boolean;
  /** Absent : serveur antérieur (facteur). */
  role?: RoleTelephone;
  tournee_id?: string | null;
  tournee_nom?: string | null;
  tournee_supprimee?: boolean;
}

export interface AlerteServeur {
  user_id: string;
  libelle: string | null;
  nombre: number;
}

/** Fonctions d'accès et d'administration (protégées côté serveur). */
export interface ServeurAcces {
  etatAcces(): Promise<EtatAccesServeur>;
  /** Tournées proposées au détenteur d'une invitation valide (jamais consommée ici). */
  tourneesPourInscription(jeton: string): Promise<ReponseTournees>;
  /** Inscription ET affectation, atomiques (`null` : invitation de rouleur, aucune tournée). */
  inscrireAppareil(jeton: string, tourneeId: string | null): Promise<{ ok: boolean; raison?: string }>;
  /** Téléphone déjà inscrit mais sans tournée : liste, puis choix unique. */
  tourneesAChoisir(): Promise<ReponseTournees>;
  choisirTournee(tourneeId: string): Promise<{ ok: boolean; raison?: string }>;
  affecterTournee(userId: string, tourneeId: string): Promise<void>;
  /** ADMIN : change le rôle d'un téléphone (facteur : tournée obligatoire), sans réinscription. */
  definirRole(userId: string, role: RoleTelephone, tourneeId: string | null): Promise<void>;
  ouvrirSessionAdmin(motDePasse: string): Promise<{ ok: boolean; raison?: string; admin_jusqua?: string }>;
  fermerSessionAdmin(): Promise<void>;
  creerInvitation(libelle: string, role?: RoleTelephone): Promise<{ jeton: string; expire_le: string }>;
  /** Cette invitation précise (empreinte SHA-256 de son jeton) a-t-elle servi ? */
  invitationUtilisee(empreinte: string): Promise<boolean>;
  listerAppareils(): Promise<AppareilServeur[]>;
  revoquerAppareil(userId: string): Promise<void>;
  revoquerTous(): Promise<void>;
  alertes(): Promise<AlerteServeur[]>;
  /** Suppression DÉFINITIVE d'une tournée (ADMIN, aucune copie ni corbeille). */
  supprimerTourneeDefinitivement(tourneeId: string): Promise<{ statut: string; destinataires?: number }>;
  /** ADMIN : fusions de doublons, chacune atomique (droit vérifié par le serveur). */
  fusionnerDestinataires(fusions: FusionServeur[]): Promise<ResultatFusionServeur[]>;
  annulerFusionDestinataires(id: string, conserverRecentes: boolean): Promise<ResultatAnnulationFusion>;
  /** ADMIN : historique des fusions (30 jours), d'une tournée ou de toutes (null). */
  fusionsDestinataires(tourneeId: string | null): Promise<FusionHistorique[]>;
}

/** Fusion envoyée au serveur : valeurs vues dans l'aperçu (`avant`) et fiche finale. */
export interface FusionServeur {
  id: string;
  conserve: string;
  retires: string[];
  avant: Record<string, Record<string, unknown>>;
  final: Record<string, unknown>;
}

export interface ResultatFusionServeur {
  id: string;
  statut: 'applique' | 'deja-applique' | 'modifie' | 'introuvable' | 'erreur';
  modifiees?: string[];
  message?: string;
}

export interface ResultatAnnulationFusion {
  statut: 'annulee' | 'modifie-depuis' | 'deja-annulee' | 'delai-depasse' | 'introuvable' | 'retiree-effacee' | 'conservee-supprimee';
  /** Groupes de champs modifiés depuis la fusion (conservés tels quels). */
  groupes?: string[];
  groupes_conserves?: string[];
}

export interface FusionHistorique {
  id: string;
  tournee_id: string;
  le: string;
  conserve: string;
  retires: string[];
  /** Lignes d'origine (identifiant -> ligne). */
  originaux: Record<string, Record<string, unknown>>;
  apres: Record<string, unknown>;
  annulee_le: string | null;
  annulable: boolean;
}

export interface ServeurSync {
  changementsDepuis(curseur: number, limite: number, perimetre: string): Promise<PageChangements>;
  appliquerOperations(lot: { operations: Operation[]; jetons_suppression: string[] }): Promise<ResultatOperation[]>;
  autoriserSuppressionMassive(tourneeId: string, nombre: number): Promise<{ jeton: string }>;
  conflitsDepuis(id: number): Promise<ConflitServeur[]>;
  /** Parmi ces anomalies, celles qui existent encore sur le serveur. */
  conflitsPresents(ids: number[]): Promise<number[]>;
  /** ADMIN (vérifié par le serveur, même pour une liste vide). */
  supprimerConflits(ids: number[]): Promise<number>;
}

export type CodeErreurServeur =
  | 'reseau'
  | 'session-requise'
  | 'acces-refuse'
  | 'admin-requis'
  | 'appareil-actuel'
  | 'appareil-introuvable'
  | 'tournee-introuvable'
  | 'suppression-massive'
  /** Contenu que la base ne peut pas lire : un renvoi à l'identique échouera toujours. */
  | 'donnee-illisible'
  | 'autre';

/** Erreur renvoyée par un transport (réseau coupé, accès refusé…). */
export class ErreurServeur extends Error {
  readonly code: CodeErreurServeur;
  readonly detail: Record<string, unknown> | null;
  constructor(code: CodeErreurServeur, message: string, detail: Record<string, unknown> | null = null) {
    super(message);
    this.name = 'ErreurServeur';
    this.code = code;
    this.detail = detail;
  }
}

// ---------------------------------------------------------------------------
// Dépôt local (IndexedDB de l'application, ou mémoire pour les simulations)
// ---------------------------------------------------------------------------

export interface ChangementsLocaux {
  tournees: { ecrire: Tournee[]; supprimer: string[] };
  rues: { ecrire: (Rue & { tourneeId: string })[]; supprimer: string[] };
  destinataires: { ecrire: (Person & { tourneeId: string })[]; supprimer: string[] };
  boites: { ecrire: Boite[]; supprimer: string[] };
  plan_colonnes: { ecrire: PlanColonne[]; supprimer: string[] };
}

export function changementsVides(): ChangementsLocaux {
  return {
    tournees: { ecrire: [], supprimer: [] },
    rues: { ecrire: [], supprimer: [] },
    destinataires: { ecrire: [], supprimer: [] },
    boites: { ecrire: [], supprimer: [] },
    plan_colonnes: { ecrire: [], supprimer: [] },
  };
}

export function changementsNonVides(c: ChangementsLocaux): boolean {
  return Object.values(c).some((t) => t.ecrire.length > 0 || t.supprimer.length > 0);
}

export interface DepotLocal {
  lire(): Promise<DonneesCompletes>;
  /** Applique ATOMIQUEMENT des données venant du serveur (contrôles d'intégrité compris). */
  appliquer(changements: ChangementsLocaux): Promise<void>;
  /** Copie de sécurité locale vérifiée (avant une opération massive). */
  copieDeSecurite(raison: string): Promise<void>;
}

// ---------------------------------------------------------------------------
// État de synchronisation persistant (survit à un arrêt brutal)
// ---------------------------------------------------------------------------

export interface EntreeBase {
  table: TableSync;
  /** Dernière version connue du SERVEUR (données synchronisées). */
  ligne: Ligne;
  version: number;
}

export interface LotEnAttente {
  operations: Operation[];
  /** Valeur locale de chaque enregistrement au moment de la préparation. */
  preparation: Record<string, Ligne | null>;
  jetons: string[];
}

export interface ConflitLocal {
  id: string;
  /** Traité par l'utilisateur (consulté, rétabli, ignoré…). */
  traite: boolean;
  le: string;
  origine: 'serveur' | 'local';
  /** Identifiant sur le serveur (absent : anomalie de ce téléphone, ou lue par une version antérieure). */
  serveurId?: number;
  table: string;
  enregistrementId: string;
  tourneeId: string | null;
  type: string;
  groupe: string | null;
  valeurRetenue: unknown;
  valeurEcartee: unknown;
  message: string | null;
}

/** Saisie non envoyée d'une tournée devenue inaccessible à ce téléphone. */
export interface SaisieHorsTournee {
  tourneeId: string;
  operation: Operation;
  /**
   * Préparée pendant une session ADMIN : gardée sur ce téléphone jusqu'à la
   * prochaine session ADMIN. Sinon, transmise à l'administrateur (anomalies).
   */
  admin: boolean;
}

export interface EtatPersistant {
  /** `null` : téléphone jamais relié au serveur. */
  curseur: number | null;
  base: Record<string, EntreeBase>;
  lot: LotEnAttente | null;
  /**
   * Tournées présentes sur le téléphone AVANT sa première liaison : jamais
   * envoyées automatiquement ni fusionnées (décision ultérieure de l'utilisateur).
   */
  tourneesNonPartagees: string[];
  /** Enregistrements refusés par le serveur : non renvoyés tant qu'ils n'ont pas changé. */
  refuses: Record<string, string>;
  /** Tournées dont des suppressions massives attendent une confirmation. */
  confirmations: Record<string, number>;
  /** Jetons d'autorisation obtenus, par tournée. */
  jetons: Record<string, string>;
  conflits: ConflitLocal[];
  conflitsNonLus: number;
  dernierConflitServeur: number;
  /**
   * Retraits d'occupants demandés par CE téléphone (contrôle d'adresse) :
   * destinataire -> boîte. La suppression envoyée porte cette boîte pour que
   * le serveur l'autorise à un facteur.
   */
  retraits?: Record<string, string>;
  /** Boîtes retirées par fusion sur ce téléphone : boîte retirée -> boîte conservée. */
  fusions?: Record<string, string>;
  /** Dernier périmètre indiqué par le serveur (absent : version antérieure). */
  perimetre?: string;
  tourneeAffectee?: string | null;
  /** Dernier rôle indiqué par le serveur (absent : facteur, ou serveur antérieur). */
  role?: RoleTelephone;
  /**
   * Tournées dont TOUTES les données ont été reçues au moins une fois. Une
   * tournée absente de la liste n'est jamais présentée comme vide : elle est
   * « pas encore téléchargée ». Absent (version antérieure) : tout est reçu.
   */
  tourneesTelechargees?: string[];
  /** Une session ADMIN a eu accès à tout depuis le dernier nettoyage. */
  etaitAdmin?: boolean;
  /** Nettoyage local décidé mais peut-être interrompu (repris au démarrage). */
  aPurger?: { tournees: string[]; garder: { id: string; nom: string; creeLe: string } | null };
  horsTournee?: SaisieHorsTournee[];
  /** Saisies hors tournée transmises à l'administrateur depuis ce téléphone. */
  transmises?: number;
  /** Curseur des anomalies, par périmètre. */
  curseursConflits?: Record<string, number>;
  /**
   * Lecture avec le PLAN DES BOÎTES (changements_depuis_v4) déjà faite depuis
   * le début. Absent (version antérieure) : une relecture complète, unique,
   * récupère les plans créés pendant que ce téléphone ne les recevait pas.
   */
  lecturePlans?: boolean;
}

export function etatInitial(): EtatPersistant {
  return {
    curseur: null,
    base: {},
    lot: null,
    tourneesNonPartagees: [],
    refuses: {},
    confirmations: {},
    jetons: {},
    conflits: [],
    conflitsNonLus: 0,
    dernierConflitServeur: 0,
  };
}

export interface MetaSync {
  charger(): Promise<EtatPersistant>;
  enregistrer(etat: EtatPersistant): Promise<void>;
}
