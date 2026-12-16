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
} from './contrats';

/**
 * Adaptateur RÉEL Supabase (sans dépendance : appels `fetch` directs).
 *
 * - Session ANONYME créée automatiquement et invisiblement (aucun e-mail,
 *   aucun nom, aucun mot de passe), rafraîchie automatiquement et mémorisée
 *   sur l'appareil (stockage local du navigateur).
 * - Toutes les données passent par les fonctions serveur (`/rest/v1/rpc/…`)
 *   dans le CORPS des requêtes POST : aucune donnée dans les adresses web
 *   (donc dans les journaux d'accès).
 * - Seules l'URL et la clé « anon » (publiques par conception) sont utilisées.
 * - Les messages d'erreur ne reprennent jamais les données envoyées.
 */

export interface ConfigSupabase {
  url: string;
  cleAnon: string;
}

export interface SessionStockee {
  access_token: string;
  refresh_token: string;
  /** Expiration (secondes depuis 1970). */
  expires_at: number;
}

export interface StockageSession {
  lire(): SessionStockee | null;
  ecrire(session: SessionStockee | null): void;
}

const CLE_SESSION = 'tri-courrier.session-sync.v1';

/** Session mémorisée sur l'appareil (stockage local, propre à l'origine du site). */
export const stockageSessionLocal: StockageSession = {
  lire() {
    try {
      const brut = localStorage.getItem(CLE_SESSION);
      return brut ? (JSON.parse(brut) as SessionStockee) : null;
    } catch {
      return null;
    }
  },
  ecrire(session) {
    try {
      if (session) localStorage.setItem(CLE_SESSION, JSON.stringify(session));
      else localStorage.removeItem(CLE_SESSION);
    } catch {
      // stockage indisponible : la session ne survivra pas au redémarrage
    }
  },
};

interface ReponseAuth {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  expires_at?: number;
}

const CODES_CONNUS = new Set([
  'acces-refuse',
  'session-requise',
  'suppression-massive',
  'admin-requis',
  'appareil-actuel',
  'appareil-introuvable',
  'tournee-introuvable',
]);

export class ClientSupabase implements ServeurSync, ServeurAcces {
  private readonly config: ConfigSupabase;
  private readonly stockage: StockageSession;
  private readonly fetchImpl: typeof fetch;
  private readonly maintenant: () => number;
  private rafraichissement: Promise<void> | null = null;

  constructor(
    config: ConfigSupabase,
    stockage: StockageSession = stockageSessionLocal,
    fetchImpl: typeof fetch = (...a) => fetch(...a),
    maintenant: () => number = () => Date.now(),
  ) {
    this.config = { url: config.url.replace(/\/+$/, ''), cleAnon: config.cleAnon };
    this.stockage = stockage;
    this.fetchImpl = fetchImpl;
    this.maintenant = maintenant;
  }

  aUneSession(): boolean {
    return this.stockage.lire() !== null;
  }

  /** Oublie la session de l'appareil (une nouvelle sera créée au besoin). */
  oublierSession(): void {
    this.stockage.ecrire(null);
  }

  private async requete(chemin: string, init: RequestInit, jeton?: string): Promise<Response> {
    try {
      return await this.fetchImpl(`${this.config.url}${chemin}`, {
        ...init,
        // Clé publique (« publishable » `sb_publishable_…` ou ancienne clé
        // « anon ») : TOUJOURS dans l'en-tête `apikey`. `Authorization` est
        // réservé au jeton de session du téléphone : les nouvelles clés ne
        // sont pas des JWT et seraient refusées (« Invalid JWT ») dans cet
        // en-tête.
        headers: {
          apikey: this.config.cleAnon,
          'Content-Type': 'application/json',
          ...(jeton ? { Authorization: `Bearer ${jeton}` } : {}),
          ...(init.headers ?? {}),
        },
      });
    } catch {
      throw new ErreurServeur('reseau', 'Serveur injoignable.');
    }
  }

  private enregistrer(r: ReponseAuth): void {
    if (!r.access_token || !r.refresh_token) {
      throw new ErreurServeur('session-requise', 'Session refusée par le serveur.');
    }
    const expiresAt = r.expires_at ?? Math.floor(this.maintenant() / 1000) + (r.expires_in ?? 3600);
    this.stockage.ecrire({ access_token: r.access_token, refresh_token: r.refresh_token, expires_at: expiresAt });
  }

  /** Crée la session anonyme si l'appareil n'en a pas encore (réseau requis). */
  async ouvrirSession(): Promise<void> {
    if (this.stockage.lire()) return;
    const rep = await this.requete('/auth/v1/signup', { method: 'POST', body: JSON.stringify({ data: {} }) });
    if (!rep.ok) {
      throw new ErreurServeur(
        rep.status === 429 ? 'autre' : 'session-requise',
        rep.status === 429 ? 'Trop de tentatives, réessayez plus tard.' : 'Ouverture de session refusée.',
      );
    }
    this.enregistrer((await rep.json()) as ReponseAuth);
  }

  private async rafraichir(): Promise<void> {
    this.rafraichissement ??= (async () => {
      try {
        const s = this.stockage.lire();
        if (!s) throw new ErreurServeur('session-requise', 'Session absente.');
        const rep = await this.requete('/auth/v1/token?grant_type=refresh_token', {
          method: 'POST',
          body: JSON.stringify({ refresh_token: s.refresh_token }),
        });
        if (!rep.ok) {
          if (rep.status >= 500) throw new ErreurServeur('autre', 'Serveur momentanément indisponible.');
          // Session révoquée ou expirée côté serveur : elle est oubliée.
          this.stockage.ecrire(null);
          throw new ErreurServeur('session-requise', 'Session expirée.');
        }
        this.enregistrer((await rep.json()) as ReponseAuth);
      } finally {
        this.rafraichissement = null;
      }
    })();
    return this.rafraichissement;
  }

  private async jetonValide(): Promise<string> {
    let s = this.stockage.lire();
    if (!s) throw new ErreurServeur('session-requise', 'Session absente.');
    if (s.expires_at * 1000 - this.maintenant() < 60_000) {
      await this.rafraichir();
      s = this.stockage.lire();
      if (!s) throw new ErreurServeur('session-requise', 'Session absente.');
    }
    return s.access_token;
  }

  private async rpc<T>(fonction: string, args: Record<string, unknown>, deuxiemeEssai = false): Promise<T> {
    const jeton = await this.jetonValide();
    const rep = await this.requete(`/rest/v1/rpc/${fonction}`, { method: 'POST', body: JSON.stringify(args) }, jeton);
    if (rep.status === 401 && !deuxiemeEssai) {
      await this.rafraichir();
      return this.rpc<T>(fonction, args, true);
    }
    if (!rep.ok) {
      let corps: { message?: string; details?: string | null; code?: string | null } = {};
      try {
        corps = (await rep.json()) as typeof corps;
      } catch {
        // corps illisible
      }
      const message = corps.message ?? '';
      if (CODES_CONNUS.has(message)) {
        let detail: Record<string, unknown> | null = null;
        try {
          detail = corps.details ? (JSON.parse(corps.details) as Record<string, unknown>) : null;
        } catch {
          detail = null;
        }
        throw new ErreurServeur(message as 'acces-refuse', message, detail);
      }
      if (rep.status === 401) throw new ErreurServeur('session-requise', 'Session expirée.');
      // SQLSTATE 22… : contenu illisible pour la base (ex. caractère nul).
      if (/^22[0-9A-Z]{3}$/.test(corps.code ?? '')) {
        throw new ErreurServeur('donnee-illisible', 'Contenu illisible pour le serveur.');
      }
      throw new ErreurServeur(
        rep.status >= 500 ? 'reseau' : 'autre',
        rep.status >= 500 ? 'Serveur momentanément indisponible.' : `Requête refusée (${rep.status}).`,
      );
    }
    // Fonction sans valeur de retour : 204, corps VIDE (ce n'est pas une erreur).
    const texte = await rep.text();
    return (texte === '' ? null : JSON.parse(texte)) as T;
  }

  async etatAcces(): Promise<EtatAccesServeur> {
    if (!this.aUneSession()) return { session: false, autorise: false, admin: false, admin_jusqua: null };
    return this.rpc<EtatAccesServeur>('etat_acces', {});
  }

  /** Inscription par lien individuel (la session anonyme est créée au besoin). */
  async inscrireAppareil(jeton: string, tourneeId: string | null) {
    await this.ouvrirSession();
    return this.rpc<{ ok: boolean; raison?: string }>('inscrire_appareil_tournee', { p_jeton: jeton, p_tournee: tourneeId });
  }

  async tourneesPourInscription(jeton: string) {
    await this.ouvrirSession();
    return this.rpc<ReponseTournees>('tournees_pour_inscription', { p_jeton: jeton });
  }

  tourneesAChoisir() {
    return this.rpc<ReponseTournees>('tournees_a_choisir', {});
  }

  choisirTournee(tourneeId: string) {
    return this.rpc<{ ok: boolean; raison?: string }>('choisir_tournee', { p_tournee: tourneeId });
  }

  async affecterTournee(userId: string, tourneeId: string): Promise<void> {
    await this.rpc<unknown>('admin_affecter_tournee', { p_user_id: userId, p_tournee: tourneeId });
  }

  async definirRole(userId: string, role: RoleTelephone, tourneeId: string | null): Promise<void> {
    await this.rpc<unknown>('admin_definir_role', { p_user_id: userId, p_role: role, p_tournee: tourneeId });
  }

  async ouvrirSessionAdmin(motDePasse: string) {
    await this.ouvrirSession();
    return this.rpc<{ ok: boolean; raison?: string; admin_jusqua?: string }>('admin_ouvrir_session', {
      p_mot_de_passe: motDePasse,
    });
  }

  async fermerSessionAdmin(): Promise<void> {
    await this.rpc('admin_fermer_session', {});
  }

  creerInvitation(libelle: string, role: RoleTelephone = 'facteur') {
    // Facteur : fonction d'origine (aussi disponible sur un serveur antérieur).
    if (role === 'facteur') {
      return this.rpc<{ jeton: string; expire_le: string }>('admin_creer_invitation', { p_libelle: libelle });
    }
    return this.rpc<{ jeton: string; expire_le: string }>('admin_creer_invitation_role', { p_libelle: libelle, p_role: role });
  }

  invitationUtilisee(empreinte: string) {
    return this.rpc<boolean>('admin_invitation_utilisee', { p_empreinte: empreinte });
  }

  listerAppareils() {
    return this.rpc<AppareilServeur[]>('admin_appareils', {});
  }

  async revoquerAppareil(userId: string): Promise<void> {
    await this.rpc('admin_revoquer_appareil', { p_user_id: userId });
  }

  async revoquerTous(): Promise<void> {
    await this.rpc('admin_revoquer_tous', {});
  }

  alertes() {
    return this.rpc<AlerteServeur[]>('admin_alertes', {});
  }

  supprimerTourneeDefinitivement(tourneeId: string) {
    return this.rpc<{ statut: string; destinataires?: number }>('admin_supprimer_tournee_definitivement', {
      p_tournee: tourneeId,
    });
  }

  fusionnerDestinataires(fusions: FusionServeur[]) {
    return this.rpc<ResultatFusionServeur[]>('admin_fusionner_destinataires', { p_fusions: fusions });
  }

  annulerFusionDestinataires(id: string, conserverRecentes: boolean) {
    return this.rpc<ResultatAnnulationFusion>('admin_annuler_fusion_destinataires', { p_id: id, p_conserver_recentes: conserverRecentes });
  }

  fusionsDestinataires(tourneeId: string | null) {
    return this.rpc<FusionHistorique[]>('admin_fusions_destinataires', { p_tournee: tourneeId });
  }

  changementsDepuis(curseur: number, limite: number, perimetre: string): Promise<PageChangements> {
    return this.rpc<PageChangements>('changements_depuis_v4', { p_curseur: curseur, p_limite: limite, p_perimetre: perimetre });
  }

  async appliquerOperations(lot: { operations: Operation[]; jetons_suppression: string[] }): Promise<ResultatOperation[]> {
    const r = await this.rpc<{ resultats: ResultatOperation[] }>('appliquer_operations', { p_lot: lot });
    return r.resultats;
  }

  autoriserSuppressionMassive(tourneeId: string, nombre: number) {
    return this.rpc<{ jeton: string }>('autoriser_suppression_massive', { p_tournee: tourneeId, p_nombre: nombre });
  }

  conflitsDepuis(id: number): Promise<ConflitServeur[]> {
    return this.rpc<ConflitServeur[]>('conflits_depuis', { p_id: id });
  }

  conflitsPresents(ids: number[]): Promise<number[]> {
    return this.rpc<number[]>('conflits_presents', { p_ids: ids });
  }

  supprimerConflits(ids: number[]): Promise<number> {
    return this.rpc<number>('admin_supprimer_conflits', { p_ids: ids });
  }
}
