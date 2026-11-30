import { useEtatControleur } from '../sync/controleur';
import LogoMarque from './LogoMarque';

/**
 * Téléphone non inscrit ou révoqué, sans aucune donnée utilisable : aucune
 * saisie demandée au facteur, seulement l'explication. Le bouton ADMIN reste
 * accessible (l'administrateur peut inscrire ce téléphone en ouvrant sa session).
 */
export default function EcranVerrouille() {
  const s = useEtatControleur();
  return (
    <div className="screen center-screen">
      <LogoMarque className="home-logo" />
      <h1 className="home-title">
        TRI <span className="home-title-accent">COURRIER</span>
      </h1>
      <p className="etat-app-texte">
        {s.acces === 'revoque'
          ? 'Ce téléphone n’a plus accès aux tournées. Demandez un nouveau lien d’inscription à l’administrateur. Vos données et vos modifications en attente sont conservées.'
          : 'Ce téléphone n’est pas encore inscrit. Ouvrez le lien d’inscription fourni par l’administrateur.'}
      </p>
      {s.messageInscription && (
        <p className={s.messageInscription.ok ? 'etat-app-texte' : 'field-error'} role="status">
          {s.messageInscription.texte}
        </p>
      )}
      <button type="button" className="link-btn" onClick={() => (window.location.hash = '/admin')}>
        Administration
      </button>
    </div>
  );
}
