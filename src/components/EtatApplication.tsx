import { useEffect, type ReactNode } from 'react';
import { getDB } from '../db/connection';
import { useEtatBase } from '../db/messages';
import { chargerTournees, useTourneesState } from '../db/tourneeStore';
import { isDataLayerError } from '../db/errors';

interface Props {
  children: ReactNode;
  /** Action « Réessayer » : rechargement de l'application par défaut. */
  onReessayer?: () => void;
}

interface Ecran {
  titre: string;
  texte: string;
  attente?: boolean;
  action?: string;
  details?: string;
}

function recharger(): void {
  window.location.reload();
}

function detailsErreur(e: unknown): string | undefined {
  if (!e) return undefined;
  const parts: string[] = [];
  let courant: unknown = e;
  while (courant instanceof Error && parts.length < 4) {
    parts.push(courant.message);
    courant = (courant as Error & { cause?: unknown }).cause;
  }
  return parts.length > 0 ? parts.join(' — ') : String(e);
}

/**
 * Écran d'état de l'application, AVANT tout écran fonctionnel.
 *
 * Règle : une base en cours d'ouverture, de sauvegarde, de migration,
 * bloquée ou en échec n'est JAMAIS présentée comme une base vide
 * utilisable. Les messages ne conseillent jamais de supprimer
 * l'application, de vider le cache ni d'effacer des données.
 */
export default function EtatApplication({ children, onReessayer = recharger }: Props) {
  const base = useEtatBase();
  const tournees = useTourneesState();

  useEffect(() => {
    void getDB()
      .then(() => chargerTournees())
      .catch(() => {
        // L'état d'erreur est exposé par `useEtatBase` / `useTourneesState`.
      });
  }, []);

  const lectureSeule = base.phase === 'ecritures-bloquees';
  useEffect(() => {
    document.body.classList.toggle('app-lecture-seule', lectureSeule);
    return () => document.body.classList.remove('app-lecture-seule');
  }, [lectureSeule]);

  let ecran: Ecran | null = null;
  switch (base.phase) {
    case 'fermee':
    case 'ouverture':
      ecran = { titre: 'Chargement des données…', texte: 'Un instant.', attente: true };
      break;
    case 'sauvegarde':
      ecran = {
        titre: 'Sauvegarde de sécurité',
        texte:
          'Avant la mise à jour, une copie complète de vos données est enregistrée sur cet appareil. Ne fermez pas l’application.',
        attente: true,
      };
      break;
    case 'migration':
      ecran = {
        titre: 'Mise à jour de vos données',
        texte:
          'Vos destinataires et vos rues sont rattachés à la « Tournée principale ». Cela ne prend que quelques secondes. Ne fermez pas l’application.',
        attente: true,
      };
      break;
    case 'bloquee-par-autre-onglet':
      ecran = {
        titre: 'Mise à jour en attente',
        texte:
          'Tri Courrier est encore ouvert dans un autre onglet ou une autre fenêtre. Fermez-le : la mise à jour se terminera automatiquement. Vos données ne sont pas modifiées.',
        attente: true,
      };
      break;
    case 'remplacee':
      ecran = {
        titre: 'Nouvelle version disponible',
        texte: 'Une version plus récente de Tri Courrier a été ouverte. Rechargez pour continuer.',
        action: 'RECHARGER',
      };
      break;
    case 'echec': {
      const err = base.erreur;
      const details = detailsErreur(err);
      if (isDataLayerError(err, 'sauvegarde-echec')) {
        ecran = {
          titre: 'Mise à jour reportée',
          texte:
            'La copie de sécurité n’a pas pu être enregistrée, la mise à jour n’a donc pas été lancée. Vos données n’ont pas été modifiées.',
          action: 'RÉESSAYER',
          details,
        };
      } else if (isDataLayerError(err, 'migration-echec')) {
        ecran = {
          titre: 'Mise à jour annulée',
          texte:
            'Un contrôle de sécurité a détecté un problème : la mise à jour a été annulée et vos données sont restées exactement comme avant. Une copie de sécurité est conservée.',
          action: 'RÉESSAYER',
          details,
        };
      } else {
        ecran = {
          titre: 'Données momentanément inaccessibles',
          texte:
            'Tri Courrier n’arrive pas à ouvrir ses données sur cet appareil. Elles ne sont pas effacées.',
          action: 'RÉESSAYER',
          details,
        };
      }
      break;
    }
    case 'prete':
    case 'ecritures-bloquees':
      if (tournees.statut === 'chargement') {
        ecran = { titre: 'Chargement des données…', texte: 'Un instant.', attente: true };
      } else if (tournees.statut === 'erreur') {
        ecran = {
          titre: 'Données momentanément inaccessibles',
          texte: 'La liste des tournées n’a pas pu être chargée. Vos données ne sont pas effacées.',
          action: 'RÉESSAYER',
          details: detailsErreur(tournees.erreur),
        };
      }
      break;
  }

  if (ecran) {
    return (
      <div className="screen center-screen etat-app" role={ecran.action ? 'alert' : 'status'} aria-live="polite">
        <img src={`${import.meta.env.BASE_URL}logo.png`} alt="" className="home-logo" />
        {ecran.attente && <span className="etat-app-spinner" aria-hidden="true" />}
        <p className="big-note">{ecran.titre}</p>
        <p className="etat-app-texte">{ecran.texte}</p>
        {ecran.action && (
          <button type="button" className="btn btn-primary btn-lg btn-block" onClick={onReessayer}>
            {ecran.action}
          </button>
        )}
        {ecran.details && (
          <details className="etat-app-details">
            <summary>Détails techniques</summary>
            <p>{ecran.details}</p>
          </details>
        )}
      </div>
    );
  }

  return (
    <>
      {children}
      {lectureSeule && (
        <div className="lecture-seule-banner" role="alert">
          <strong>Lecture seule.</strong> Une incohérence a été détectée : les modifications
          sont suspendues, vos données sont conservées.{' '}
          <a href="#/database/tournees">Voir les détails</a>
        </div>
      )}
    </>
  );
}
