import { useRef, useState } from 'react';
import { lireBoites } from '../db/boiteStore';
import { getPersons, getRues } from '../db/database';
import { messageErreur } from '../db/messages';
import { addPersonDansTournee, addPersonSynced, updatePersonSynced } from '../db/personStore';
import { useTourneeActive, useTourneesState } from '../db/tourneeStore';
import { useEtatControleur } from '../sync/controleur';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { cleDoublon } from '../utils/doublons';
import { memeEmplacement } from '../utils/emplacement';
import PersonForm from './PersonForm';

/** « 21 » et « Tournée 21 » donnent tous deux « la tournée 21 ». */
function laTournee(nom: string): string {
  return `la tournée ${nom.replace(/^tourn[ée]e\s+/i, '')}`;
}

interface Props {
  /** Tournée mémorisée à l'ouverture du formulaire. */
  tourneeId: string;
  /** Fiche à modifier ; absente : ajout. */
  person?: Person;
  /** Rues et destinataires chargés de la tournée ACTIVE. */
  rues: Rue[];
  persons: Person[];
  autoFocusRemarque?: boolean;
  onErreur: (message: string | null) => void;
  onEnregistre: (message: string) => void;
  onCancel: () => void;
}

type Question =
  | { type: 'doublon'; destinationId: string; value: PersonInput }
  | { type: 'boite'; id: string; value: PersonInput; doublonAccepte?: boolean }
  // Modification qui rend la fiche identique à une autre (même nom, prénom
  // et adresse) : cause reproductible de doublons, signalée sans bloquer.
  | { type: 'doublon-modif'; id: string; value: PersonInput; fiche: Person };

/**
 * Ajout / modification d'un destinataire : logique COMMUNE au formulaire des
 * facteurs et à celui de l'ADMIN.
 *  - ajout : tournée de destination au choix (l'active ne change jamais),
 *    doublons vérifiés dans la destination ;
 *  - modification : rattachement à la boîte aux lettres conservé tant que
 *    l'emplacement reste compatible, sinon retiré après confirmation
 *    seulement. La boîte et ses autres occupants ne sont jamais modifiés.
 */
export default function FormulaireDestinataire({
  tourneeId,
  person,
  rues,
  persons,
  autoFocusRemarque,
  onErreur,
  onEnregistre,
  onCancel,
}: Props) {
  const tournee = useTourneeActive();
  const { tournees } = useTourneesState();
  // Facteur : SA tournée. Rouleur : la tournée ACTIVE choisie à l'accueil
  // (jamais une autre par erreur depuis ce formulaire).
  const { tourneeFixe, rouleur } = useEtatControleur();
  // Ajout dans une AUTRE tournée que celle de l'ouverture : son identifiant,
  // ses rues et ses destinataires changent ensemble, jamais mélangés.
  const [autre, setAutre] = useState<{ id: string; rues: Rue[]; persons: Person[] } | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const demande = useRef(0);
  const enCours = useRef(false);
  const destinationId = autre?.id ?? tourneeId;
  const tourneeChangee = autre === null && (tournee?.id ?? '') !== tourneeId;
  const nomDe = (id: string) => tournees.find((t) => t.id === id)?.nom ?? '';
  // Version la plus récente de la fiche (synchronisée pendant la saisie).
  const actuelle = person && (persons.find((p) => p.id === person.id) ?? person);

  async function choisirDestination(id: string) {
    const numero = ++demande.current;
    onErreur(null);
    if (id === tourneeId) {
      setAutre(null);
      return;
    }
    try {
      // Lecture locale (IndexedDB) : fonctionne hors connexion.
      const [ruesDest, personsDest] = await Promise.all([getRues(id), getPersons(id)]);
      if (numero === demande.current) setAutre({ id, rues: ruesDest, persons: personsDest });
    } catch (e) {
      if (numero === demande.current) onErreur(messageErreur(e));
    }
  }

  /** Une seule écriture à la fois ; en cas d'échec la saisie reste affichée. */
  async function executer(travail: () => Promise<void>) {
    if (enCours.current) return;
    enCours.current = true;
    setQuestion(null);
    try {
      await travail();
    } catch (e) {
      onErreur(messageErreur(e));
    } finally {
      enCours.current = false;
    }
  }

  async function ajouter(destId: string, value: PersonInput, doublonAccepte = false) {
    if (!doublonAccepte) {
      const cle = cleDoublon(value.nom, value.prenom, value.adresse);
      const existants = await getPersons(destId);
      if (existants.some((p) => cleDoublon(p.nom, p.prenom, p.adresse) === cle)) {
        setQuestion({ type: 'doublon', destinationId: destId, value });
        return;
      }
    }
    if (destId === tourneeId) await addPersonSynced(destId, value);
    else await addPersonDansTournee(destId, value);
    onEnregistre(`Destinataire ajouté à ${laTournee(nomDe(destId))}`);
  }

  async function modifier(fiche: Person, value: PersonInput, doublonAccepte = false) {
    const cle = cleDoublon(value.nom, value.prenom, value.adresse);
    if (!doublonAccepte && cle !== cleDoublon(fiche.nom, fiche.prenom, fiche.adresse)) {
      const existants = await getPersons(tourneeId);
      if (existants.some((p) => p.id !== fiche.id && cleDoublon(p.nom, p.prenom, p.adresse) === cle)) {
        setQuestion({ type: 'doublon-modif', id: fiche.id, value, fiche });
        return;
      }
    }
    // Emplacement réellement changé : la boîte actuelle convient-elle encore ?
    // (Boîte pas encore reçue sur ce téléphone : considérée incompatible.)
    if (fiche.boiteId && !memeEmplacement(value, fiche)) {
      const boite = (await lireBoites(tourneeId)).find((b) => b.id === fiche.boiteId);
      if (!boite || !memeEmplacement(value, boite)) {
        setQuestion({ type: 'boite', id: fiche.id, value });
        return;
      }
    }
    await enregistrerModification({ ...value, id: fiche.id });
  }

  async function enregistrerModification(fiche: Person) {
    // `boiteId` absent : rattachement conservé par la couche de données.
    await updatePersonSynced(tourneeId, fiche);
    onEnregistre('Modifications enregistrées.');
  }

  function confirmer(q: Question) {
    void executer(() =>
      q.type === 'doublon'
        ? ajouter(q.destinationId, q.value, true)
        : q.type === 'doublon-modif'
          ? modifier(q.fiche, q.value, true)
          : enregistrerModification({ ...q.value, id: q.id, boiteId: null }),
    );
  }

  return (
    <>
      {tourneeChangee && (
        <p className="field-error" role="alert">
          La tournée active a changé depuis l’ouverture de ce formulaire : il ne peut plus être
          enregistré. Votre saisie reste affichée.
        </p>
      )}
      <PersonForm
        initial={actuelle}
        // Jamais les rues / adresses d'une autre tournée que la destination.
        rues={autre ? autre.rues : tourneeChangee ? [] : rues}
        persons={autre ? autre.persons : tourneeChangee ? [] : persons}
        onSubmit={(v) => void executer(() => (actuelle ? modifier(actuelle, v) : ajouter(destinationId, v)))}
        onCancel={onCancel}
        autoFocusRemarque={autoFocusRemarque}
        destination={
          person
            ? undefined
            : {
                id: destinationId,
                tournees,
                onChange: (id) => void choisirDestination(id),
                verrouillee: !!tourneeFixe || rouleur,
              }
        }
      />
      {question && (
        <div className="modal-backdrop" onClick={() => setQuestion(null)}>
          <div
            className="modal"
            role="dialog"
            aria-label={question.type === 'boite' ? 'Boîte aux lettres' : 'Doublon possible'}
            onClick={(e) => e.stopPropagation()}
          >
            <p className="modal-text">
              {question.type === 'doublon'
                ? `${[question.value.nom, question.value.prenom].filter(Boolean).join(' ')} existe déjà à cette adresse dans ${laTournee(nomDe(question.destinationId))}.`
                : question.type === 'doublon-modif'
                  ? `Une autre fiche ${[question.value.nom, question.value.prenom].filter(Boolean).join(' ')} existe déjà à cette adresse. Enregistrer créera un doublon : s’il s’agit de la même personne, utilisez plutôt « Gérer les doublons » pour fusionner les deux fiches sans perdre d’information.`
                  : 'Le nouvel emplacement ne correspond plus à la boîte aux lettres de ce destinataire. Il sera détaché de cette boîte ; la boîte et ses autres occupants ne changent pas.'}
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setQuestion(null)}>
                ANNULER
              </button>
              <button type="button" className="btn btn-primary" onClick={() => confirmer(question)}>
                {question.type === 'doublon' ? 'AJOUTER QUAND MÊME' : question.type === 'doublon-modif' ? 'ENREGISTRER QUAND MÊME' : 'DÉTACHER ET ENREGISTRER'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
