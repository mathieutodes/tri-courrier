import { useMemo } from 'react';
import {
  doublonsDuBrouillon,
  emplacements,
  entreesDe,
  libelleEmplacement,
  panneauxActifs,
  totalColonnes,
  versDestinataires,
  type Brouillon,
} from '../../ajoutRapide/modele';
import { fusionnerImport } from '../../services/fusionImport';
import type { Person } from '../../types/person';

interface Props {
  brouillon: Brouillon;
  /** Destinataires actuels de la tournée (aperçu des doublons et conflits). */
  persons: Person[];
  enCours: boolean;
  erreur: string | null;
  onModifier: () => void;
  onValider: () => void;
}

/**
 * Étape 4 — récapitulatif. Rien n'est enregistré avant VALIDER L'AJOUT.
 * Doublons et conflits : aperçu calculé par le MÊME moteur de fusion que
 * l'enregistrement (recalculé à la validation sur les données du moment).
 */
export default function EtapeRecap({ brouillon: b, persons, enCours, erreur, onModifier, onValider }: Props) {
  const apercu = useMemo(() => fusionnerImport(versDestinataires(b), persons), [b, persons]);
  const doublonsInternes = useMemo(() => doublonsDuBrouillon(b), [b]);
  const n = b.entrees.length;
  const groupes = b.mode === 'colonne' ? [{ id: null as string | null, titre: 'Colonnes' }] : panneauxActifs(b).map((p) => ({ id: p.id as string | null, titre: `Panneau ${p.nom.trim()}` }));

  return (
    <>
      <div className="card ar-carte">
        <span className="form-card-title">Adresse</span>
        <strong className="ar-adresse-texte">{b.adresse?.adresse}</strong>
        <ul className="ar-chiffres">
          <li>
            <strong>{n}</strong> destinataire{n > 1 ? 's' : ''}
          </li>
          {b.mode === 'panneau' && (
            <li>
              <strong>{b.panneaux.length}</strong> panneau{b.panneaux.length > 1 ? 'x' : ''}
            </li>
          )}
          <li>
            <strong>{totalColonnes(b)}</strong> colonne{totalColonnes(b) > 1 ? 's' : ''}
          </li>
        </ul>
        <ul className="ar-detail-liste">
          <li>Nouveaux destinataires : {apercu.nouveaux.length}</li>
          <li>Déjà enregistrés (complétés sans rien écraser) : {apercu.enrichissements.length}</li>
          <li>Doublons fusionnés : {apercu.doublonsFusionnes}</li>
          {b.adresse?.nouvelle && !b.adresse.rueId && <li>Nouvelle rue créée : {b.adresse.rueNom}</li>}
        </ul>
      </div>

      {(doublonsInternes.length > 0 || apercu.conflits.length > 0) && (
        <div className="card ar-carte ar-conflits">
          <span className="form-card-title">Doublons et conflits</span>
          {doublonsInternes.map((g) => (
            <p key={g[0].id} className="ar-raisons">
              {g[0].nom} {g[0].prenom} saisi {g.length} fois ({g.map((e) => libelleEmplacement(b, e)).join(', ')}) : une seule fiche sera créée.
            </p>
          ))}
          {apercu.conflits.map((c, i) => (
            <p key={i} className="ar-raisons">
              {c.destinataire} : {c.detail}
            </p>
          ))}
        </div>
      )}

      {groupes.map((g) => {
        const lieux = emplacements(b).filter((e) => e.panneauId === g.id);
        const total = lieux.reduce((s, e) => s + entreesDe(b, e.panneauId, e.colonne).length, 0);
        return (
          <details key={g.id ?? 'colonnes'} className="card ar-carte ar-options" open={groupes.length === 1}>
            <summary>
              {g.titre} — {total} nom{total > 1 ? 's' : ''}
            </summary>
            {lieux.map((e) => {
              const liste = entreesDe(b, e.panneauId, e.colonne);
              return (
                <div key={e.colonne} className="ar-recap-colonne">
                  <span className="field-label">
                    Colonne {e.colonne} · {liste.length} nom{liste.length > 1 ? 's' : ''}
                  </span>
                  {liste.length > 0 && (
                    <ol className="ar-recap-noms">
                      {liste.map((x) => (
                        <li key={x.id}>
                          <strong>{x.nom}</strong> {x.prenom}
                          {x.logement && ` · log. ${x.logement}`}
                          {x.rfx && ' · RFX'}
                          {x.reexpedition && ' · Réexp.'}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              );
            })}
          </details>
        );
      })}

      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      <div className="ar-navigation">
        <button type="button" className="btn btn-secondary" disabled={enCours} onClick={onModifier}>
          MODIFIER
        </button>
        <button type="button" className="btn btn-primary" disabled={enCours || n === 0} onClick={onValider}>
          {enCours ? 'ENREGISTREMENT…' : 'VALIDER L’AJOUT'}
        </button>
      </div>
      {n === 0 && <p className="ar-detail">Aucun nom saisi : rien à enregistrer.</p>}
    </>
  );
}
