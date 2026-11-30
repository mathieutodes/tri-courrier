import { useEffect, useMemo, useRef, useState } from 'react';
import { getPersons, type DestinationImport } from '../db/database';
import { messageErreur } from '../db/messages';
import { importerDansTourneeSynced } from '../db/personStore';
import { useTourneesState } from '../db/tourneeStore';
import { construireApercu, type FichierImport, type ImportPreview } from '../services/importExport';
import { LONGUEUR_MAX_NOM_TOURNEE } from '../types/tournee';
import { cleanStored, normalizeText } from '../utils/normalizeText';
import { BackIcon } from './icons';

const NOUVELLE = '__nouvelle__';

const LIBELLES_TYPE: Record<FichierImport['type'], string> = {
  csv: 'fichier CSV',
  xlsx: 'classeur Excel',
  'json-v1': 'ancien export JSON',
  'json-tournee': 'export JSON de tournée',
  'json-sauvegarde-migration': 'copie de sécurité de mise à jour',
};

interface Props {
  fichier: FichierImport;
  nomFichier: string;
  onAnnuler: () => void;
  onTermine: (message: string) => void;
}

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? 's' : ''}`;
}

/**
 * Aperçu d'import avec tournée de DESTINATION obligatoire (présélection :
 * tournée active ; autre tournée ; ou nouvelle tournée, créée seulement à
 * la confirmation). Les doublons sont recalculés à chaque changement de
 * destination, UNIQUEMENT dans la tournée de destination.
 */
export default function ImportView({ fichier, nomFichier, onAnnuler, onTermine }: Props) {
  const { tournees, activeId } = useTourneesState();
  const [choix, setChoix] = useState<string>(activeId ?? NOUVELLE);
  const [nomNouvelle, setNomNouvelle] = useState('');
  const [apercu, setApercu] = useState<ImportPreview | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const requete = useRef(0);

  // Recalcul de l'aperçu (doublons) pour la destination choisie. Une réponse
  // arrivée après un nouveau changement de destination est ignorée.
  useEffect(() => {
    const numero = ++requete.current;
    const existants = choix === NOUVELLE ? Promise.resolve([]) : getPersons(choix);
    existants
      .then((persons) => {
        if (numero === requete.current) setApercu(construireApercu(fichier, persons));
      })
      .catch((e: unknown) => {
        if (numero === requete.current) setErreur(messageErreur(e));
      });
  }, [choix, fichier]);

  /** Nouvelle destination : l'ancien aperçu est effacé avant le recalcul. */
  function changerDestination(valeur: string) {
    setChoix(valeur);
    setApercu(null);
    setErreur(null);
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

  async function confirmer() {
    if (!apercu || erreurNom) return;
    const destination: DestinationImport =
      choix === NOUVELLE ? { kind: 'nouvelle', nom: nomPropre } : { kind: 'existante', tourneeId: choix };
    setBusy(true);
    try {
      const r = await importerDansTourneeSynced(destination, apercu.toImport, apercu.ruesSupplementaires);
      const doublons = apercu.duplicateCount + r.doublonsIgnores;
      onTermine(
        `${pluriel(r.count, 'destinataire')} importé${r.count > 1 ? 's' : ''} dans « ${nomDestination} »` +
          (r.tourneeCreee ? ' (nouvelle tournée)' : '') +
          (doublons > 0 ? `, ${pluriel(doublons, 'doublon')} ignoré${doublons > 1 ? 's' : ''}` : '') +
          (r.ruesCreated > 0 ? `, ${pluriel(r.ruesCreated, 'rue')} créée${r.ruesCreated > 1 ? 's' : ''}.` : '.'),
      );
    } catch (e) {
      setErreur(`${messageErreur(e)} Rien n’a été importé.`);
    } finally {
      setBusy(false);
    }
  }

  const peutImporter = apercu !== null && apercu.toImport.length > 0 && !erreurNom && !busy;

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onAnnuler}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Aperçu de l'import</span>
      </header>
      <div className="screen-body">
        <p className="db-tournee-ligne">
          {nomFichier} · {LIBELLES_TYPE[fichier.type]}
          {fichier.tourneeOrigine ? ` (tournée d’origine « ${fichier.tourneeOrigine} »)` : ''}
        </p>

        <div className="form-card card">
          <label className="field">
            <span className="field-label">Tournée de destination *</span>
            <select className="input" value={choix} onChange={(e) => changerDestination(e.target.value)}>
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
                maxLength={LONGUEUR_MAX_NOM_TOURNEE}
                placeholder="ex. Tournée 23"
                onChange={(e) => setNomNouvelle(e.target.value)}
              />
              {erreurNom && nomNouvelle !== '' && <span className="field-error">{erreurNom}</span>}
              <span className="field-hint">Elle sera créée uniquement à la confirmation de l’import.</span>
            </label>
          )}
          <span className="field-hint">
            Ajout uniquement : aucune donnée existante n’est remplacée, les autres tournées ne sont
            pas modifiées.
          </span>
        </div>

        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}

        {!apercu && !erreur && (
          <p className="hint" role="status">
            Calcul de l’aperçu…
          </p>
        )}

        {apercu && (
          <>
            <ul className="import-summary">
              <li>Destinataires détectés : {apercu.total}</li>
              <li>Lignes valides : {apercu.validCount}</li>
              <li>Lignes invalides : {apercu.invalidCount}</li>
              <li>
                Doublons dans « {nomDestination || '…'} » : {apercu.duplicateCount}
              </li>
              {apercu.ruesSupplementaires.length > 0 && (
                <li>Rues fournies par le fichier : {apercu.ruesSupplementaires.length}</li>
              )}
            </ul>

            {apercu.rows.some((r) => r.status !== 'valid') && (
              <div className="import-rows">
                {apercu.rows
                  .filter((r) => r.status !== 'valid')
                  .map((r) => (
                    <div key={r.line} className={`import-row import-row-${r.status}`}>
                      <span className="import-row-line">
                        {fichier.type === 'csv' || fichier.type === 'xlsx' ? 'Ligne' : 'Entrée'} {r.line}
                      </span>{' '}
                      <span>
                        {r.display.nom} {r.display.prenom} — {r.display.adresse}
                      </span>
                      <span className="import-row-tag">
                        {r.status === 'duplicate' ? 'doublon ignoré' : 'invalide'}
                      </span>
                      {r.errors.length > 0 && (
                        <span className="import-row-errors">{r.errors.join(' ')}</span>
                      )}
                    </div>
                  ))}
              </div>
            )}
          </>
        )}

        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={onAnnuler}>
            ANNULER
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => void confirmer()}
            disabled={!peutImporter}
          >
            IMPORTER {apercu ? apercu.toImport.length : '…'} DANS « {nomDestination || '…'} »
          </button>
        </div>
      </div>
    </div>
  );
}
