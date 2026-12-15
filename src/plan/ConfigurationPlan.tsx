import { useState } from 'react';
import { MAX_PANNEAU, normaliserPanneau } from '../utils/emplacement';
import {
  bornerHauteur,
  colonnesTropPetites,
  erreurConfiguration,
  memeConfiguration,
  memeHauteur,
  nombreColonnes,
  panneauVide,
  totalEmplacements,
  type PanneauConfig,
} from './configuration';
import { MAX_COLONNES_PLAN, MAX_DESIGNATION, MAX_EMPLACEMENTS_COLONNE, MAX_PANNEAUX_PLAN } from './identifiant';

interface Props {
  initiale: PanneauConfig[];
  creation: boolean;
  busy: boolean;
  onAnnuler: () => void;
  onValider: (config: PanneauConfig[]) => void;
  /** Boîtes physiques distinctes déjà connues par colonne (`panneau|colonne`). */
  connues?: Map<string, number>;
}

function Pas({ libelle, valeur, min, max, onChange }: { libelle: string; valeur: number; min: number; max: number; onChange: (n: number) => void }) {
  return (
    <div className="plan-pas" role="group" aria-label={libelle}>
      <button type="button" className="plan-pas-btn" aria-label={`${libelle} : moins`} disabled={valeur <= min} onClick={() => onChange(valeur - 1)}>
        −
      </button>
      <input
        className="plan-pas-valeur"
        inputMode="numeric"
        aria-label={libelle}
        value={valeur}
        onChange={(e) => {
          const n = parseInt(e.target.value.replace(/\D/g, ''), 10);
          if (!Number.isNaN(n)) onChange(Math.max(min, Math.min(max, n)));
        }}
      />
      <button type="button" className="plan-pas-btn" aria-label={`${libelle} : plus`} disabled={valeur >= max} onClick={() => onChange(valeur + 1)}>
        +
      </button>
    </div>
  );
}

/** Aperçu en direct : un rectangle par boîte, colonnes alignées en haut. */
function Apercu({ p }: { p: PanneauConfig }) {
  return (
    <div className="plan-apercu" aria-hidden="true">
      {p.hauteurs.map((h, i) => (
        <div key={i} className="plan-apercu-col">
          <span className="plan-apercu-num">{i + 1}</span>
          {Array.from({ length: h }, (_, j) => (
            <span key={j} className="plan-apercu-boite" />
          ))}
        </div>
      ))}
    </div>
  );
}

/**
 * Création ou modification de la configuration : panneaux, colonnes, boîtes
 * par colonne. Raccourcis : même nombre pour toutes les colonnes, même
 * configuration pour tous les panneaux, ajout / retrait de colonne et de
 * boîte. Aperçu en direct.
 */
export default function ConfigurationPlan({ initiale, creation, busy, onAnnuler, onValider, connues }: Props) {
  const [ps, setPs] = useState<PanneauConfig[]>(initiale);
  const [detail, setDetail] = useState<Set<string>>(
    () => new Set(initiale.filter((p) => new Set(p.hauteurs).size > 1).map((p) => p.ref)),
  );
  const erreur = erreurConfiguration(ps);
  const total = totalEmplacements(ps);
  const tropPetites = connues ? colonnesTropPetites(ps, connues) : [];
  const maj = (ref: string, f: (p: PanneauConfig) => PanneauConfig) => setPs((l) => l.map((p) => (p.ref === ref ? f(p) : p)));

  return (
    <div className="plan-config">
      <p className="hint">
        Indiquez le nombre de colonnes et le nombre TOTAL de boîtes physiques de chaque colonne, boîtes déjà occupées comprises (5 boîtes dont 4 occupées : indiquez 5). Les boîtes existantes prennent place dans ces cases, elles ne s’y ajoutent pas. Les destinataires ne sont ni créés ni modifiés.
      </p>
      {ps.map((p, i) => {
        const reguliere = new Set(p.hauteurs).size <= 1;
        const ouvert = detail.has(p.ref);
        return (
          <section key={p.ref} className="form-card card plan-config-panneau" aria-label={`Panneau ${i + 1}`}>
            <div className="plan-config-ligne">
              <label className="field plan-config-champ">
                <span className="field-label">Panneau</span>
                <input
                  className="input"
                  value={p.panneau === null ? '' : String(p.panneau)}
                  maxLength={MAX_PANNEAU}
                  placeholder="Aucun"
                  disabled={p.existant}
                  onChange={(e) => maj(p.ref, (x) => ({ ...x, panneau: normaliserPanneau(e.target.value) }))}
                />
              </label>
              <label className="field plan-config-champ is-large">
                <span className="field-label">Désignation</span>
                <input
                  className="input"
                  value={p.designation}
                  maxLength={MAX_DESIGNATION}
                  placeholder="Hall A, Côté cour…"
                  onChange={(e) => maj(p.ref, (x) => ({ ...x, designation: e.target.value }))}
                />
              </label>
            </div>
            <div className="plan-config-ligne">
              <span className="plan-config-libelle">Colonnes</span>
              <Pas libelle="Colonnes" valeur={p.hauteurs.length} min={1} max={MAX_COLONNES_PLAN} onChange={(n) => maj(p.ref, (x) => nombreColonnes(x, n))} />
            </div>
            <div className="plan-config-ligne">
              <span className="plan-config-libelle">Boîtes par colonne</span>
              {reguliere ? (
                <Pas
                  libelle="Boîtes par colonne"
                  valeur={p.hauteurs[0] ?? 1}
                  min={1}
                  max={MAX_EMPLACEMENTS_COLONNE}
                  onChange={(n) => maj(p.ref, (x) => memeHauteur(x, n))}
                />
              ) : (
                <button type="button" className="btn btn-secondary" onClick={() => maj(p.ref, (x) => memeHauteur(x, Math.max(...x.hauteurs)))}>
                  MÊME NOMBRE PARTOUT
                </button>
              )}
            </div>
            <button
              type="button"
              className="link-btn"
              aria-expanded={ouvert}
              onClick={() =>
                setDetail((d) => {
                  const n = new Set(d);
                  if (n.has(p.ref)) n.delete(p.ref);
                  else n.add(p.ref);
                  return n;
                })
              }
            >
              {ouvert ? 'Masquer le détail par colonne' : 'Colonnes de hauteurs différentes…'}
            </button>
            {ouvert && (
              <div className="plan-config-colonnes">
                {p.hauteurs.map((h, c) => (
                  <div key={c} className="plan-config-ligne">
                    <span className="plan-config-libelle">Colonne {c + 1}</span>
                    <Pas
                      libelle={`Boîtes de la colonne ${c + 1}`}
                      valeur={h}
                      min={0}
                      max={MAX_EMPLACEMENTS_COLONNE}
                      onChange={(n) => maj(p.ref, (x) => ({ ...x, hauteurs: x.hauteurs.map((v, k) => (k === c ? Math.max(0, Math.min(MAX_EMPLACEMENTS_COLONNE, n)) : v)) }))}
                    />
                  </div>
                ))}
              </div>
            )}
            <Apercu p={p} />
            <p className="plan-config-total">
              {p.hauteurs.length} colonne{p.hauteurs.length > 1 ? 's' : ''} · {p.hauteurs.reduce((a, b) => a + b, 0)} boîtes
            </p>
            {ps.length > 1 && (
              <div className="plan-config-actions">
                {i === 0 && (
                  <button type="button" className="btn btn-secondary" onClick={() => setPs((l) => memeConfiguration(l, p))}>
                    MÊME CONFIGURATION POUR TOUS
                  </button>
                )}
                <button type="button" className="btn btn-secondary" onClick={() => setPs((l) => l.filter((x) => x.ref !== p.ref))}>
                  RETIRER CE PANNEAU
                </button>
              </div>
            )}
          </section>
        );
      })}
      {ps.length < MAX_PANNEAUX_PLAN && (
        <button
          type="button"
          className="btn btn-secondary btn-block"
          onClick={() => {
            const dernier = ps[ps.length - 1];
            setPs((l) => [...l, { ...panneauVide(), hauteurs: dernier ? dernier.hauteurs.map(bornerHauteur) : [5, 5, 5, 5] }]);
          }}
        >
          AJOUTER UN PANNEAU
        </button>
      )}
      {tropPetites.length > 0 && (
        <p className="hint is-alerte" role="status">
          {tropPetites
            .map((t) => `${t.panneau !== null ? `Panneau ${t.panneau}, c` : 'C'}olonne ${t.colonne} : ${t.boites} boîtes connues pour ${t.capacite} cases`)
            .join(' · ')}
          . Les boîtes en trop resteront « à positionner » (rien n’est supprimé).
        </p>
      )}
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      <button type="button" className="btn btn-primary btn-block" disabled={busy || !!erreur} onClick={() => onValider(ps)}>
        {creation ? `CRÉER LE PLAN (${total} BOÎTES)` : 'ENREGISTRER'}
      </button>
      <button type="button" className="link-btn" onClick={onAnnuler}>
        Annuler
      </button>
    </div>
  );
}
