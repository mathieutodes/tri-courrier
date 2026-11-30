import { useEffect, useMemo, useState } from 'react';
import { navigate } from '../App';
import {
  addPersonSynced,
  arePersonsLoaded,
  ensurePersonsLoaded,
  updatePersonSynced,
  usePersonsState,
} from '../db/personStore';
import { areRuesLoaded, ensureRuesLoaded, useRues } from '../db/rueStore';
import { useTourneeActive } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import PersonForm from '../components/PersonForm';
import { BackIcon } from '../components/icons';
import type { PersonInput } from '../types/person';

interface Props {
  /** `null` : nouvelle fiche ; sinon, ID STABLE du destinataire à modifier. */
  personId: string | null;
}

/**
 * Page FACTEUR : ajouter ou modifier un destinataire (remarques,
 * réexpéditions…) dans la tournée active. Aucune suppression ici : elle est
 * réservée à l'administrateur (page ADMIN, contrôlée aussi par le serveur).
 */
export default function FichePage({ personId }: Props) {
  const tournee = useTourneeActive();
  const personsState = usePersonsState();
  const rues = useRues();
  // La tournée de CE formulaire est mémorisée à son ouverture.
  const [tourneeId] = useState(() => tournee?.id ?? '');
  const [message, setMessage] = useState<string | null>(null);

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
  const tourneeChangee = (tournee?.id ?? '') !== tourneeId;

  async function enregistrer(value: PersonInput) {
    try {
      if (person) await updatePersonSynced(tourneeId, { ...value, id: person.id });
      else await addPersonSynced(tourneeId, value);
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
        <p className="db-tournee-ligne">
          Tournée <strong className="db-tournee-nom">{tournee?.nom ?? ''}</strong>
        </p>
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
            rues={tourneeChangee ? [] : rues}
            persons={tourneeChangee ? [] : persons}
            onSubmit={(v) => void enregistrer(v)}
            onCancel={() => navigate('search')}
            autoFocusRemarque={person !== undefined}
          />
        )}
      </div>
    </div>
  );
}
