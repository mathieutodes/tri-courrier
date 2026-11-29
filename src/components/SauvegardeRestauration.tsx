import { useState } from 'react';
import { estBaseVierge } from '../db/database';
import type { Tournee } from '../types/tournee';
import { messageErreur } from '../db/messages';
import { restaurerSauvegarde } from '../db/tourneeStore';
import { telechargerSauvegardeComplete } from '../services/exports';
import { analyserSauvegarde, type AnalyseSauvegarde } from '../services/sauvegardeComplete';
import { TAILLE_MAX_IMPORT } from '../services/importExport';
import { BackIcon } from './icons';

interface Props {
  onBack: () => void;
  onRestaure: (message: string) => void;
}

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? 's' : ''}`;
}

function dateHeure(iso: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} à ${p(d.getHours())}h${p(d.getMinutes())}`;
}

interface Analyse {
  nomFichier: string;
  resultat: AnalyseSauvegarde;
  /** Base actuelle : vierge (aucun destinataire ni rue) ? */
  vierge: boolean;
  tourneesActuelles: Tournee[];
}

/**
 * SAUVEGARDE ET RESTAURATION.
 * - Sauvegarde complète : un fichier JSON unique, vérifié avant téléchargement.
 * - Restauration : fichier vérifié INTÉGRALEMENT, aperçu, problèmes et
 *   conséquences affichés AVANT toute action. Restauration possible
 *   uniquement sur une base vierge (aucun remplacement de données existantes).
 */
export default function SauvegardeRestauration({ onBack, onRestaure }: Props) {
  const [busy, setBusy] = useState(false);
  const [messageSauvegarde, setMessageSauvegarde] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);
  const [analyse, setAnalyse] = useState<Analyse | null>(null);
  const [confirmation, setConfirmation] = useState(false);

  async function sauvegarder() {
    setBusy(true);
    setErreur(null);
    try {
      const s = await telechargerSauvegardeComplete();
      setMessageSauvegarde(
        `Sauvegarde vérifiée et téléchargée : ${pluriel(s.resume.tournees.length, 'tournée')}, ` +
          `${pluriel(s.resume.totalDestinataires, 'destinataire')}, ${pluriel(s.resume.totalRues, 'rue')} ` +
          `(fichier ${s.nomFichier}).`,
      );
    } catch (e) {
      setErreur(`La sauvegarde n’a pas pu être créée. ${e instanceof Error ? e.message : ''}`);
    } finally {
      setBusy(false);
    }
  }

  async function fichierChoisi(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setErreur(null);
    setAnalyse(null);
    try {
      if (file.size > TAILLE_MAX_IMPORT) throw new Error('Fichier trop volumineux (10 Mo maximum).');
      const resultat = analyserSauvegarde(await file.text());
      const { vierge, tourneesVides } = await estBaseVierge();
      setAnalyse({ nomFichier: file.name, resultat, vierge, tourneesActuelles: tourneesVides });
    } catch (err) {
      setErreur(err instanceof Error ? err.message : 'Fichier illisible.');
    } finally {
      setBusy(false);
    }
  }

  async function restaurer() {
    if (!analyse?.resultat.donnees) return;
    setBusy(true);
    setErreur(null);
    try {
      await restaurerSauvegarde(analyse.resultat.donnees);
      const r = analyse.resultat.resume!;
      onRestaure(
        `Sauvegarde restaurée : ${pluriel(r.tournees.length, 'tournée')}, ` +
          `${pluriel(r.totalDestinataires, 'destinataire')}, ${pluriel(r.totalRues, 'rue')}.`,
      );
    } catch (e) {
      setConfirmation(false);
      setErreur(`${messageErreur(e)} La restauration a été annulée : rien n’a été modifié.`);
    } finally {
      setBusy(false);
    }
  }

  const res = analyse?.resultat;

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Sauvegarde et restauration</span>
      </header>

      <div className="screen-body">
        <div className="form-card card">
          <span className="form-card-title">Sauvegarde complète</span>
          <p className="etat-base-ligne">
            Un seul fichier contenant toutes les tournées, toutes les rues et tous les
            destinataires, avec leurs identifiants, remarques et réexpéditions. Conservez-le hors
            du téléphone (iCloud Drive, e-mail…).
          </p>
          <button type="button" className="btn btn-primary btn-block" disabled={busy} onClick={() => void sauvegarder()}>
            TÉLÉCHARGER LA SAUVEGARDE COMPLÈTE
          </button>
          {messageSauvegarde && (
            <p className="etat-base-ligne" role="status">
              {messageSauvegarde}
            </p>
          )}
        </div>

        <div className="form-card card">
          <span className="form-card-title">Restauration</span>
          <p className="etat-base-ligne">
            Le fichier est entièrement vérifié et un aperçu est affiché avant toute restauration.
            La restauration complète n’est possible que sur une base vierge (aucun destinataire ni
            rue enregistrés sur cet appareil) : aucune donnée existante n’est jamais remplacée.
          </p>
          <label className={`btn btn-secondary btn-block btn-file${busy ? ' is-disabled' : ''}`}>
            CHOISIR UNE SAUVEGARDE À RESTAURER
            <input
              type="file"
              accept=".json,application/json"
              aria-label="Fichier de sauvegarde complète"
              disabled={busy}
              onChange={(e) => void fichierChoisi(e)}
              hidden
            />
          </label>
        </div>

        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}

        {analyse && res && (
          <div className="form-card card">
            <span className="form-card-title">Aperçu : {analyse.nomFichier}</span>
            {!res.ok && (
              <div className="etat-base-liste is-alerte" role="alert">
                <span className="field-label">
                  Fichier refusé : {pluriel(res.erreurs.length, 'problème')} détecté{res.erreurs.length > 1 ? 's' : ''}
                </span>
                <ul>
                  {res.erreurs.map((e, i) => (
                    <li key={i}>{e}</li>
                  ))}
                </ul>
              </div>
            )}
            {res.ok && res.resume && (
              <>
                <p className="etat-base-ligne">
                  Sauvegarde du {dateHeure(res.sauvegardeLe)} :{' '}
                  {pluriel(res.resume.tournees.length, 'tournée')},{' '}
                  {pluriel(res.resume.totalDestinataires, 'destinataire')},{' '}
                  {pluriel(res.resume.totalRues, 'rue')}.
                </p>
                <ul className="etat-base-liste">
                  {res.resume.tournees.map((t) => (
                    <li key={t.id}>
                      {t.nom} : {pluriel(t.destinataires, 'destinataire')}, {pluriel(t.rues, 'rue')}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {res.avertissements.length > 0 && (
              <div className="etat-base-liste">
                <span className="field-label">Avertissements ({res.avertissements.length})</span>
                <ul>
                  {res.avertissements.map((a, i) => (
                    <li key={i}>{a}</li>
                  ))}
                </ul>
              </div>
            )}
            {res.ok && (
              <div className={`etat-base-liste${analyse.vierge ? '' : ' is-alerte'}`}>
                <span className="field-label">Conséquences</span>
                {analyse.vierge ? (
                  <p className="etat-base-ligne">
                    La base de cet appareil est vierge : aucune donnée ne sera perdue.
                    {analyse.tourneesActuelles.length > 0 &&
                      ` La ou les tournées vides actuelles (${analyse.tourneesActuelles
                        .map((t) => `« ${t.nom} »`)
                        .join(', ')}) seront remplacées par celles de la sauvegarde.`}{' '}
                    Les identifiants et les relations seront restaurés à l’identique.
                  </p>
                ) : (
                  <p className="etat-base-ligne">
                    Cet appareil contient déjà des destinataires ou des rues : la restauration
                    complète n’est pas disponible, pour ne rien remplacer. Pour récupérer une
                    tournée, utilisez IMPORTER avec un export de tournée.
                  </p>
                )}
              </div>
            )}
            {res.ok && analyse.vierge && (
              <button
                type="button"
                className="btn btn-primary btn-block"
                disabled={busy}
                onClick={() => setConfirmation(true)}
              >
                RESTAURER CETTE SAUVEGARDE
              </button>
            )}
          </div>
        )}
      </div>

      {confirmation && res?.resume && (
        <div className="modal-backdrop" onClick={() => !busy && setConfirmation(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">Restaurer la sauvegarde ?</p>
            <p className="hint">
              {pluriel(res.resume.tournees.length, 'tournée')},{' '}
              {pluriel(res.resume.totalDestinataires, 'destinataire')} et{' '}
              {pluriel(res.resume.totalRues, 'rue')} seront restaurés sur cet appareil. En cas de
              problème, rien n’est modifié.
            </p>
            <div className="form-actions">
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirmation(false)}>
                ANNULER
              </button>
              <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void restaurer()}>
                RESTAURER
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
