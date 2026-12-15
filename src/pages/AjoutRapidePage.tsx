import { useEffect, useMemo, useRef, useState } from 'react';
import { navigate } from '../App';
import { normaliserActif, versDestinataires, type Brouillon, type Etape } from '../ajoutRapide/modele';
import { useBrouillon } from '../ajoutRapide/useBrouillon';
import { useBoites } from '../db/boiteStore';
import type { ResultatImport } from '../db/database';
import { messageErreur } from '../db/messages';
import { ajoutRapideSynced, ensurePersonsLoaded, usePersonsState } from '../db/personStore';
import { ensureRuesLoaded, useRues } from '../db/rueStore';
import { useTourneeActive } from '../db/tourneeStore';
import { compterSynchronises, useEtatControleur } from '../sync/controleur';
import { LIBELLES, statutAffiche } from '../sync/libellesSync';
import { enregistrerPlanAjoutRapide } from '../plan/enregistrementAjout';
import EtapeAdresse from '../components/ajoutRapide/EtapeAdresse';
import EtapeOrganisation from '../components/ajoutRapide/EtapeOrganisation';
import EtapeRecap from '../components/ajoutRapide/EtapeRecap';
import EtapeSaisie from '../components/ajoutRapide/EtapeSaisie';
import { BackIcon } from '../components/icons';

const LIBELLES_ETAPES: Record<Etape, string> = {
  1: 'Choisir l’adresse',
  2: 'Organisation du tri',
  3: 'Saisie des noms',
  4: 'Récapitulatif et validation',
};

/**
 * AJOUT RAPIDE (facteurs, sans mot de passe ADMIN) : tous les destinataires
 * d'une adresse, saisis à la main et / ou reconnus sur photographie, dans
 * la tournée ACTIVE (mémorisée à l'ouverture). Brouillon sauvegardé en
 * continu ; enregistrement UNIQUE et atomique à la validation finale.
 */
export default function AjoutRapidePage() {
  const tournee = useTourneeActive();
  const [tourneeId] = useState(() => tournee?.id ?? '');
  // « NOUVEL AJOUT RAPIDE » après validation : parcours remonté à neuf.
  const [session, setSession] = useState(0);
  if (!tourneeId) {
    return (
      <div className="screen center-screen">
        <p className="big-note">Aucune tournée active.</p>
        <button type="button" className="btn btn-primary btn-lg" onClick={() => navigate('search')}>
          ACCUEIL
        </button>
      </div>
    );
  }
  return <Parcours key={session} tourneeId={tourneeId} onNouveau={() => setSession((n) => n + 1)} />;
}

function EnTete({ etape, tourneeNom, onRetour }: { etape: Etape | null; tourneeNom: string; onRetour: () => void }) {
  return (
    <header className="appbar ar-appbar">
      <div className="ar-appbar-ligne">
        <button type="button" className="appbar-back" onClick={onRetour}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">AJOUT RAPIDE</span>
        <span className="ar-appbar-tournee" title="Tournée">
          {tourneeNom}
        </span>
      </div>
      {etape !== null && (
        <>
          <div className="ar-progression" aria-hidden="true">
            {[1, 2, 3, 4].map((i) => (
              <span key={i} className={i <= etape ? 'ar-fait' : ''} />
            ))}
          </div>
          <p className="ar-etape" aria-live="polite">
            Étape {etape} sur 4 · {LIBELLES_ETAPES[etape]}
          </p>
        </>
      )}
    </header>
  );
}

function Parcours({ tourneeId, onNouveau }: { tourneeId: string; onNouveau: () => void }) {
  const tournee = useTourneeActive();
  const { etat, maj, reprendre, recommencer, terminer, erreurSauvegarde } = useBrouillon(tourneeId);
  const personsState = usePersonsState();
  const rues = useRues();
  const toutesBoites = useBoites();
  const [confirmerAbandon, setConfirmerAbandon] = useState(false);
  const [enCours, setEnCours] = useState(false);
  const verrou = useRef(false);
  const [erreur, setErreur] = useState<string | null>(null);
  const [notePlan, setNotePlan] = useState<string | null>(null);
  const [resultat, setResultat] = useState<ResultatImport | null>(null);
  const tourneeChangee = (tournee?.id ?? '') !== tourneeId;

  useEffect(() => {
    ensurePersonsLoaded();
    ensureRuesLoaded();
  }, []);

  const pret = personsState.statut === 'pret' && personsState.tourneeId === tourneeId;
  const persons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const boites = useMemo(() => toutesBoites.filter((x) => x.tourneeId === tourneeId), [toutesBoites, tourneeId]);

  // Défilement en haut à chaque changement d'étape.
  const etapeCourante = etat.statut === 'pret' ? etat.brouillon.etape : null;
  useEffect(() => {
    window.scrollTo?.(0, 0);
  }, [etapeCourante]);

  const allerEtape = (etape: Etape) => maj((x) => (etape === 3 ? { ...normaliserActif(x), etape } : { ...x, etape }));

  async function valider(b: Brouillon) {
    if (verrou.current) return; // jamais de double validation
    verrou.current = true;
    setEnCours(true);
    setErreur(null);
    try {
      const r = await ajoutRapideSynced(tourneeId, versDestinataires(b));
      // Plan des boîtes (facultatif) : APRÈS les destinataires ; un échec ne
      // retire jamais un destinataire enregistré.
      let plan: string | null = null;
      if (b.plan?.actif) {
        plan = await enregistrerPlanAjoutRapide(b, tourneeId)
          .then((n) =>
            n === null ? null : n > 0 ? `Plan des boîtes enregistré · ${n} nom${n > 1 ? 's' : ''} à positionner (VÉRIFICATION ADRESSE).` : 'Plan des boîtes enregistré.',
          )
          .catch((e: unknown) => `Le plan des boîtes n’a pas pu être enregistré (${messageErreur(e)}). Les destinataires le sont : créez le plan depuis VÉRIFICATION ADRESSE.`);
      }
      setNotePlan(plan);
      // Enregistrement local complet : le brouillon peut disparaître.
      await terminer().catch(() => {});
      setResultat(r);
    } catch (e) {
      setErreur(`${messageErreur(e)} Votre saisie est conservée dans le brouillon.`);
      verrou.current = false;
    } finally {
      setEnCours(false);
    }
  }

  if (resultat) {
    return <CompteRendu resultat={resultat} tourneeNom={tournee?.nom ?? ''} onNouveau={onNouveau} notePlan={notePlan} />;
  }

  const retour = () => {
    if (etat.statut === 'pret' && etat.brouillon.etape > 1 && !enCours) allerEtape((etat.brouillon.etape - 1) as Etape);
    else navigate('search');
  };

  return (
    <div className="screen ar-ecran">
      <EnTete etape={etapeCourante} tourneeNom={tournee?.nom ?? ''} onRetour={retour} />
      <div className="screen-body">
        {tourneeChangee && (
          <p className="field-error" role="alert">
            La tournée active a changé depuis l’ouverture de l’ajout rapide : il ne peut plus être enregistré ici. Le brouillon reste conservé pour sa tournée.
          </p>
        )}
        {erreurSauvegarde && (
          <p className="ar-avertissement" role="alert">
            Le brouillon n’a pas pu être sauvegardé sur ce téléphone. La saisie continue, mais elle serait perdue en fermant l’application.
          </p>
        )}

        {etat.statut === 'chargement' || (etat.statut === 'pret' && !pret && personsState.statut !== 'erreur') ? (
          <p className="empty-note" role="status">
            Chargement…
          </p>
        ) : personsState.statut === 'erreur' ? (
          <p className="empty-note" role="alert">
            Les destinataires n’ont pas pu être chargés. Vos données ne sont pas effacées.
          </p>
        ) : etat.statut === 'reprise' ? (
          <div className="card ar-carte">
            <span className="form-card-title">Brouillon en cours</span>
            <p className="ar-adresse-texte">{etat.trouve.adresse?.adresse ?? 'Adresse non choisie'}</p>
            <p className="ar-detail">
              {etat.trouve.entrees.length} nom{etat.trouve.entrees.length > 1 ? 's' : ''} saisi{etat.trouve.entrees.length > 1 ? 's' : ''} · étape {etat.trouve.etape} sur 4 · modifié le{' '}
              {new Date(etat.trouve.majLe).toLocaleString('fr-FR', { dateStyle: 'short', timeStyle: 'short' })}
            </p>
            <button type="button" className="btn btn-primary btn-lg btn-block" onClick={reprendre}>
              REPRENDRE LA SAISIE
            </button>
            <button type="button" className="btn btn-secondary btn-block" onClick={() => setConfirmerAbandon(true)}>
              NOUVEL AJOUT RAPIDE
            </button>
          </div>
        ) : etat.statut === 'pret' ? (
          <>
            {etat.brouillon.etape === 1 && (
              <EtapeAdresse
                persons={persons}
                boites={boites}
                rues={rues}
                choisie={etat.brouillon.adresse}
                onChoisir={(adresse) => maj((x) => ({ ...x, adresse }))}
                onContinuer={() => allerEtape(2)}
              />
            )}
            {etat.brouillon.etape === 2 && <EtapeOrganisation brouillon={etat.brouillon} maj={maj} onCommencer={() => allerEtape(3)} />}
            {etat.brouillon.etape === 3 && <EtapeSaisie brouillon={etat.brouillon} maj={maj} onTerminer={() => allerEtape(4)} />}
            {etat.brouillon.etape === 4 && (
              <EtapeRecap
                brouillon={etat.brouillon}
                persons={persons}
                enCours={enCours}
                erreur={erreur}
                onModifier={() => allerEtape(3)}
                onValider={() => void valider(etat.brouillon)}
              />
            )}
            {etat.brouillon.etape < 4 && (etat.brouillon.adresse || etat.brouillon.entrees.length > 0) && (
              <button type="button" className="btn btn-ghost btn-block ar-abandon" onClick={() => setConfirmerAbandon(true)}>
                Abandonner ce brouillon
              </button>
            )}
          </>
        ) : null}
      </div>

      {confirmerAbandon && (
        <div className="modal-backdrop" onClick={() => setConfirmerAbandon(false)}>
          <div className="modal" role="dialog" aria-label="Abandonner le brouillon" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              Abandonner le brouillon en cours ? Les noms saisis et non validés seront perdus. Les destinataires déjà enregistrés ne changent pas.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmerAbandon(false)}>
                GARDER
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  setConfirmerAbandon(false);
                  void recommencer();
                }}
              >
                ABANDONNER
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function CompteRendu({
  resultat: r,
  tourneeNom,
  onNouveau,
  notePlan,
}: {
  resultat: ResultatImport;
  tourneeNom: string;
  onNouveau: () => void;
  notePlan: string | null;
}) {
  const etat = useEtatControleur();
  const [envoyes, setEnvoyes] = useState(0);
  useEffect(() => {
    let actif = true;
    compterSynchronises(r.ids)
      .then((n) => actif && setEnvoyes(n))
      .catch(() => {});
    return () => {
      actif = false;
    };
  }, [r.ids, etat.sync]);
  const sync =
    etat.mode === 'local'
      ? 'Enregistré sur ce téléphone (synchronisation non configurée).'
      : `${LIBELLES[statutAffiche(etat)]} · ${envoyes} / ${r.ids.length} enregistré${r.ids.length > 1 ? 's' : ''} sur le serveur`;

  return (
    <div className="screen ar-ecran">
      <header className="appbar">
        <span className="appbar-title">AJOUT RAPIDE · Terminé</span>
      </header>
      <div className="screen-body">
        <div className="card ar-carte">
          <span className="form-card-title">{tourneeNom}</span>
          <ul className="ar-detail-liste ar-compte-rendu">
            <li>Destinataires ajoutés : <strong>{r.count}</strong></li>
            <li>Destinataires existants enrichis : <strong>{r.enrichies}</strong></li>
            <li>Doublons fusionnés (jamais dupliqués) : <strong>{r.fusion.doublonsFusionnes}</strong></li>
            {r.ruesCreated > 0 && <li>Nouvelle rue créée : <strong>{r.ruesCreated}</strong></li>}
            <li>Conflits à vérifier : <strong>{r.fusion.conflits.length}</strong></li>
            {notePlan && <li>{notePlan}</li>}
            <li>Synchronisation : {sync}</li>
          </ul>
        </div>
        {r.fusion.conflits.length > 0 && (
          <div className="card ar-carte ar-conflits">
            <span className="form-card-title">Conflits</span>
            {r.fusion.conflits.map((c, i) => (
              <p key={i} className="ar-raisons">
                {c.destinataire} : {c.detail}
              </p>
            ))}
          </div>
        )}
        <button type="button" className="btn btn-primary btn-lg btn-block" onClick={() => navigate('search')}>
          RETOUR À L’ACCUEIL
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-block"
          onClick={onNouveau}
        >
          NOUVEL AJOUT RAPIDE
        </button>
      </div>
    </div>
  );
}
