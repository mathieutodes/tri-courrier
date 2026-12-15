import { useMemo, useState } from 'react';
import { enregistrerColonnesPlan, useColonnesPlan } from '../db/boiteStore';
import { messageErreur } from '../db/messages';
import type { BoiteVue } from '../services/controle';
import ConfigurationPlan from './ConfigurationPlan';
import { boitesParColonne, configurationInitiale, lignesDepuisConfiguration, type PanneauConfig } from './configuration';
import FicheBoitePlan from './FicheBoitePlan';
import {
  ajouterEmplacement,
  bilanColonne,
  construirePlan,
  deplacer,
  emplacementsDe,
  libelleBilan,
  liberer,
  lignesDeLAdresse,
  placer,
  remplirDeHautEnBas,
  supprimerEmplacement,
  type ColonneVue,
  type PlanColonne,
} from './modele';
import PlanBoites, { type SelectionPlan } from './PlanBoites';

interface Props {
  tid: string;
  /** Adresse telle qu'enregistrée (première boîte ou adresse de la liste). */
  adresse: string;
  cle: string;
  vues: BoiteVue[];
  /** Actions existantes du contrôle (CONFIRMER, ÉDITER, FUSIONNER, SUPPRIMER). */
  onActionsBoite: (cle: string) => void;
}

const nomsDe = (v: BoiteVue) => (v.occupants.length === 0 ? 'Boîte sans nom' : v.occupants.map((p) => (p.prenom ? `${p.nom} ${p.prenom}` : p.nom)).join(', '));

/**
 * PLAN DES BOÎTES d'une adresse dans VÉRIFICATION ADRESSE : création,
 * configuration, consultation et réorganisation. Facultatif : sans plan,
 * l'adresse fonctionne exactement comme avant.
 */
export default function PlanAdresse({ tid, adresse, cle, vues, onActionsBoite }: Props) {
  const toutes = useColonnesPlan();
  const lignes = useMemo(() => lignesDeLAdresse(toutes, tid, cle), [toutes, tid, cle]);
  const plan = useMemo(() => construirePlan(lignes, vues), [lignes, vues]);
  const [config, setConfig] = useState<PanneauConfig[] | null>(null);
  const [selection, setSelection] = useState<SelectionPlan | null>(null);
  const [suppression, setSuppression] = useState(false);
  const [annulation, setAnnulation] = useState<PlanColonne[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const existe = lignes.length > 0;

  async function agir(travail: () => Promise<void>) {
    setBusy(true);
    setMessage(null);
    try {
      await travail();
    } catch (e) {
      setMessage(messageErreur(e));
    } finally {
      setBusy(false);
    }
  }

  /** Écrit l'ordre COMPLET de colonnes (une transaction) ; mémorise l'état d'avant. */
  function ecrire(changements: { col: ColonneVue; emplacements: (string | null)[] }[], annulable = true) {
    const avant = changements.map(({ col }) => ({ ...col.ligne, emplacements: emplacementsDe(col) }));
    return agir(async () => {
      await enregistrerColonnesPlan(changements.map(({ col, emplacements }) => ({ ...col.ligne, emplacements })));
      setAnnulation(annulable ? avant : null);
    });
  }

  // Sélection relue dans le plan à jour (après un déplacement ou une synchronisation).
  const courante = useMemo(() => {
    if (!selection) return null;
    const col = plan.panneaux.flatMap((p) => p.colonnes).find((c) => c.ligne.id === selection.colonne.ligne.id);
    if (!col) return null;
    const cleBoite = selection.emplacement.boite?.cle;
    const emp = cleBoite ? col.emplacements.find((e) => e.boite?.cle === cleBoite) : col.emplacements[selection.emplacement.position - 1];
    return emp ? { ...selection, colonne: col, emplacement: emp } : null;
  }, [selection, plan]);

  if (config) {
    return (
      <ConfigurationPlan
        initiale={config}
        connues={boitesParColonne(vues)}
        creation={!existe}
        busy={busy}
        onAnnuler={() => setConfig(null)}
        onValider={(ps) =>
          void agir(async () => {
            const r = lignesDepuisConfiguration(ps, lignes, tid, adresse);
            await enregistrerColonnesPlan(r.lignes);
            setAnnulation(null);
            setConfig(null);
            if (r.boitesARepositionner > 0) {
              setMessage(`${r.boitesARepositionner} boîte${r.boitesARepositionner > 1 ? 's sont' : ' est'} à repositionner (aucune n’a été supprimée).`);
            }
          })
        }
      />
    );
  }

  if (!existe) {
    return (
      <div className="form-card card plan-invite">
        <span className="form-card-title">Plan des boîtes</span>
        <p className="hint">Aucun plan pour cette adresse. Créez-le pour voir chaque boîte à sa place réelle et la retrouver d’un coup d’œil.</p>
        <button type="button" className="btn btn-primary btn-block" onClick={() => setConfig(configurationInitiale(vues, []))}>
          CRÉER LE PLAN
        </button>
      </div>
    );
  }

  const aPositionner = plan.panneaux.flatMap((p) => p.colonnes.filter((c) => c.aPositionner.length > 0).map((c) => ({ p, c })));
  const bilans = plan.panneaux.flatMap((p) => p.colonnes.map((c) => ({ p, c, b: bilanColonne(c) })));
  const global = bilans.reduce((t, { b }) => ({ total: t.total + b.total, occupees: t.occupees + b.occupees, vides: t.vides + b.vides }), { total: 0, occupees: 0, vides: 0 });
  const nbAPositionner = bilans.reduce((n, { b }) => n + b.aPositionner, 0);
  const nomColonne = (p: { panneau: unknown }, c: { colonne: number }) => `${p.panneau !== null ? `Panneau ${String(p.panneau)} · ` : ''}Colonne ${c.colonne}`;
  const sel = courante;
  const libre = sel ? sel.colonne.emplacements.findIndex((e) => e.boite === null && e.cle === null) : -1;

  return (
    <div className="plan-adresse">
      {message && (
        <p className="field-error" role="status">
          {message}
        </p>
      )}
      <PlanBoites
        plan={plan}
        edition
        onToucher={(s) => {
          setSuppression(false);
          setSelection(s);
        }}
        onDeplacer={(col, de, vers) => void ecrire([{ col, emplacements: deplacer(emplacementsDe(col), de, vers) }])}
      />
      <details className="plan-bilan">
        <summary>
          <span>Cases physiques : {libelleBilan(global)}</span>
          {nbAPositionner > 0 && <span className="plan-bilan-apos"> · {nbAPositionner} boîte{nbAPositionner > 1 ? 's' : ''} à positionner (hors cases)</span>}
        </summary>
        <ul className="plan-bilan-liste">
          {bilans.map(({ p, c, b }) => (
            <li key={c.ligne.id}>
              <span className="plan-bilan-col">{nomColonne(p, c)}</span>
              <span>{libelleBilan(b)}</span>
              {b.aPositionner > 0 && <span className="hint"> + {b.aPositionner} à positionner</span>}
            </li>
          ))}
        </ul>
      </details>
      <div className="plan-actions-barre">
        {annulation && (
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy}
            onClick={() => {
              const avant = annulation;
              void agir(async () => {
                await enregistrerColonnesPlan(avant);
                setAnnulation(null);
              });
            }}
          >
            ANNULER LE DERNIER CHANGEMENT
          </button>
        )}
        <button type="button" className="btn btn-secondary" onClick={() => setConfig(configurationInitiale(vues, lignes))}>
          CONFIGURER LE PLAN
        </button>
      </div>

      {aPositionner.length > 0 && (
        <section className="form-card card plan-a-positionner">
          <span className="form-card-title">À positionner</span>
          <p className="hint">
            Boîtes dont la position verticale n’est pas encore connue : elles ne sont pas des cases supplémentaires. Touchez les noms dans l’ordre réel, de haut en bas : chacun prend le premier emplacement vide de sa colonne, sans agrandir la colonne.
          </p>
          {aPositionner.map(({ p, c }) => (
            <div key={c.ligne.id} className="plan-a-positionner-col">
              <span className="plan-a-positionner-titre">
                {nomColonne(p, c)} <span className="hint">— {libelleBilan(bilanColonne(c))}</span>
              </span>
              {bilanColonne(c).excedent > 0 && (
                <p className="hint is-alerte" role="status">
                  {bilanColonne(c).excedent > 1
                    ? `Plus de boîtes que de cases libres : ${bilanColonne(c).excedent} boîtes ne peuvent pas être placées. Elles restent ici`
                    : 'Plus de boîtes que de cases libres : 1 boîte ne peut pas être placée. Elle reste ici'}
                  {' '}(rien n’est supprimé) ; si la colonne compte réellement plus de boîtes, modifiez sa capacité (CONFIGURER LE PLAN).
                </p>
              )}
              <div className="plan-puces">
                {c.aPositionner.map((v) => (
                  <button
                    key={v.cle}
                    type="button"
                    className="plan-puce"
                    disabled={busy}
                    onClick={() => {
                      const e = emplacementsDe(c);
                      if (!e.includes(null)) {
                        setMessage(`Colonne ${c.colonne} complète (${c.emplacements.length} cases) : la boîte reste à positionner. Si la colonne compte réellement plus de boîtes, modifiez sa capacité (CONFIGURER LE PLAN).`);
                        return;
                      }
                      void ecrire([{ col: c, emplacements: remplirDeHautEnBas(e, [v.cle]) }]);
                    }}
                  >
                    {nomsDe(v)}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </section>
      )}

      {plan.horsPlan.length > 0 && (
        <section className="form-card card plan-hors-plan">
          <span className="form-card-title">Hors du plan</span>
          <p className="hint">Leur panneau ou leur colonne ne figure pas dans le plan. Corrigez leur emplacement (ÉDITER) ou ajoutez la colonne (CONFIGURER LE PLAN).</p>
          <ul className="plan-hors-liste">
            {plan.horsPlan.map((v) => (
              <li key={v.cle}>
                <button type="button" className="link-btn" onClick={() => onActionsBoite(v.cle)}>
                  {nomsDe(v)}
                </button>
                <span className="hint">
                  {[v.panneau !== null ? `Panneau ${v.panneau}` : null, v.colonne !== null ? `Colonne ${v.colonne}` : 'Colonne non renseignée'].filter(Boolean).join(' · ')}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {sel && (
        <div className="modal-backdrop feuille-fond" onClick={() => !busy && setSelection(null)}>
          <div className="modal feuille" role="dialog" aria-label="Emplacement du plan" onClick={(e) => e.stopPropagation()}>
            {sel.emplacement.boite ? (
              <>
                <FicheBoitePlan boite={sel.emplacement.boite} colonne={sel.colonne.colonne} position={sel.emplacement.position} />
                <div className="plan-monter-descendre">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || sel.emplacement.position <= 1}
                    onClick={() => {
                      const i = sel.emplacement.position - 1;
                      void ecrire([{ col: sel.colonne, emplacements: deplacer(emplacementsDe(sel.colonne), i, i - 1) }]);
                    }}
                  >
                    ▲ MONTER
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || sel.emplacement.position >= sel.colonne.emplacements.length}
                    onClick={() => {
                      const i = sel.emplacement.position - 1;
                      void ecrire([{ col: sel.colonne, emplacements: deplacer(emplacementsDe(sel.colonne), i, i + 1) }]);
                    }}
                  >
                    ▼ DESCENDRE
                  </button>
                </div>
                <div className="sync-actions">
                  <button
                    type="button"
                    className="btn btn-primary btn-block"
                    onClick={() => {
                      const c = sel.emplacement.boite!.cle;
                      setSelection(null);
                      onActionsBoite(c);
                    }}
                  >
                    CONFIRMER, ÉDITER, AJOUTER UN NOM…
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={busy}
                    onClick={() => {
                      void ecrire([{ col: sel.colonne, emplacements: liberer(emplacementsDe(sel.colonne), sel.emplacement.position - 1) }]);
                      setSelection(null);
                    }}
                  >
                    VIDER L’EMPLACEMENT (BOÎTE À POSITIONNER)
                  </button>
                  <button type="button" className="link-btn" onClick={() => setSelection(null)}>
                    Fermer
                  </button>
                </div>
              </>
            ) : (
              <>
                <p className="modal-text">
                  Colonne {sel.colonne.colonne} · Position {sel.emplacement.position} · {sel.emplacement.cle ? 'boîte non disponible sur ce téléphone' : 'emplacement vide'}
                </p>
                {!sel.emplacement.cle && sel.colonne.aPositionner.length > 0 && (
                  <>
                    <span className="field-label">Placer ici</span>
                    <div className="plan-puces">
                      {sel.colonne.aPositionner.map((v) => (
                        <button
                          key={v.cle}
                          type="button"
                          className="plan-puce"
                          disabled={busy}
                          onClick={() => {
                            void ecrire([{ col: sel.colonne, emplacements: placer(emplacementsDe(sel.colonne), sel.emplacement.position - 1, v.cle) }]);
                            setSelection(null);
                          }}
                        >
                          {nomsDe(v)}
                        </button>
                      ))}
                    </div>
                  </>
                )}
                <div className="plan-monter-descendre">
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || sel.emplacement.position <= 1}
                    onClick={() => {
                      const i = sel.emplacement.position - 1;
                      void ecrire([{ col: sel.colonne, emplacements: deplacer(emplacementsDe(sel.colonne), i, i - 1) }]);
                    }}
                  >
                    ▲ MONTER
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={busy || sel.emplacement.position >= sel.colonne.emplacements.length}
                    onClick={() => {
                      const i = sel.emplacement.position - 1;
                      void ecrire([{ col: sel.colonne, emplacements: deplacer(emplacementsDe(sel.colonne), i, i + 1) }]);
                    }}
                  >
                    ▼ DESCENDRE
                  </button>
                </div>
                <div className="sync-actions">
                  {sel.emplacement.cle && (
                    <button
                      type="button"
                      className="btn btn-secondary btn-block"
                      disabled={busy}
                      onClick={() => {
                        void ecrire([{ col: sel.colonne, emplacements: liberer(emplacementsDe(sel.colonne), sel.emplacement.position - 1) }]);
                        setSelection(null);
                      }}
                    >
                      LIBÉRER L’EMPLACEMENT
                    </button>
                  )}
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={busy || sel.colonne.emplacements.length >= 40}
                    onClick={() => void ecrire([{ col: sel.colonne, emplacements: ajouterEmplacement(emplacementsDe(sel.colonne), sel.emplacement.position) }])}
                  >
                    AJOUTER UN EMPLACEMENT EN DESSOUS
                  </button>
                  {!sel.emplacement.cle &&
                    (suppression ? (
                      <div className="plan-confirmation" role="alert">
                        <p className="modal-text">Supprimer cet emplacement ? Les boîtes du dessous remontent d’un cran. Aucun destinataire n’est supprimé.</p>
                        <button
                          type="button"
                          className="btn btn-danger btn-block"
                          disabled={busy}
                          onClick={() => {
                            void ecrire([{ col: sel.colonne, emplacements: supprimerEmplacement(emplacementsDe(sel.colonne), sel.emplacement.position - 1) }]);
                            setSelection(null);
                            setSuppression(false);
                          }}
                        >
                          CONFIRMER LA SUPPRESSION
                        </button>
                        <button type="button" className="link-btn" onClick={() => setSuppression(false)}>
                          Annuler
                        </button>
                      </div>
                    ) : (
                      <button type="button" className="btn btn-danger btn-block" disabled={busy} onClick={() => setSuppression(true)}>
                        SUPPRIMER CET EMPLACEMENT
                      </button>
                    ))}
                  {libre === -1 && sel.colonne.aPositionner.length > 0 && <p className="hint">Aucun emplacement libre dans cette colonne.</p>}
                  <button type="button" className="link-btn" onClick={() => setSelection(null)}>
                    Fermer
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
