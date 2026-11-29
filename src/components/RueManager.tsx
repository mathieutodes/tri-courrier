import { useState } from 'react';
import type { Rue } from '../types/rue';
import { cleanStored, normalizeText } from '../utils/normalizeText';
import { messageErreur } from '../db/messages';
import { BackIcon, StreetIcon } from './icons';

interface Props {
  rues: Rue[];
  onAdd: (nom: string) => Promise<void> | void;
  onUpdate: (rue: Rue) => Promise<void> | void;
  onDelete: (id: string) => Promise<void> | void;
  onBack: () => void;
  /** Tournée dont on gère les rues (v3). */
  nomTournee?: string;
}

export default function RueManager({ rues, onAdd, onUpdate, onDelete, onBack, nomTournee }: Props) {
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingNom, setEditingNom] = useState('');
  const [toDelete, setToDelete] = useState<Rue | null>(null);

  function exists(nom: string, exceptId?: string): boolean {
    const n = normalizeText(nom);
    return rues.some((r) => normalizeText(r.nom) === n && r.id !== exceptId);
  }

  function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const nom = cleanStored(draft);
    if (nom === '') {
      setError('Le nom de la rue est obligatoire.');
      return;
    }
    if (exists(nom)) {
      setError('Cette rue existe déjà.');
      return;
    }
    setError(null);
    setDraft('');
    void executer(() => onAdd(nom));
  }

  /** Les erreurs d'écriture (lecture seule, tournée changée…) sont affichées, jamais ignorées. */
  async function executer(action: () => Promise<void> | void) {
    try {
      await action();
    } catch (e) {
      setError(messageErreur(e));
    }
  }

  function startEdit(rue: Rue) {
    setEditingId(rue.id);
    setEditingNom(rue.nom);
  }

  function saveEdit() {
    if (!editingId) return;
    const nom = cleanStored(editingNom);
    if (nom === '' || exists(nom, editingId)) return;
    const id = editingId;
    void executer(() => onUpdate({ id, nom }));
    setEditingId(null);
    setEditingNom('');
  }

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={onBack}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Gérer les rues</span>
      </header>

      <div className="screen-body">
        {nomTournee && (
          <p className="db-tournee-ligne">
            Tournée <strong className="db-tournee-nom">{nomTournee}</strong>
          </p>
        )}
        <form className="rue-add form-card card" onSubmit={handleAdd}>
          <input
            className="input"
            type="text"
            placeholder="Nouvelle rue (ex. Rue Victor Hugo)"
            value={draft}
            autoCapitalize="words"
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-block">
            AJOUTER UNE RUE
          </button>
          {error && <span className="field-error">{error}</span>}
        </form>

        <p className="section-label">{rues.length} rue(s)</p>

        <ul className="card-list">
          {rues.map((rue) => (
            <li key={rue.id} className="card-row">
              {editingId === rue.id ? (
                <>
                  <input
                    className="input"
                    type="text"
                    value={editingNom}
                    autoCapitalize="words"
                    onChange={(e) => setEditingNom(e.target.value)}
                  />
                  <div className="row-actions">
                    <button type="button" className="link-btn" onClick={() => setEditingId(null)}>
                      Annuler
                    </button>
                    <button type="button" className="link-btn" onClick={saveEdit}>
                      Enregistrer
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="card-row-top">
                    <span className="avatar avatar-blue avatar-sm card-avatar" aria-hidden="true">
                      <StreetIcon size={16} />
                    </span>
                    <span className="card-title">{rue.nom}</span>
                  </div>
                  <div className="row-actions">
                    <button type="button" className="link-btn" onClick={() => startEdit(rue)}>
                      Modifier
                    </button>
                    <button
                      type="button"
                      className="link-btn danger"
                      onClick={() => setToDelete(rue)}
                    >
                      Supprimer
                    </button>
                  </div>
                </>
              )}
            </li>
          ))}
          {rues.length === 0 && <li className="empty-row">Aucune rue enregistrée.</li>}
        </ul>
      </div>

      {toDelete && (
        <div className="modal-backdrop" onClick={() => setToDelete(null)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <p className="modal-text">Supprimer la rue « {toDelete.nom} » ?</p>
            <p className="hint">
              Les personnes déjà enregistrées gardent leur adresse ; elles devront seulement
              resélectionner une rue si vous les modifiez.
            </p>
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setToDelete(null)}
              >
                ANNULER
              </button>
              <button
                type="button"
                className="btn btn-danger"
                onClick={() => {
                  const id = toDelete.id;
                  void executer(() => onDelete(id));
                  setToDelete(null);
                }}
              >
                SUPPRIMER
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
