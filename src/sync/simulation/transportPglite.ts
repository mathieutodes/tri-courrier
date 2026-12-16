import {
  ErreurServeur,
  type AlerteServeur,
  type AppareilServeur,
  type ConflitServeur,
  type EtatAccesServeur,
  type ServeurAcces,
  type Operation,
  type PageChangements,
  type ReponseTournees,
  type RoleTelephone,
  type ResultatOperation,
  type ServeurSync,
  type FusionHistorique,
  type FusionServeur,
  type ResultatAnnulationFusion,
  type ResultatFusionServeur,
} from '../contrats';
import { ErreurSql, type ServeurPglite } from './serveurPglite';

export type Panne = 'reseau-coupe' | 'reponse-perdue';

/**
 * Transport vers le serveur PGlite (tests et mode de test du navigateur),
 * avec injection de pannes réseau. Même contrat que l'adaptateur Supabase.
 */
export class TransportPglite implements ServeurSync, ServeurAcces {
  horsLigne = false;
  /** Panne appliquée au PROCHAIN appel d'envoi d'opérations seulement. */
  prochainePanneEnvoi: Panne | null = null;
  appelsEnvoi = 0;
  /** Action exécutée juste avant l'envoi (ex. saisie pendant une synchronisation). */
  pendantEnvoi: (() => void) | null = null;
  private readonly serveur: ServeurPglite;
  session: string;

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
        if (e.code?.startsWith('22')) throw new ErreurServeur('donnee-illisible', e.message);
        if (e.message === 'suppression-massive') {
          throw new ErreurServeur('suppression-massive', e.message, e.detail ? JSON.parse(e.detail) : null);
        }
        const codes = ['acces-refuse', 'session-requise', 'admin-requis', 'appareil-actuel', 'appareil-introuvable', 'tournee-introuvable'];
        if (codes.includes(e.message)) {
          throw new ErreurServeur(e.message as 'admin-requis', e.message);
        }
      }
      throw new ErreurServeur('autre', e instanceof Error ? e.message : String(e));
    }
  }

  etatAcces() {
    return this.rpc<EtatAccesServeur>('etat_acces', []);
  }

  inscrireAppareil(jeton: string, tourneeId: string | null) {
    return this.rpc<{ ok: boolean; raison?: string }>('inscrire_appareil_tournee', [jeton, tourneeId]);
  }

  tourneesPourInscription(jeton: string) {
    return this.rpc<ReponseTournees>('tournees_pour_inscription', [jeton]);
  }

  tourneesAChoisir() {
    return this.rpc<ReponseTournees>('tournees_a_choisir', []);
  }

  choisirTournee(tourneeId: string) {
    return this.rpc<{ ok: boolean; raison?: string }>('choisir_tournee', [tourneeId]);
  }

  async affecterTournee(userId: string, tourneeId: string): Promise<void> {
    await this.rpc<unknown>('admin_affecter_tournee', [userId, tourneeId]);
  }

  async definirRole(userId: string, role: RoleTelephone, tourneeId: string | null): Promise<void> {
    await this.rpc<unknown>('admin_definir_role', [userId, role, tourneeId]);
  }

  ouvrirSessionAdmin(motDePasse: string) {
    return this.rpc<{ ok: boolean; raison?: string; admin_jusqua?: string }>('admin_ouvrir_session', [motDePasse]);
  }

  async fermerSessionAdmin() {
    await this.rpc('admin_fermer_session', []);
  }

  creerInvitation(libelle: string, role: RoleTelephone = 'facteur') {
    if (role === 'facteur') return this.rpc<{ jeton: string; expire_le: string }>('admin_creer_invitation', [libelle]);
    return this.rpc<{ jeton: string; expire_le: string }>('admin_creer_invitation_role', [libelle, role]);
  }

  invitationUtilisee(empreinte: string) {
    return this.rpc<boolean>('admin_invitation_utilisee', [empreinte]);
  }

  listerAppareils() {
    return this.rpc<AppareilServeur[]>('admin_appareils', []);
  }

  async revoquerAppareil(userId: string) {
    await this.rpc('admin_revoquer_appareil', [userId]);
  }

  async revoquerTous() {
    await this.rpc('admin_revoquer_tous', []);
  }

  alertes() {
    return this.rpc<AlerteServeur[]>('admin_alertes', []);
  }

  supprimerTourneeDefinitivement(tourneeId: string) {
    return this.rpc<{ statut: string; destinataires?: number }>('admin_supprimer_tournee_definitivement', [tourneeId]);
  }

  fusionnerDestinataires(fusions: FusionServeur[]) {
    return this.rpc<ResultatFusionServeur[]>('admin_fusionner_destinataires', [JSON.stringify(fusions)]);
  }

  annulerFusionDestinataires(id: string, conserverRecentes: boolean) {
    return this.rpc<ResultatAnnulationFusion>('admin_annuler_fusion_destinataires', [id, conserverRecentes]);
  }

  fusionsDestinataires(tourneeId: string | null) {
    return this.rpc<FusionHistorique[]>('admin_fusions_destinataires', [tourneeId]);
  }

  changementsDepuis(curseur: number, limite: number, perimetre: string): Promise<PageChangements> {
    return this.rpc<PageChangements>('changements_depuis_v4', [curseur, limite, perimetre]);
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

  conflitsPresents(ids: number[]): Promise<number[]> {
    return this.rpc<number[]>('conflits_presents', [ids]);
  }

  supprimerConflits(ids: number[]): Promise<number> {
    return this.rpc<number>('admin_supprimer_conflits', [ids]);
  }
}
