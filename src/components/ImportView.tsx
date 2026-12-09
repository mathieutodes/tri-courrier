import { useEffect, useMemo, useRef, useState } from 'react';
import { getPersons, type DestinationImport, type ResultatImport } from '../db/database';
import { messageErreur } from '../db/messages';
import { importerDansTourneeSynced } from '../db/personStore';
import { useTourneesState } from '../db/tourneeStore';
import {
  ErreurFichierImport,
  construireApercuGlobal,
  lireFichierImport,
  type FichierImport,
  type ImportPreview,
} from '../services/importExport';
import { compterSynchronises, synchroniserMaintenant, useEtatControleur } from '../sync/controleur';
import { LIBELLES, statutAffiche } from '../sync/libellesSync';
import type { Person } from '../types/person';
import { LONGUEUR_MAX_NOM_TOURNEE } from '../types/tournee';
import { cleanStored, normalizeText } from '../utils/normalizeText';
import { BackIcon } from './icons';

const NOUVELLE = '__nouvelle__';
/** Lignes à problème affichées par fichier (le compte, lui, est toujours complet). */
const LIGNES_AFFICHEES = 200;

export const FORMATS_IMPORT =
  '.csv,text/csv,.json,application/json,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

const LIBELLES_TYPE: Record<FichierImport['type'], string> = {
  csv: 'fichier CSV',
  xlsx: 'classeur Excel',
  'json-v1': 'fichier JSON',
  'json-tournee': 'export JSON de tournée',
  'json-sauvegarde-migration': 'copie de sécurité de mise à jour',
};

/** Fichier sélectionné : en attente de lecture, lu, ou refusé (`erreur`). */
interface Selection {
  cle: number;
  source: File;
  fichier: FichierImport | null;
  erreur: string | null;
}

interface Rapport {
  resultat: ResultatImport;
  destination: string;
  fichiers: number;
  fichiersIllisibles: number;
  invalides: number;
}

interface Props {
  fichiersInitiaux: File[];
  onAnnuler: () => void;
  onTermine: () => void;
}

let prochaineCle = 0;
const selectionner = (fichiers: File[]): Selection[] =>
  fichiers.map((source) => ({ cle: ++prochaineCle, source, fichier: null, erreur: null }));

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? 's' : ''}`;
}

function Progression({ faits, total, libelle }: { faits: number; total: number; libelle: string }) {
  return (
    <div role="status">
      <p className="hint">
        {libelle} {faits} / {total}
      </p>
      <div className="barre" role="progressbar" aria-label={libelle} aria-valuenow={faits} aria-valuemin={0} aria-valuemax={total}>
        <span style={{ width: `${total > 0 ? Math.round((faits * 100) / total) : 0}%` }} />
      </div>
    </div>
  );
}

/** Lignes invalides et doublons d'un fichier. */
function LignesSignalees({ type, apercu }: { type: FichierImport['type']; apercu: ImportPreview }) {
  const lignes = apercu.rows.filter((r) => r.status !== 'valid');
  if (lignes.length === 0) return null;
  // Les lignes invalides d'abord : un long lot de doublons ne doit pas les masquer.
  const triees = [...lignes.filter((r) => r.status === 'invalid'), ...lignes.filter((r) => r.status === 'duplicate')];
  return (
    <div className="import-rows">
      {triees.slice(0, LIGNES_AFFICHEES).map((r) => (
        <div key={r.line} className={`import-row import-row-${r.status}`}>
          <span className="import-row-line">
            {type === 'csv' || type === 'xlsx' ? 'Ligne' : 'Entrée'} {r.line}
          </span>{' '}
          <span>
            {r.display.nom} {r.display.prenom} — {r.display.adresse}
          </span>
          <span className="import-row-tag">{r.status === 'duplicate' ? 'doublon fusionné' : 'invalide'}</span>
          {r.errors.length > 0 && <span className="import-row-errors">{r.errors.join(' ')}</span>}
        </div>
      ))}
      {triees.length > LIGNES_AFFICHEES && <p className="hint">… et {triees.length - LIGNES_AFFICHEES} autres.</p>}
    </div>
  );
}

/** Compte rendu : ce qui est sur ce téléphone, et ce que le serveur a réellement accepté. */
function CompteRendu({ rapport, onTermine }: { rapport: Rapport; onTermine: () => void }) {
  const etat = useEtatControleur();
  const { resultat: r } = rapport;
  const aEnvoyer = r.ids.length;
  const [envoyes, setEnvoyes] = useState(0);
  useEffect(() => {
    let annule = false;
    compterSynchronises(r.ids)
      .then((n) => {
        if (!annule) setEnvoyes(n);
      })
      .catch(() => {});
    return () => {
      annule = true;
    };
  }, [r.ids, etat.sync]);

  return (
    <div className="screen">
      <header className="appbar">
        <span className="appbar-title">Import terminé</span>
      </header>
      <div className="screen-body">
        <p className="db-tournee-ligne">
          « {rapport.destination} »{r.tourneeCreee ? ' (nouvelle tournée)' : ''}
        </p>
        <ul className="import-summary">
          <li>Fichiers traités : {rapport.fichiers}</li>
          {rapport.fichiersIllisibles > 0 && <li>Fichiers non importés (illisibles) : {rapport.fichiersIllisibles}</li>}
          <li>Nouveaux destinataires : {r.count}</li>
          <li>Fiches existantes enrichies : {r.enrichies}</li>
          <li>Doublons fusionnés : {r.fusion.doublonsFusionnes}</li>
          <li>Statuts RFX activés : {r.fusion.rfxActives}</li>
          <li>Réexpéditions activées : {r.fusion.reexpeditionsActivees}</li>
          {r.fusion.conflits.length > 0 && <li>Conflits à vérifier : {r.fusion.conflits.length}</li>}
          <li>Destinataires non importés (invalides) : {rapport.invalides}</li>
          <li>Nouvelles rues créées : {r.ruesCreated}</li>
        </ul>
        <div className="form-card card">
          <span className="form-card-title">Synchronisation</span>
          <p className="etat-base-ligne">Enregistrés sur ce téléphone : {aEnvoyer}</p>
          {etat.mode === 'local' ? (
            <p className="etat-base-ligne">Aucun serveur : données conservées sur ce téléphone uniquement.</p>
          ) : (
            <>
              <p className="etat-base-ligne">
                Synchronisés avec le serveur : {envoyes} / {aEnvoyer}
              </p>
              <p className="hint" role="status">
                {envoyes >= aEnvoyer
                  ? 'Tous les destinataires importés sont sur le serveur.'
                  : `${LIBELLES[statutAffiche(etat)]} — l’envoi se poursuit automatiquement, vous pouvez quitter cet écran.`}
              </p>
            </>
          )}
        </div>
        <button type="button" className="btn btn-primary btn-block" onClick={onTermine}>
          TERMINER
        </button>
      </div>
    </div>
  );
}

/**
 * Import d'UN ou PLUSIEURS fichiers (ADMIN) vers UNE tournée de DESTINATION
 * (présélection : tournée active ; autre tournée ; ou nouvelle tournée, créée
 * seulement à la confirmation). Doublons recherchés entre les fichiers et
 * UNIQUEMENT dans la destination. Un fichier illisible n'empêche pas les autres.
 */
export default function ImportView({ fichiersInitiaux, onAnnuler, onTermine }: Props) {
  const { tournees, activeId } = useTourneesState();
  const [selection, setSelection] = useState(() => selectionner(fichiersInitiaux));
  const [choix, setChoix] = useState<string>(activeId ?? NOUVELLE);
  const [nomNouvelle, setNomNouvelle] = useState('');
  const [existants, setExistants] = useState<{ choix: string; persons: Person[] } | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [confirmation, setConfirmation] = useState(false);
  /** Réexpéditions expirées demandées à nouveau (FSD) : réactivées sans date si coché. */
  const [reactiverExpirees, setReactiverExpirees] = useState(false);
  const [progres, setProgres] = useState<{ faits: number; total: number } | null>(null);
  const [rapport, setRapport] = useState<Rapport | null>(null);
  const ajoutRef = useRef<HTMLInputElement>(null);
  /** Verrou immédiat : deux appuis avant le rendu suivant n'importent qu'une fois. */
  const enCours = useRef(false);
  const busy = progres !== null;

  // Lecture des fichiers, un par un (mémoire du téléphone).
  const aLire = selection.find((s) => !s.fichier && !s.erreur);
  useEffect(() => {
    if (!aLire) return;
    let annule = false;
    const terminer = (lu: Pick<Selection, 'fichier' | 'erreur'>) => {
      if (!annule) setSelection((liste) => liste.map((s) => (s.cle === aLire.cle ? { ...s, ...lu } : s)));
    };
    lireFichierImport(aLire.source).then(
      (fichier) => terminer({ fichier, erreur: null }),
      (e: unknown) =>
        terminer({ fichier: null, erreur: e instanceof ErreurFichierImport ? e.message : 'Impossible de lire ce fichier.' }),
    );
    return () => {
      annule = true;
    };
  }, [aLire]);

  // Destinataires de la destination ; une réponse tardive est ignorée.
  useEffect(() => {
    let annule = false;
    (choix === NOUVELLE ? Promise.resolve([]) : getPersons(choix))
      .then((persons) => {
        if (!annule) setExistants({ choix, persons });
      })
      .catch((e: unknown) => {
        if (!annule) setErreur(messageErreur(e));
      });
    return () => {
      annule = true;
    };
  }, [choix]);

  const lus = useMemo(() => selection.filter((s) => s.fichier !== null), [selection]);
  const apercu = useMemo(
    () =>
      aLire || existants?.choix !== choix
        ? null
        : construireApercuGlobal(lus.map((s) => s.fichier as FichierImport), existants.persons, { reactiverExpirees }),
    [aLire, choix, existants, lus, reactiverExpirees],
  );

  function changerDestination(valeur: string) {
    setChoix(valeur);
    setErreur(null);
  }

  function ajouterFichiers(e: React.ChangeEvent<HTMLInputElement>) {
    const nouveaux = selectionner([...(e.target.files ?? [])]);
    e.target.value = '';
    setSelection((liste) => [...liste, ...nouveaux]);
  }

  const nomPropre = cleanStored(nomNouvelle);
  const erreurNom = useMemo(() => {
    if (choix !== NOUVELLE) return null;
    if (nomPropre === '') return 'Indiquez le nom de la nouvelle tournée.';
    if (nomPropre.length > LONGUEUR_MAX_NOM_TOURNEE) {
      return `${LONGUEUR_MAX_NOM_TOURNEE} caractères maximum.`;
    }
    if (tournees.some((t) => normalizeText(t.nom) === normalizeText(nomPropre))) {
      return 'Une tournée porte déjà ce nom : choisissez-la dans la liste ou donnez un autre nom.';
    }
    return null;
  }, [choix, nomPropre, tournees]);

  const nomDestination =
    choix === NOUVELLE ? nomPropre : (tournees.find((t) => t.id === choix)?.nom ?? '');

  async function importer() {
    if (!apercu || erreurNom || enCours.current) return;
    enCours.current = true;
    const destination: DestinationImport =
      choix === NOUVELLE ? { kind: 'nouvelle', nom: nomPropre } : { kind: 'existante', tourneeId: choix };
    setConfirmation(false);
    setErreur(null);
    setProgres({ faits: 0, total: apercu.toImport.length });
    try {
      // Toutes les lignes valides : la fusion est refaite sur les données du moment.
      const resultat = await importerDansTourneeSynced(
        destination,
        apercu.lignesValides,
        apercu.ruesSupplementaires,
        (faits, total) => setProgres({ faits, total }),
        { reactiverExpirees },
      );
      setRapport({
        resultat,
        destination: nomDestination,
        fichiers: lus.length,
        fichiersIllisibles: selection.length - lus.length,
        invalides: apercu.invalidCount,
      });
      // Envoi immédiat, même si la destination n'est pas la tournée affichée.
      void synchroniserMaintenant().catch(() => {});
    } catch (e) {
      setErreur(`${messageErreur(e)} Rien n’a été importé.`);
    } finally {
      enCours.current = false;
      setProgres(null);
    }
  }

  if (rapport) return <CompteRendu rapport={rapport} onTermine={onTermine} />;

  const nb = apercu?.toImport.length ?? 0;
  const nbEnrichies = apercu?.fusion.enrichissements.length ?? 0;
  const peutImporter = nb + nbEnrichies > 0 && !erreurNom && !busy;

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" disabled={busy} onClick={onAnnuler}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Aperçu de l'import</span>
      </header>
      <div className="screen-body">
        <div className="form-card card">
          <label className="field">
            <span className="field-label">Tournée de destination *</span>
            <select className="input" value={choix} disabled={busy} onChange={(e) => changerDestination(e.target.value)}>
              {tournees.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.nom}
                  {t.id === activeId ? ' (active)' : ''}
                </option>
              ))}
              <option value={NOUVELLE}>＋ Nouvelle tournée…</option>
            </select>
          </label>
          {choix === NOUVELLE && (
            <label className="field">
              <span className="field-label">Nom de la nouvelle tournée *</span>
              <input
                className="input"
                type="text"
                value={nomNouvelle}
                disabled={busy}
                maxLength={LONGUEUR_MAX_NOM_TOURNEE}
                placeholder="ex. Tournée 23"
                onChange={(e) => setNomNouvelle(e.target.value)}
              />
              {erreurNom && nomNouvelle !== '' && <span className="field-error">{erreurNom}</span>}
              <span className="field-hint">Elle sera créée uniquement à la confirmation de l’import.</span>
            </label>
          )}
          <span className="field-hint">
            Les doublons (même nom, prénom et adresse) sont fusionnés : une fiche existante est
            seulement complétée, jamais effacée. Les autres tournées ne sont pas modifiées.
          </span>
        </div>

        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}

        {aLire && (
          <Progression
            libelle="Lecture des fichiers :"
            faits={selection.filter((s) => s.fichier || s.erreur).length}
            total={selection.length}
          />
        )}
        {!apercu && !aLire && !erreur && (
          <p className="hint" role="status">
            Calcul de l’aperçu…
          </p>
        )}

        {apercu && (
          <ul className="import-summary">
            <li>Tournée de destination : {nomDestination || '…'}</li>
            <li>Fichiers sélectionnés : {selection.length}</li>
            <li>Adresses différentes : {apercu.nbAdresses}</li>
            <li>Destinataires détectés : {apercu.total}</li>
            <li>Nouveaux destinataires : {nb}</li>
            <li>
              Doublons fusionnés dans « {nomDestination || '…'} »{lus.length > 1 ? ' ou entre fichiers' : ''} : {apercu.duplicateCount}
            </li>
            <li>Fiches existantes enrichies : {nbEnrichies}</li>
            <li>Statuts RFX activés : {apercu.fusion.rfxActives}</li>
            <li>Réexpéditions activées : {apercu.fusion.reexpeditionsActivees}</li>
            <li>Destinataires invalides : {apercu.invalidCount}</li>
            {apercu.fusion.conflits.length > 0 && <li>Conflits à vérifier : {apercu.fusion.conflits.length}</li>}
            {apercu.ruesSupplementaires.length > 0 && (
              <li>Rues fournies par les fichiers : {apercu.ruesSupplementaires.length}</li>
            )}
          </ul>
        )}

        {apercu && (apercu.fusion.conflits.length > 0 || apercu.fusion.reexpeditionsExpirees > 0) && (
          <div className="form-card card" role="group" aria-label="Conflits à vérifier">
            <span className="form-card-title">Conflits à vérifier</span>
            <p className="hint">Aucune valeur n’est choisie au hasard : la fiche existante est conservée, ou le champ reste à préciser.</p>
            {apercu.fusion.reexpeditionsExpirees > 0 && (
              <label className="checkbox-row checkbox-row-neutral">
                <input
                  type="checkbox"
                  checked={reactiverExpirees}
                  disabled={busy}
                  onChange={(e) => setReactiverExpirees(e.target.checked)}
                />
                <span>
                  Réactiver les réexpéditions expirées demandées par l’import ({apercu.fusion.reexpeditionsExpirees}) —
                  sans date, aucune date n’est inventée
                </span>
              </label>
            )}
            <div className="import-rows">
              {apercu.fusion.conflits.slice(0, LIGNES_AFFICHEES).map((c, i) => (
                <div key={i} className="import-row import-row-invalid">
                  <span>{c.destinataire}</span>
                  <span className="import-row-errors">{c.detail}</span>
                </div>
              ))}
              {apercu.fusion.conflits.length > LIGNES_AFFICHEES && (
                <p className="hint">… et {apercu.fusion.conflits.length - LIGNES_AFFICHEES} autres.</p>
              )}
            </div>
          </div>
        )}

        <div className="form-card card">
          <span className="form-card-title">Fichiers</span>
          {selection.length === 0 && <p className="hint">Aucun fichier sélectionné.</p>}
          {selection.map((s) => {
            const a = s.fichier && apercu ? apercu.parFichier[lus.indexOf(s)] : null;
            return (
              <div key={s.cle} role="group" aria-label={s.source.name} className={`import-row${s.erreur ? ' import-row-invalid' : ''}`}>
                <span className="import-row-line">{s.source.name}</span>
                {s.fichier && (
                  <span>
                    {LIBELLES_TYPE[s.fichier.type]}
                    {s.fichier.tourneeOrigine ? ` (tournée d’origine « ${s.fichier.tourneeOrigine} »)` : ''} ·{' '}
                    {pluriel(s.fichier.lignes.length, 'destinataire')}
                    {a && a.duplicateCount > 0 ? ` · ${pluriel(a.duplicateCount, 'doublon')} fusionné${a.duplicateCount > 1 ? 's' : ''}` : ''}
                    {a && a.invalidCount > 0 ? ` · ${pluriel(a.invalidCount, 'invalide')}` : ''}
                  </span>
                )}
                {!s.fichier && !s.erreur && <span>En attente de lecture…</span>}
                {s.erreur && <span className="import-row-errors">{s.erreur}</span>}
                {s.fichier && a && <LignesSignalees type={s.fichier.type} apercu={a} />}
                <button
                  type="button"
                  className="link-btn danger"
                  disabled={busy}
                  aria-label={`Retirer ${s.source.name}`}
                  onClick={() => setSelection((liste) => liste.filter((x) => x.cle !== s.cle))}
                >
                  Retirer
                </button>
              </div>
            );
          })}
          <button type="button" className="btn btn-secondary btn-block" disabled={busy} onClick={() => ajoutRef.current?.click()}>
            AJOUTER DES FICHIERS
          </button>
          <input ref={ajoutRef} type="file" accept={FORMATS_IMPORT} multiple hidden onChange={ajouterFichiers} />
          {selection.length > 1 && (
            <button type="button" className="link-btn danger" disabled={busy} onClick={() => setSelection([])}>
              Tout retirer
            </button>
          )}
        </div>

        {progres && <Progression libelle="Import en cours :" faits={progres.faits} total={progres.total} />}

        <div className="form-actions">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onAnnuler}>
            ANNULER
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => (selection.length > 1 ? setConfirmation(true) : void importer())}
            disabled={!peutImporter}
          >
            IMPORTER LES DESTINATAIRES ({apercu ? `${nb}${nbEnrichies > 0 ? ` + ${nbEnrichies} enrichi${nbEnrichies > 1 ? 's' : ''}` : ''}` : '…'})
          </button>
        </div>
      </div>

      {confirmation && (
        <div className="modal-backdrop" onClick={() => setConfirmation(false)}>
          <div className="modal" role="dialog" aria-label="Confirmer l’import" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">
              Importer {nb} nouveau{nb > 1 ? 'x' : ''} destinataire{nb > 1 ? 's' : ''}
              {nbEnrichies > 0 ? ` et compléter ${nbEnrichies} fiche${nbEnrichies > 1 ? 's' : ''} existante${nbEnrichies > 1 ? 's' : ''}` : ''} dans « {nomDestination} » ?
            </p>
            <p className="hint">
              {pluriel(lus.length, 'fichier')}, une seule opération : tout est enregistré, ou rien. Les fiches existantes
              sont seulement complétées, jamais effacées.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setConfirmation(false)}>
                ANNULER
              </button>
              <button type="button" className="btn btn-primary" disabled={!peutImporter} onClick={() => void importer()}>
                IMPORTER
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
