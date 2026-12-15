import { useMemo } from 'react';
import { useBoites, useColonnesPlan } from '../db/boiteStore';
import { usePersonsState } from '../db/personStore';
import { useTourneeActive } from '../db/tourneeStore';
import { boitesDeLAdresse, cleAdresse } from '../services/controle';
import type { Person } from '../types/person';
import { construirePlan, lignesDeLAdresse, localiserDestinataire } from './modele';
import PlanBoites from './PlanBoites';

/**
 * Plan affiché automatiquement sous le résultat de recherche, en lecture
 * seule : panneau sélectionné, boîte centrée et surlignée. Rien n'est
 * affiché si l'adresse n'a pas de plan, si la boîte n'y est pas positionnée
 * (jamais de surlignage approximatif) ou si le statut RFX est actif (le
 * résultat RFX reste prioritaire : rien n'incite à déposer dans la boîte).
 */
export default function PlanResultat({ person, rfx }: { person: Person; rfx: boolean }) {
  const tournee = useTourneeActive();
  const etat = usePersonsState();
  const boites = useBoites();
  const plans = useColonnesPlan();
  const tid = person.tourneeId ?? tournee?.id ?? '';
  const cle = cleAdresse(person.adresse);

  const lignes = useMemo(() => lignesDeLAdresse(plans, tid, cle), [plans, tid, cle]);
  const resultat = useMemo(() => {
    if (lignes.length === 0 || etat.statut !== 'pret') return null;
    const vues = boitesDeLAdresse(
      cle,
      etat.persons,
      boites.filter((b) => b.tourneeId === tid),
    );
    const plan = construirePlan(lignes, vues);
    const loc = localiserDestinataire(plan, person.id);
    return loc ? { plan, loc } : null;
  }, [lignes, etat, boites, tid, cle, person.id]);

  if (rfx || !resultat) return null;
  return (
    <div className="result-plan result-card-shell">
      <PlanBoites plan={resultat.plan} compact cible={resultat.loc.emplacement.boite?.cle ?? null} panneauInitial={resultat.loc.panneau.cle} />
    </div>
  );
}
