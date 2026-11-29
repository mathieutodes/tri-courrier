import { useEffect, useState } from 'react';
import { countTournee } from '../db/database';
import { listerSauvegardes } from '../db/backupStore';
import { messageErreur, useEtatBase } from '../db/messages';
import { creerTournee, renommerTournee, useTourneesState } from '../db/tourneeStore';
import type { CompteurEnregistrements } from '../db/schema';
import { LONGUEUR_MAX_NOM_TOURNEE } from '../types/tournee';
import { BackIcon, RouteIcon } from './icons';

interface Props {
  onBack: () => void;
}

/** Suppression désactivée tant que l'export JSON complet par tournée et sa restauration n'existent pas. */
export const SUPPRESSION_TOURNEE_DISPONIBLE = false;

function pluriel(n: number, mot: string): string {
  return `${n} ${mot}${n > 1 ? 's' : ''}`;
}

function dateHeure(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const p = (n: number) => String(n).padStart(2, '0');
  return `${p(d.getDate())}/${p(d.getMonth() + 1)}/${d.getFullYear()} à ${p(d.getHours())}h${p(d.getMinutes())}`;
}

/**
 * Gérer les tournées : liste (nom, nombre de destinataires et de rues,
 * tournée active), création, renommage, état de la base et de la migration.
 * La suppression est présente mais DÉSACTIVÉE (voir constante ci-dessus) ;
 * la dernière tournée ne peut de toute façon jamais être supprimée.
 */
export default function TourneeManager({ onBack }: Props) {
  const { tournees, activeId } = useTourneesState();
  const base = useEtatBase();
  const [compteurs, setCompteurs] = useState<Record<string, CompteurEnregistrements>>({});
  const [nbSauvegardes, setNbSauvegardes] = useState<number | null>(null);
  const [draft, setDraft] = useState('');
  const [erreurCreation, setErreurCreation] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingNom, setEditingNom] = useState('');
  const [erreurRenommage, setErreurRenommage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let annule = false;
    void Promise.all(
      tournees.map(async (t) => [t.id, await countTournee(t.id)] as const),
    )
      .then((paires) => {
        if (!annule) setCompteurs(Object.fromEntries(paires));
      })
      .catch(() => {});
    return () => {
      annule = true;
    };
  }, [tournees]);

  useEffect(() => {
    void listerSauvegardes()
      .then((s) => setNbSauvegardes(s.length))
      .catch(() => setNbSauvegardes(null));
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    try {
      await creerTournee(draft);
      setDraft('');
      setErreurCreation(null);
    } catch (err) {
      setErreurCreation(messageErreur(err));
    } finally {
      setBusy(false);
    }
  }

  async function saveRename() {
    if (!editingId) return;
    setBusy(true);
    try {
      await renommerTournee(editingId, editingNom);
      setEditingId(null);
      setErreurRenommage(null);
    } catch (err) {
      setErreurRenommage(messageErreur(err));
    } finally {
      setBusy(false);
    }
  }

  const derniere = tournees.length <= 1;
  const journal = base.journal;

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Gérer les tournées</span>
      </header>

      <div className="screen-body">
        <form className="rue-add form-card card" onSubmit={(e) => void handleCreate(e)}>
          <input
            className="input"
            type="text"
            aria-label="Nom de la nouvelle tournée"
            placeholder="Nouvelle tournée (ex. Tournée 21)"
            value={draft}
            maxLength={LONGUEUR_MAX_NOM_TOURNEE}
            autoCapitalize="sentences"
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-block" disabled={busy}>
            CRÉER UNE TOURNÉE
          </button>
          {erreurCreation && <span className="field-error">{erreurCreation}</span>}
        </form>

        <p className="section-label">{pluriel(tournees.length, 'tournée')}</p>

        <ul className="card-list">
          {tournees.map((t) => {
            const c = compteurs[t.id];
            const estActive = t.id === activeId;
            return (
              <li key={t.id} className="card-row" aria-current={estActive ? 'true' : undefined}>
                {editingId === t.id ? (
                  <>
                    <input
                      className="input"
                      type="text"
                      aria-label={`Nouveau nom pour ${t.nom}`}
                      value={editingNom}
                      maxLength={LONGUEUR_MAX_NOM_TOURNEE}
                      onChange={(e) => setEditingNom(e.target.value)}
                    />
                    {erreurRenommage && <span className="field-error">{erreurRenommage}</span>}
                    <div className="row-actions">
                      <button type="button" className="link-btn" onClick={() => setEditingId(null)}>
                        Annuler
                      </button>
                      <button
                        type="button"
                        className="link-btn"
                        disabled={busy}
                        onClick={() => void saveRename()}
                      >
                        Enregistrer
                      </button>
                    </div>
                  </>
                ) : (
                  <>
                    <div className="card-row-top">
                      <span className="avatar avatar-blue avatar-sm card-avatar" aria-hidden="true">
                        <RouteIcon size={16} />
                      </span>
                      <div className="card-main">
                        <span className="card-title">{t.nom}</span>
                        <span className="card-sub">
                          {c
                            ? `${pluriel(c.destinataires, 'destinataire')} · ${pluriel(c.rues, 'rue')}`
                            : 'Comptage…'}
                        </span>
                      </div>
                    </div>
                    {estActive && (
                      <span className="card-meta">
                        <span className="tournee-active-badge">TOURNÉE ACTIVE</span>
                      </span>
                    )}
                    <div className="row-actions">
                      <button
                        type="button"
                        className="link-btn"
                        onClick={() => {
                          setEditingId(t.id);
                          setEditingNom(t.nom);
                          setErreurRenommage(null);
                        }}
                      >
                        Renommer
                      </button>
                      <button
                        type="button"
                        className="link-btn danger"
                        disabled={!SUPPRESSION_TOURNEE_DISPONIBLE || derniere}
                        title={
                          derniere
                            ? 'La dernière tournée ne peut pas être supprimée.'
                            : 'Bientôt disponible'
                        }
                      >
                        Supprimer
                      </button>
                    </div>
                  </>
                )}
              </li>
            );
          })}
        </ul>
        <p className="hint">
          {derniere
            ? 'La dernière tournée ne peut jamais être supprimée. '
            : ''}
          La suppression d’une tournée sera disponible après la mise en place de la sauvegarde
          complète par tournée et de sa restauration.
        </p>

        <div className="form-card card etat-base-card">
          <span className="form-card-title">État des données</span>
          <p className={`etat-base-ligne${base.phase === 'ecritures-bloquees' ? ' is-alerte' : ''}`}>
            {base.phase === 'ecritures-bloquees'
              ? 'Lecture seule : une incohérence a été détectée, les modifications sont suspendues. Vos données sont conservées.'
              : 'Données disponibles et vérifiées.'}
          </p>
          {journal && (
            <p className="etat-base-ligne">
              {journal.installationVierge
                ? `Installation neuve préparée le ${dateHeure(journal.date)}.`
                : `Mise à jour vers les tournées effectuée le ${dateHeure(journal.date)} : ${pluriel(journal.avant.destinataires, 'destinataire')} et ${pluriel(journal.avant.rues, 'rue')} avant, ${pluriel(journal.apres.destinataires, 'destinataire')} et ${pluriel(journal.apres.rues, 'rue')} après.`}
            </p>
          )}
          {nbSauvegardes !== null && (
            <p className="etat-base-ligne">
              {nbSauvegardes > 0
                ? `Copie de sécurité d’avant mise à jour conservée sur cet appareil (${nbSauvegardes}).`
                : 'Aucune copie de sécurité de mise à jour sur cet appareil.'}
            </p>
          )}
          <p className="etat-base-ligne">
            {base.stockagePersistant === true
              ? 'Stockage protégé demandé et accepté par le navigateur.'
              : 'Stockage protégé non confirmé par le navigateur.'}{' '}
            Ce n’est jamais une garantie : exportez régulièrement vos données.
          </p>
          {base.anomalies.length > 0 && (
            <div className="etat-base-liste is-alerte">
              <span className="field-label">Incohérences à résoudre ({base.anomalies.length})</span>
              <ul>
                {base.anomalies.map((a, i) => (
                  <li key={i}>{a.detail}</li>
                ))}
              </ul>
            </div>
          )}
          {base.avertissements.length > 0 && (
            <div className="etat-base-liste">
              <span className="field-label">Avertissements ({base.avertissements.length})</span>
              <ul>
                {base.avertissements.map((a, i) => (
                  <li key={i}>{a.detail}</li>
                ))}
              </ul>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
