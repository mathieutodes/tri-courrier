import { useMemo, useState } from 'react';
import { useColonnesPlan } from '../../db/boiteStore';
import { lignesDeLAdresse } from '../../plan/modele';
import { clePanneau } from '../../plan/identifiant';
import { cleAdresse } from '../../services/controle';
import { parsePanneau } from '../../utils/emplacement';
import {
  activerPlan,
  capaciteFixe,
  cleColonneBrouillon,
  definirHauteur,
  definirHauteurParDefaut,
  emplacements,
  hauteurColonne,
  libelleEmplacement,
  MAX_BOITES_COLONNE,
  planActif,
  appliquerMemeNombre,
  changerMode,
  definirColonnes,
  definirNombrePanneaux,
  erreurNomPanneau,
  erreurOrganisation,
  MAX_PANNEAUX,
  renommerPanneau,
  resumeOrganisation,
  type Brouillon,
  type Resultat,
} from '../../ajoutRapide/modele';
import { MAX_COLONNE, MIN_COLONNE } from '../../types/person';
import { MAX_PANNEAU } from '../../utils/emplacement';
import Compteur from './Compteur';

interface Props {
  brouillon: Brouillon;
  maj: (f: (b: Brouillon) => Brouillon) => void;
  onCommencer: () => void;
}

/**
 * Étape 2 — organisation du tri : par panneau (désignation libre et nombre
 * de colonnes PROPRES à chaque panneau) ou par colonne (aucun panneau).
 * Aucune représentation graphique des boîtes aux lettres.
 */
export default function EtapeOrganisation({ brouillon: b, maj, onCommencer }: Props) {
  const [refus, setRefus] = useState<string | null>(null);
  const erreur = erreurOrganisation(b);
  const plans = useColonnesPlan();
  const existantes = useMemo(
    () => (b.adresse ? lignesDeLAdresse(plans, b.tourneeId, cleAdresse(b.adresse.adresse)) : []),
    [plans, b.tourneeId, b.adresse],
  );

  /** Plan facultatif ; un plan existant est repris (hauteurs) et complété. */
  function basculerPlan(actif: boolean) {
    maj((x) => {
      const y = activerPlan(x, actif);
      if (!actif || existantes.length === 0 || !y.plan) return y;
      const fixes: Record<string, number> = {};
      for (const e of emplacements(y)) {
        const panneau = e.panneauId === null ? null : parsePanneau(y.panneaux.find((p) => p.id === e.panneauId)?.nom ?? '').value;
        const l = existantes.find((l) => l.colonne === e.colonne && clePanneau(l.panneau) === clePanneau(panneau));
        if (l) fixes[cleColonneBrouillon(e.panneauId, e.colonne)] = l.emplacements.length;
      }
      return { ...y, plan: { ...y.plan, fixes, existant: true } };
    });
  }

  function appliquer(r: Resultat) {
    if (r.erreur !== undefined) {
      setRefus(r.erreur);
      return;
    }
    setRefus(null);
    const suivant = r.brouillon;
    maj(() => suivant);
  }

  return (
    <>
      <div className="ar-choix-mode" role="radiogroup" aria-label="Organisation du tri">
        {(
          [
            ['panneau', 'Par panneau', 'Plusieurs panneaux, chacun avec ses colonnes'],
            ['colonne', 'Par colonne', 'Colonnes uniquement, sans panneau'],
          ] as const
        ).map(([mode, titre, detail]) => (
          <button
            key={mode}
            type="button"
            role="radio"
            aria-checked={b.mode === mode}
            className={`ar-choix${b.mode === mode ? ' ar-actif' : ''}`}
            onClick={() => appliquer(changerMode(b, mode))}
          >
            <span className="ar-choix-titre">{titre}</span>
            <span className="ar-detail">{detail}</span>
          </button>
        ))}
      </div>

      {b.mode === 'panneau' ? (
        <div className="card ar-carte">
          <div className="ar-ligne-reglage">
            <span className="ar-reglage-libelle">Nombre de panneaux</span>
            <Compteur valeur={b.panneaux.length} min={1} max={MAX_PANNEAUX} libelle="Nombre de panneaux" onChange={(n) => appliquer(definirNombrePanneaux(b, n))} />
          </div>
          <ol className="ar-panneaux">
            {b.panneaux.map((p, i) => {
              const e = erreurNomPanneau(b, p.id);
              return (
                <li key={p.id} className="ar-panneau-ligne">
                  <label className="field ar-panneau-nom">
                    <span className="field-label">Panneau {i + 1}</span>
                    <input
                      className={`input${e ? ' input-erreur' : ''}`}
                      type="text"
                      autoCapitalize="characters"
                      autoCorrect="off"
                      autoComplete="off"
                      spellCheck={false}
                      maxLength={MAX_PANNEAU}
                      placeholder="1, G1, D2, Gauche…"
                      aria-invalid={!!e}
                      value={p.nom}
                      onChange={(ev) => maj((x) => renommerPanneau(x, p.id, ev.target.value))}
                    />
                    {e && <span className="field-error">{e}</span>}
                  </label>
                  <div className="ar-panneau-colonnes">
                    <span className="field-label">Colonnes</span>
                    <Compteur valeur={p.colonnes} min={MIN_COLONNE} max={MAX_COLONNE} libelle={`Colonnes du panneau ${i + 1}`} onChange={(n) => appliquer(definirColonnes(b, p.id, n))} />
                  </div>
                </li>
              );
            })}
          </ol>
          {b.panneaux.length > 1 && (
            <button type="button" className="btn btn-secondary btn-block" onClick={() => appliquer(appliquerMemeNombre(b))}>
              Appliquer le même nombre à tous ({b.panneaux[0].colonnes})
            </button>
          )}
        </div>
      ) : (
        <div className="card ar-carte">
          <div className="ar-ligne-reglage">
            <span className="ar-reglage-libelle">Nombre de colonnes</span>
            <Compteur valeur={b.colonnes} min={MIN_COLONNE} max={MAX_COLONNE} libelle="Nombre de colonnes" onChange={(n) => appliquer(definirColonnes(b, null, n))} />
          </div>
          <span className="ar-detail">Aucun panneau ne sera attribué aux destinataires.</span>
        </div>
      )}

      <div className="card ar-carte">
        <label className="checkbox-row checkbox-row-neutral">
          <input type="checkbox" checked={planActif(b)} onChange={(e) => basculerPlan(e.target.checked)} />
          <span>{existantes.length > 0 ? 'Compléter le plan des boîtes de cette adresse' : 'Créer aussi le plan des boîtes (facultatif)'}</span>
        </label>
        {existantes.length > 0 && (
          <span className="ar-detail">
            Un plan existe déjà : il est repris et complété, jamais recréé ni écrasé. Ses colonnes gardent leur nombre total de cases (boîtes déjà présentes comprises) ; pour le changer, utilisez CONFIGURER LE PLAN.
          </span>
        )}
        {planActif(b) && b.plan && (
          <>
            <div className="ar-ligne-reglage">
              <span className="ar-reglage-libelle">Boîtes par colonne (total)</span>
              <Compteur
                valeur={b.plan.defaut}
                min={1}
                max={MAX_BOITES_COLONNE}
                libelle="Boîtes par colonne"
                onChange={(n) => maj((x) => definirHauteurParDefaut(x, n))}
              />
            </div>
            <details className="ar-options">
              <summary>Colonnes de hauteurs différentes</summary>
              {emplacements(b).map((e) => (
                <div key={cleColonneBrouillon(e.panneauId, e.colonne)} className="ar-ligne-reglage">
                  <span className="ar-reglage-libelle">{libelleEmplacement(b, e)}</span>
                  {capaciteFixe(b, e.panneauId, e.colonne) ? (
                    <span className="ar-detail">{hauteurColonne(b, e.panneauId, e.colonne)} cases (plan existant)</span>
                  ) : (
                    <Compteur
                      valeur={hauteurColonne(b, e.panneauId, e.colonne)}
                      min={1}
                      max={MAX_BOITES_COLONNE}
                      libelle={`Boîtes : ${libelleEmplacement(b, e)}`}
                      onChange={(n) => maj((x) => definirHauteur(x, e.panneauId, e.colonne, n))}
                    />
                  )}
                </div>
              ))}
            </details>
            <span className="ar-detail">Pendant la saisie, chaque nom prend la boîte suivante, de haut en bas. Vous pourrez passer une boîte vide ou mettre plusieurs noms dans la même boîte.</span>
          </>
        )}
      </div>

      <p className="ar-resume" aria-live="polite">{resumeOrganisation(b)}</p>
      {refus && <p className="field-error" role="alert">{refus}</p>}
      {erreur && <p className="field-error" role="alert">{erreur}</p>}

      <div className="ar-pied">
        <button type="button" className="btn btn-primary btn-lg btn-block" disabled={erreur !== null} onClick={onCommencer}>
          COMMENCER LA SAISIE
        </button>
      </div>
    </>
  );
}
