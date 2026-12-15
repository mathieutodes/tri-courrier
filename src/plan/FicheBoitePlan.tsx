import type { BoiteVue } from '../services/controle';
import { formatReexpeditionPeriode, isReexpeditionActive } from '../utils/reexpedition';
import { useToday } from '../utils/useToday';

/** Informations COMPLÈTES d'une boîte du plan (toucher d'une case). */
export default function FicheBoitePlan({ boite, colonne, position }: { boite: BoiteVue; colonne: number; position: number }) {
  const today = useToday();
  const lieu = [
    boite.panneau !== null ? `Panneau ${boite.panneau}` : null,
    `Colonne ${colonne}`,
    `Position ${position}`,
    boite.logement ? `Logement ${boite.logement}` : null,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="plan-fiche">
      <p className="modal-text">{lieu}</p>
      {boite.occupants.length === 0 ? (
        <p className="empty-note">Boîte sans nom</p>
      ) : (
        <ul className="feuille-occupants">
          {boite.occupants.map((p) => {
            const reexp = isReexpeditionActive(p, today);
            const periode = formatReexpeditionPeriode(p.reexpeditionDebut, p.reexpeditionFin);
            return (
              <li key={p.id} className="plan-fiche-occupant">
                <span className="plan-fiche-nom">{p.prenom ? `${p.nom} ${p.prenom}` : p.nom}</span>
                {p.rfx === true && <span className="plan-fiche-statut is-rfx">RFX — ne pas distribuer dans la boîte</span>}
                {reexp && <span className="plan-fiche-statut is-reexp">Réexpédition{periode ? ` ${periode}` : ''}</span>}
                {p.logement && p.logement !== boite.logement && <span className="plan-fiche-detail">Logement {p.logement}</span>}
                {p.remarque && p.remarque.trim() !== '' && <span className="plan-fiche-detail">{p.remarque}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
