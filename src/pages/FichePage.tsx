import { useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../App';
import { getPersons, getRues } from '../db/database';
import {
  addPersonDansTournee,
  addPersonSynced,
  arePersonsLoaded,
  ensurePersonsLoaded,
  updatePersonSynced,
  usePersonsState,
} from '../db/personStore';
import { areRuesLoaded, ensureRuesLoaded, useRues } from '../db/rueStore';
import { useTourneeActive, useTourneesState } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import PersonForm from '../components/PersonForm';
import { BackIcon } from '../components/icons';
import type { Person, PersonInput } from '../types/person';
import type { Rue } from '../types/rue';
import { annoncerConfirmation } from '../utils/confirmation';
import { cleDoublon } from '../utils/doublons';

/** « 21 » et « Tournée 21 » donnent tous deux « la tournée 21 ». */
function laTournee(nom: string): string {
  return `la tournée ${nom.replace(/^tourn[ée]e\s+/i, '')}`;
}

interface Props {
  /** `null` : nouvelle fiche ; sinon, ID STABLE du destinataire à modifier. */
  personId: string | null;
}

/**
 * Page FACTEUR : ajouter ou modifier un destinataire (remarques,
 * réexpéditions…). Ajout : dans la tournée choisie en haut du formulaire
 * (l'active par défaut, qui ne change jamais ici) ; modification : dans la
 * tournée active. Aucune suppression ici : elle est réservée à
 * l'administrateur (page ADMIN, contrôlée aussi par le serveur).
 */
export default function FichePage({ personId }: Props) {
  const tournee = useTourneeActive();
  const personsState = usePersonsState();
  const rues = useRues();
  // La tournée de CE formulaire est mémorisée à son ouverture.
  const [tourneeId] = useState(() => tournee?.id ?? '');
  const [message, setMessage] = useState<string | null>(null);
  const { tournees } = useTourneesState();
  // Ajout dans une AUTRE tournée que celle de l'ouverture : son identifiant,
  // ses rues et ses destinataires changent ensemble, jamais mélangés.
  const [autre, setAutre] = useState<{ id: string; rues: Rue[]; persons: Person[] } | null>(null);
  const [doublon, setDoublon] = useState<{ destinationId: string; value: PersonInput } | null>(null);
  const demande = useRef(0);
  const enCours = useRef(false);
  const destinationId = autre?.id ?? tourneeId;
  const nomDestination = tournees.find((t) => t.id === destinationId)?.nom ?? '';

  useEffect(() => {
    ensurePersonsLoaded();
    ensureRuesLoaded();
  }, []);

  // Le formulaire n'est monté qu'une fois personnes ET rues chargées (il
  // résout la rue de la fiche une seule fois, à son montage) ; ensuite il
  // reste monté (ajustement d'état pendant le rendu, motif React).
  const pret = personsState.statut === 'pret' && personsState.tourneeId === tourneeId;
  const [formulairePret, setFormulairePret] = useState(() => pret && arePersonsLoaded() && areRuesLoaded());
  if (!formulairePret && pret && areRuesLoaded()) setFormulairePret(true);
  const chargement = !formulairePret;

  const persons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const person = personId ? persons.find((p) => p.id === personId) : undefined;
  const tourneeChangee = autre === null && (tournee?.id ?? '') !== tourneeId;

  async function choisirDestination(id: string) {
    const numero = ++demande.current;
    setMessage(null);
    if (id === tourneeId) {
      setAutre(null);
      return;
    }
    try {
      // Lecture locale (IndexedDB) : fonctionne hors connexion.
      const [ruesDest, personsDest] = await Promise.all([getRues(id), getPersons(id)]);
      if (numero === demande.current) setAutre({ id, rues: ruesDest, persons: personsDest });
    } catch (e) {
      if (numero === demande.current) setMessage(messageErreur(e));
    }
  }

  async function ajouter(destId: string, value: PersonInput, doublonAccepte = false) {
    if (enCours.current) return;
    enCours.current = true;
    setDoublon(null);
    try {
      if (!doublonAccepte) {
        const cle = cleDoublon(value.nom, value.prenom, value.adresse);
        const existants = await getPersons(destId);
        if (existants.some((p) => cleDoublon(p.nom, p.prenom, p.adresse) === cle)) {
          setDoublon({ destinationId: destId, value });
          return;
        }
      }
      if (destId === tourneeId) await addPersonSynced(destId, value);
      else await addPersonDansTournee(destId, value);
      annoncerConfirmation(
        `Destinataire ajouté à ${laTournee(tournees.find((t) => t.id === destId)?.nom ?? '')}`,
      );
      navigate('search');
    } catch (e) {
      // La saisie reste affichée, avec l'explication.
      setMessage(messageErreur(e));
    } finally {
      enCours.current = false;
    }
  }

  async function enregistrer(value: PersonInput) {
    if (!person) return ajouter(destinationId, value);
    try {
      await updatePersonSynced(tourneeId, { ...value, id: person.id });
    } catch (e) {
      // La saisie reste affichée, avec l'explication.
      setMessage(messageErreur(e));
      return;
    }
    navigate('search');
  }

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={() => navigate('search')}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">{personId ? 'Modifier la fiche' : 'Ajouter un destinataire'}</span>
      </header>
      <div className="screen-body">
        {personId && (
          <p className="db-tournee-ligne">
            Tournée <strong className="db-tournee-nom">{tournee?.nom ?? ''}</strong>
          </p>
        )}
        {tourneeChangee && (
          <p className="field-error" role="alert">
            La tournée active a changé depuis l’ouverture de ce formulaire : il ne peut plus être
            enregistré. Votre saisie reste affichée.
          </p>
        )}
        {message && (
          <p className="field-error" role="alert">
            {message}
          </p>
        )}
        {personsState.statut === 'erreur' ? (
          <p className="empty-note" role="alert">
            Les destinataires n’ont pas pu être chargés. Vos données ne sont pas effacées.
          </p>
        ) : chargement ? (
          <p className="empty-note" role="status">
            Chargement…
          </p>
        ) : personId && !person ? (
          <p className="empty-note">Cette fiche n’existe plus dans la tournée « {tournee?.nom} ».</p>
        ) : (
          <PersonForm
            initial={person}
            rues={autre ? autre.rues : tourneeChangee ? [] : rues}
            persons={autre ? autre.persons : tourneeChangee ? [] : persons}
            onSubmit={(v) => void enregistrer(v)}
            onCancel={() => navigate('search')}
            autoFocusRemarque={person !== undefined}
            destination={
              person
                ? undefined
                : { id: destinationId, tournees, onChange: (id) => void choisirDestination(id) }
            }
          />
        )}
      </div>

      {doublon && (
        <div className="modal-backdrop" onClick={() => setDoublon(null)}>
          <div className="modal" role="dialog" aria-label="Doublon possible" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              {[doublon.value.nom, doublon.value.prenom].filter(Boolean).join(' ')} existe déjà à cette
              adresse dans {laTournee(nomDestination)}.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setDoublon(null)}>
                ANNULER
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void ajouter(doublon.destinationId, doublon.value, true)}
              >
                AJOUTER QUAND MÊME
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
