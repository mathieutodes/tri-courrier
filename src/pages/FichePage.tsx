import { useEffect, useMemo, useState } from 'react';
import { navigate } from '../App';
import { arePersonsLoaded, ensurePersonsLoaded, usePersonsState } from '../db/personStore';
import { areRuesLoaded, ensureRuesLoaded, useRues } from '../db/rueStore';
import { useTourneeActive } from '../db/tourneeStore';
import FormulaireDestinataire from '../components/FormulaireDestinataire';
import { BackIcon } from '../components/icons';
import { annoncerConfirmation } from '../utils/confirmation';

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
          <FormulaireDestinataire
            tourneeId={tourneeId}
            person={person}
            rues={rues}
            persons={persons}
            autoFocusRemarque={person !== undefined}
            onErreur={setMessage}
            onEnregistre={(texte) => {
              if (!personId) annoncerConfirmation(texte);
              navigate('search');
            }}
            onCancel={() => navigate('search')}
          />
        )}
      </div>
    </div>
  );
}
