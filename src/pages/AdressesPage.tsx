import { useEffect, useMemo, useState } from 'react';
import AvisTelechargement from '../components/AvisTelechargement';
import { useTourneeTelechargee } from '../sync/controleur';
import { ensurePersonsLoaded, usePersonsState } from '../db/personStore';
import { ensureRuesLoaded, useRues } from '../db/rueStore';
import { useBoites } from '../db/boiteStore';
import { useTourneeActive } from '../db/tourneeStore';
import { adressesDeLaTournee } from '../services/controle';
import { dateFr } from '../services/exportListes';
import { normalizeText } from '../utils/normalizeText';
import { BackIcon, ChevronRightIcon, ExportIcon, SearchIcon } from '../components/icons';

/**
 * MISE À JOUR PAR ADRESSE — liste des adresses de la tournée ACTIVE (jamais
 * d'une autre), triées par rue puis numéro, avec recherche instantanée.
 */
export default function AdressesPage() {
  const tournee = useTourneeActive();
  const personsState = usePersonsState();
  const rues = useRues();
  const toutesBoites = useBoites();
  const [recherche, setRecherche] = useState('');
  const tid = tournee?.id ?? '';

  useEffect(() => {
    ensurePersonsLoaded();
    ensureRuesLoaded();
  }, []);

  const pret = personsState.statut === 'pret' && personsState.tourneeId === tid;
  const telechargee = useTourneeTelechargee(tid);
  const adresses = useMemo(
    () =>
      pret
        ? adressesDeLaTournee(
            personsState.persons,
            toutesBoites.filter((b) => b.tourneeId === tid),
            rues,
          )
        : [],
    [pret, personsState.persons, toutesBoites, rues, tid],
  );
  const filtrees = useMemo(() => {
    const q = normalizeText(recherche);
    if (q === '') return adresses;
    return adresses.filter((a) => normalizeText(`${a.numero ?? ''} ${a.rue} ${a.adresse}`).includes(q));
  }, [adresses, recherche]);

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={() => (window.location.hash = '/')}>
          <BackIcon size={20} />
          <span>Recherche</span>
        </button>
        <span className="appbar-title">Vérification adresse</span>
        <button
          type="button"
          className="icon-btn appbar-action"
          aria-label="Exporter les listes"
          onClick={() => (window.location.hash = '/exporter')}
        >
          <ExportIcon size={19} />
        </button>
      </header>
      <div className="screen-body">
        <p className="db-tournee-ligne">
          Tournée <strong className="db-tournee-nom">{tournee?.nom ?? ''}</strong>
          {pret && ` · ${adresses.length} adresse${adresses.length > 1 ? 's' : ''}`}
        </p>
        <div className="search-field">
          <span className="search-field-icon">
            <SearchIcon size={20} />
          </span>
          <input
            className="search-input"
            type="search"
            inputMode="search"
            placeholder="Numéro ou nom de rue"
            aria-label="Rechercher une adresse"
            value={recherche}
            onChange={(e) => setRecherche(e.target.value)}
          />
        </div>
        <AvisTelechargement tourneeId={tid} nom={tournee?.nom} />
        {!pret ? (
          <p className="empty-note" role="status">
            Chargement…
          </p>
        ) : filtrees.length === 0 ? (
          telechargee && <p className="empty-note">Aucune adresse.</p>
        ) : (
          <ul className="adresses-liste">
            {filtrees.map((a) => {
              const enCours = a.nbVerifiees > 0 && a.nbVerifiees < a.nbBoites;
              const complet = a.nbBoites > 0 && a.nbVerifiees === a.nbBoites;
              return (
                <li key={a.cle}>
                  <button
                    type="button"
                    className="adresse-carte"
                    onClick={() => (window.location.hash = `/adresse/${encodeURIComponent(a.cle)}`)}
                  >
                    <span className="adresse-carte-texte">
                      <span className="adresse-carte-titre">{a.adresse}</span>
                      <span className="adresse-carte-sous">
                        {a.nbDestinataires} destinataire{a.nbDestinataires > 1 ? 's' : ''} · {a.nbBoites} boîte
                        {a.nbBoites > 1 ? 's' : ''}
                      </span>
                      {enCours && (
                        <span className="adresse-carte-etat is-encours">
                          Contrôle en cours : {a.nbVerifiees}/{a.nbBoites}
                        </span>
                      )}
                      {complet && <span className="adresse-carte-etat is-ok">Toutes les boîtes vérifiées</span>}
                      {a.dernierControleComplet && (
                        <span className="adresse-carte-date">
                          Dernier contrôle complet : {dateFr(a.dernierControleComplet)}
                        </span>
                      )}
                    </span>
                    <span className="reglages-chevron" aria-hidden="true">
                      <ChevronRightIcon size={18} />
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
