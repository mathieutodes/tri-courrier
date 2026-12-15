import { useEffect, useMemo, useRef, useState } from 'react';
import { ensurePersonsLoaded, usePersonsState } from '../db/personStore';
import { ensureRuesLoaded, useRues } from '../db/rueStore';
import { useBoites } from '../db/boiteStore';
import { useTourneeActive } from '../db/tourneeStore';
import { messageErreur } from '../db/messages';
import {
  adressesDeLaTournee,
  ajouterBoite,
  boitesDeLAdresse,
  comparerNoms,
  confirmerBoite,
  detacherOccupant,
  emplacementsIdentiques,
  enregistrerEdition,
  fusionnerBoites,
  nouveauControle,
  retirerOccupant,
  terminerControle,
  type BoiteVue,
  type EmplacementSaisi,
  type OccupantSaisi,
} from '../services/controle';
import { dateFr } from '../services/exportListes';
import type { Person } from '../types/person';
import { MAX_PANNEAU, emplacementVide, validerEmplacement } from '../utils/emplacement';
import { BackIcon, ExportIcon, PlusIcon } from '../components/icons';
import PlanAdresse from '../plan/PlanAdresse';

const CLE_AFFICHAGE = 'tri-courrier.affichage-adresse';
function lireAffichage(cle: string): 'liste' | 'plan' {
  try {
    return sessionStorage.getItem(`${CLE_AFFICHAGE}:${cle}`) === 'plan' ? 'plan' : 'liste';
  } catch {
    return 'liste';
  }
}

function emplacementTexte(v: EmplacementSaisi): string {
  const parts = [
    v.panneau !== null ? `Panneau ${v.panneau}` : null,
    v.colonne !== null ? `Colonne ${v.colonne}` : null,
    v.logement ? `Logement ${v.logement}` : null,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : 'Emplacement non renseigné';
}

/** Nom affiché, suivi de « (RFX) » si le statut est activé. */
const nomComplet = (p: Person) => `${p.prenom ? `${p.nom} ${p.prenom}` : p.nom}${p.rfx === true ? ' (RFX)' : ''}`;

type Feuille =
  | { mode: 'actions'; cle: string }
  | { mode: 'editer'; cle: string }
  | { mode: 'retirer'; cle: string }
  | { mode: 'ajouter' }
  | { mode: 'fusionner'; cle: string };

/**
 * Contrôle des boîtes d'UNE adresse, dans l'ordre PHYSIQUE (panneau,
 * colonne, logement). Progression synchronisée entre téléphones.
 */
export default function ControleAdressePage({ cle }: { cle: string }) {
  const tournee = useTourneeActive();
  const personsState = usePersonsState();
  const rues = useRues();
  const toutesBoites = useBoites();
  const tid = tournee?.id ?? '';
  const [feuille, setFeuille] = useState<Feuille | null>(null);
  // FUSIONNER AVEC : boîte de départ, pendant le choix de la seconde.
  const [cleSource, setCleSource] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // Liste (contrôle) ou PLAN DES BOÎTES : choix gardé pour cette adresse.
  const [affichage, setAffichage] = useState<'liste' | 'plan'>(() => lireAffichage(cle));
  function afficher(a: 'liste' | 'plan') {
    setAffichage(a);
    try {
      sessionStorage.setItem(`${CLE_AFFICHAGE}:${cle}`, a);
    } catch {
      /* navigation privée : choix non mémorisé */
    }
  }

  useEffect(() => {
    ensurePersonsLoaded();
    ensureRuesLoaded();
  }, []);

  const pret = personsState.statut === 'pret' && personsState.tourneeId === tid;
  const persons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const boitesTournee = useMemo(() => toutesBoites.filter((b) => b.tourneeId === tid), [toutesBoites, tid]);
  const vues = useMemo(() => boitesDeLAdresse(cle, persons, boitesTournee), [cle, persons, boitesTournee]);
  const adresse = useMemo(
    () => adressesDeLaTournee(persons, boitesTournee, rues).find((a) => a.cle === cle) ?? null,
    [persons, boitesTournee, rues, cle],
  );
  const verifiees = vues.filter((v) => v.etat !== 'a-verifier').length;
  const total = vues.length;
  const pct = total > 0 ? Math.round((verifiees * 100) / total) : 0;
  const complet = total > 0 && verifiees === total;

  // Contrôle terminé : date du dernier contrôle complet enregistrée (une fois).
  const enregistre = useRef(false);
  useEffect(() => {
    if (!complet) {
      enregistre.current = false;
      return;
    }
    const aJour = vues.every(
      (v) => v.reelle?.controleCompletLe && v.verifieLe && v.reelle.controleCompletLe >= v.verifieLe,
    );
    if (!aJour && !enregistre.current) {
      enregistre.current = true;
      void terminerControle(vues);
    }
  }, [complet, vues]);

  const sections = useMemo(() => {
    const m = new Map<string, BoiteVue[]>();
    for (const v of vues) {
      const k = emplacementVide(v)
        ? 'Emplacement non renseigné'
        : v.panneau !== null
          ? `Panneau ${v.panneau}`
          : 'Sans panneau';
      m.set(k, [...(m.get(k) ?? []), v]);
    }
    return [...m.entries()];
  }, [vues]);

  const courante = feuille && 'cle' in feuille ? (vues.find((v) => v.cle === feuille.cle) ?? null) : null;

  // Boîte disparue entre-temps (synchronisation) : la sélection s'annule d'elle-même.
  const source = cleSource ? (vues.find((v) => v.cle === cleSource) ?? null) : null;

  function toucherBoite(v: BoiteVue) {
    if (!source) setFeuille({ mode: 'actions', cle: v.cle });
    else if (v.cle === source.cle) setCleSource(null);
    else setFeuille({ mode: 'fusionner', cle: v.cle });
  }

  async function agir(travail: () => Promise<void>, suite?: () => void) {
    setBusy(true);
    setMessage(null);
    try {
      await travail();
      suite?.();
    } catch (e) {
      setMessage(messageErreur(e));
    } finally {
      setBusy(false);
    }
  }

  function suivante(apres: BoiteVue) {
    const i = vues.findIndex((v) => v.cle === apres.cle);
    const ordre = [...vues.slice(i + 1), ...vues.slice(0, i)];
    const prochaine = ordre.find((v) => v.etat === 'a-verifier');
    setFeuille(prochaine ? { mode: 'actions', cle: prochaine.cle } : null);
  }

  const recap = {
    confirmes: vues.filter((v) => v.etat === 'confirme').reduce((n, v) => n + v.occupants.length, 0),
    ajoutes: vues.reduce((n, v) => n + (v.reelle?.nbAjoutes ?? 0), 0),
    modifies: vues.reduce((n, v) => n + (v.reelle?.nbModifies ?? 0), 0),
    retires: vues.reduce((n, v) => n + (v.reelle?.nbRetires ?? 0), 0),
  };

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={() => (window.location.hash = '/adresses')}>
          <BackIcon size={20} />
          <span>Adresses</span>
        </button>
        <button
          type="button"
          className="icon-btn appbar-action"
          aria-label="Exporter la liste de cette adresse"
          onClick={() => (window.location.hash = `/exporter/${encodeURIComponent(cle)}`)}
        >
          <ExportIcon size={19} />
        </button>
      </header>

      <div className="controle-progression">
        <p className="controle-adresse">{adresse?.adresse ?? '…'}</p>
        <p className="controle-compteur">
          {verifiees} / {total} boîte{total > 1 ? 's' : ''} vérifiée{verifiees > 1 ? 's' : ''} · {pct} %
        </p>
        <div className="barre" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100}>
          <span style={{ width: `${pct}%` }} />
        </div>
        <div className="plan-bascule" role="tablist" aria-label="Affichage">
          <button type="button" role="tab" aria-selected={affichage === 'liste'} className={affichage === 'liste' ? 'is-actif' : ''} onClick={() => afficher('liste')}>
            LISTE
          </button>
          <button type="button" role="tab" aria-selected={affichage === 'plan'} className={affichage === 'plan' ? 'is-actif' : ''} onClick={() => afficher('plan')}>
            PLAN DES BOÎTES
          </button>
        </div>
        {source && (
          <div className="fusion-bandeau" role="status">
            <span>Sélectionnez la boîte avec laquelle fusionner</span>
            <button type="button" className="btn btn-secondary" onClick={() => setCleSource(null)}>
              ANNULER
            </button>
          </div>
        )}
      </div>

      <div className="screen-body">
        {message && (
          <p className="field-error" role="alert">
            {message}
          </p>
        )}
        {!pret && <p className="empty-note">Chargement…</p>}

        {affichage === 'plan' && pret && !source && (
          <PlanAdresse
            tid={tid}
            cle={cle}
            adresse={vues[0]?.adresse ?? adresse?.adresse ?? ''}
            vues={vues}
            onActionsBoite={(c) => setFeuille({ mode: 'actions', cle: c })}
          />
        )}

        {affichage === 'liste' && complet && (
          <div className="form-card card recap">
            <span className="form-card-title">Contrôle terminé</span>
            <p className="etat-base-ligne">
              {total} boîte{total > 1 ? 's' : ''} contrôlée{total > 1 ? 's' : ''} · {recap.confirmes} destinataire
              {recap.confirmes > 1 ? 's' : ''} confirmé{recap.confirmes > 1 ? 's' : ''} · {recap.ajoutes} ajouté
              {recap.ajoutes > 1 ? 's' : ''} · {recap.modifies} modifié{recap.modifies > 1 ? 's' : ''} · {recap.retires}{' '}
              retiré{recap.retires > 1 ? 's' : ''}
            </p>
            {adresse?.dernierControleComplet && (
              <p className="hint">Dernier contrôle complet : {dateFr(adresse.dernierControleComplet)}</p>
            )}
            <button
              type="button"
              className="btn btn-primary btn-block"
              onClick={() => (window.location.hash = `/exporter/${encodeURIComponent(cle)}`)}
            >
              EXPORTER LA LISTE
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-block"
              disabled={busy}
              onClick={() => void agir(() => nouveauControle(vues))}
            >
              NOUVEAU CONTRÔLE
            </button>
          </div>
        )}

        {(affichage === 'liste' || source) && sections.map(([titre, boites]) => (
          <section key={titre} className="panneau-section">
            <h2 className="reglages-titre">{titre}</h2>
            <div className="boites-grille">
              {boites.map((v) => (
                <button
                  key={v.cle}
                  type="button"
                  className={`boite-carte is-${v.etat}${source?.cle === v.cle ? ' is-fusion' : ''}`}
                  aria-pressed={source ? source.cle === v.cle : undefined}
                  onClick={() => toucherBoite(v)}
                >
                  <span className="boite-carte-emplacement">
                    {[v.colonne !== null ? `Col. ${v.colonne}` : null, v.logement ? `Log. ${v.logement}` : null]
                      .filter(Boolean)
                      .join(' · ') || '—'}
                  </span>
                  <span className="boite-carte-noms">
                    {v.occupants.length === 0 ? (
                      <em>Boîte vide</em>
                    ) : (
                      v.occupants.map((p) => <span key={p.id}>{nomComplet(p)}</span>)
                    )}
                  </span>
                  <span className={`boite-etat is-${v.etat}`} aria-label={v.etat}>
                    {v.etat === 'confirme' ? '✓' : v.etat === 'modifie' ? '✎' : ''}
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}

        {pret && !source && affichage === 'liste' && (
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setFeuille({ mode: 'ajouter' })}>
            <PlusIcon size={18} /> AJOUTER UNE BOÎTE
          </button>
        )}
      </div>

      {feuille && (
        <div className="modal-backdrop feuille-fond" onClick={() => !busy && setFeuille(null)}>
          <div className="modal feuille" role="dialog" aria-label="Boîte aux lettres" onClick={(e) => e.stopPropagation()}>
            {feuille.mode === 'actions' && courante && (
              <>
                <p className="modal-text">{emplacementTexte(courante)}</p>
                <ul className="feuille-occupants">
                  {courante.occupants.length === 0 ? (
                    <li>
                      <em>Boîte vide</em>
                    </li>
                  ) : (
                    courante.occupants.map((p) => <li key={p.id}>{nomComplet(p)}</li>)
                  )}
                </ul>
                <div className="sync-actions">
                  <button
                    type="button"
                    className="btn btn-confirmer btn-block"
                    disabled={busy}
                    onClick={() => void agir(() => confirmerBoite(tid, courante), () => suivante(courante))}
                  >
                    CONFIRMER
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={busy}
                    onClick={() => setFeuille({ mode: 'editer', cle: courante.cle })}
                  >
                    ÉDITER
                  </button>
                  <button
                    type="button"
                    className="btn btn-secondary btn-block"
                    disabled={busy || vues.length < 2}
                    onClick={() => {
                      setMessage(null);
                      setCleSource(courante.cle);
                      setFeuille(null);
                    }}
                  >
                    FUSIONNER AVEC
                  </button>
                  {courante.occupants.length > 0 && (
                    <button
                      type="button"
                      className="btn btn-danger btn-block"
                      disabled={busy}
                      onClick={() => setFeuille({ mode: 'retirer', cle: courante.cle })}
                    >
                      SUPPRIMER
                    </button>
                  )}
                  <button type="button" className="link-btn" onClick={() => setFeuille(null)}>
                    Fermer
                  </button>
                </div>
              </>
            )}
            {feuille.mode === 'fusionner' && courante && source && (
              <ApercuFusion
                key={`${source.cle}+${courante.cle}`}
                a={source}
                b={courante}
                busy={busy}
                onAnnuler={() => setFeuille(null)}
                onFusionner={(emp) =>
                  void agir(() => fusionnerBoites(tid, source, courante, emp)).finally(() => {
                    setCleSource(null);
                    setFeuille(null);
                  })
                }
              />
            )}
            {feuille.mode === 'editer' && courante && (
              <EditionBoite
                onDetacher={(id, emp) =>
                  void agir(() => detacherOccupant(tid, courante, id, emp)).finally(() => setFeuille(null))
                }
                vue={courante}
                autres={persons.filter(
                  (p) => !courante.occupants.some((o) => o.id === p.id) && vues.some((v) => v.occupants.some((o) => o.id === p.id)),
                )}
                busy={busy}
                onAnnuler={() => setFeuille({ mode: 'actions', cle: courante.cle })}
                onValider={(emp, occ, rattacher) =>
                  void agir(() => enregistrerEdition(tid, courante, emp, occ, rattacher), () => setFeuille(null))
                }
              />
            )}
            {feuille.mode === 'retirer' && courante && (
              <RetraitOccupant
                vue={courante}
                busy={busy}
                onAnnuler={() => setFeuille({ mode: 'actions', cle: courante.cle })}
                onRetirer={(id) => void agir(() => retirerOccupant(tid, courante, id), () => setFeuille(null))}
              />
            )}
            {feuille.mode === 'ajouter' && adresse && (
              <EditionBoite
                vue={null}
                autres={[]}
                busy={busy}
                onAnnuler={() => setFeuille(null)}
                onValider={(emp, occ) => {
                  const ref = vues[0];
                  void agir(
                    () =>
                      ajouterBoite(
                        tid,
                        { adresse: ref?.adresse ?? adresse.adresse, numeroRue: ref?.numeroRue ?? adresse.numero, rueId: ref?.rueId ?? null },
                        emp,
                        occ,
                      ),
                    () => setFeuille(null),
                  );
                }}
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

/**
 * Emplacement saisi ; message si la saisie est invalide. Un emplacement déjà
 * enregistré et non touché (`actuel`) est repris tel quel.
 */
function lireEmplacement(saisie: ReturnType<typeof enTexte>, actuel: EmplacementSaisi | null): EmplacementSaisi | string {
  if (actuel) {
    const a = enTexte(actuel);
    if (a.panneau === saisie.panneau && a.colonne === saisie.colonne && a.logement === saisie.logement) {
      return { panneau: actuel.panneau, colonne: actuel.colonne, logement: actuel.logement };
    }
  }
  const { erreurs, valeur } = validerEmplacement(saisie);
  return erreurs.colonne ?? erreurs.panneau ?? valeur;
}

function ChampsEmplacement({
  valeur,
  onChange,
}: {
  valeur: { panneau: string; colonne: string; logement: string };
  onChange: (v: { panneau: string; colonne: string; logement: string }) => void;
}) {
  return (
    <div className="emplacement-champs">
      {(['panneau', 'colonne', 'logement'] as const).map((champ) => (
        <label key={champ} className="field">
          <span className="field-label">{{ panneau: 'Panneau', colonne: 'Colonne', logement: 'Logement' }[champ]}</span>
          <input
            className="input"
            type="text"
            inputMode={champ === 'colonne' ? 'numeric' : 'text'}
            autoCapitalize={champ === 'panneau' ? 'off' : undefined}
            maxLength={champ === 'panneau' ? MAX_PANNEAU : undefined}
            value={valeur[champ]}
            onChange={(e) => onChange({ ...valeur, [champ]: e.target.value })}
          />
        </label>
      ))}
    </div>
  );
}

const enTexte = (e: EmplacementSaisi) => ({
  panneau: e.panneau?.toString() ?? '',
  colonne: e.colonne?.toString() ?? '',
  logement: e.logement ?? '',
});

/** FUSIONNER : aperçu de tous les occupants, choix de l'emplacement s'il diffère, confirmation. */
function ApercuFusion({
  a,
  b,
  busy,
  onAnnuler,
  onFusionner,
}: {
  a: BoiteVue;
  b: BoiteVue;
  busy: boolean;
  onAnnuler: () => void;
  onFusionner: (e: EmplacementSaisi) => void;
}) {
  const identiques = emplacementsIdentiques(a, b);
  const [choix, setChoix] = useState<'a' | 'b' | 'autre' | null>(null);
  const [autre, setAutre] = useState(
    enTexte({ panneau: a.panneau ?? b.panneau, colonne: a.colonne ?? b.colonne, logement: a.logement ?? b.logement }),
  );
  const [erreur, setErreur] = useState<string | null>(null);
  const occupants = [...a.occupants, ...b.occupants].sort(comparerNoms);

  function valider() {
    const e = identiques || choix === 'b' ? b : choix === 'a' ? a : lireEmplacement(autre, null);
    if (typeof e === 'string') setErreur(e);
    else onFusionner(e);
  }

  return (
    <>
      <p className="modal-text">Fusionner ces deux boîtes ?</p>
      <p className="hint">Une seule boîte contiendra :</p>
      <ul className="feuille-occupants" aria-label="Occupants après la fusion">
        {occupants.length === 0 ? (
          <li>
            <em>Boîte vide</em>
          </li>
        ) : (
          occupants.map((p) => <li key={p.id}>{nomComplet(p)}</li>)
        )}
      </ul>
      {identiques ? (
        <p className="hint">{emplacementTexte(b)}</p>
      ) : (
        <>
          <span className="field-label">Quel emplacement conserver ?</span>
          {(
            [
              ['a', a],
              ['b', b],
            ] as const
          )
            .filter(([, v]) => !emplacementVide(v))
            .map(([c, v]) => (
              <label key={c} className="checkbox-row checkbox-row-neutral">
                <input type="radio" name="emplacement" checked={choix === c} onChange={() => setChoix(c)} />
                <span>{emplacementTexte(v)}</span>
              </label>
            ))}
          <label className="checkbox-row checkbox-row-neutral">
            <input type="radio" name="emplacement" checked={choix === 'autre'} onChange={() => setChoix('autre')} />
            <span>Compléter ou corriger</span>
          </label>
          {choix === 'autre' && <ChampsEmplacement valeur={autre} onChange={setAutre} />}
        </>
      )}
      <p className="hint">Aucun destinataire n’est supprimé. La boîte sera à vérifier.</p>
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onAnnuler}>
          ANNULER
        </button>
        <button type="button" className="btn btn-primary" disabled={busy || (!identiques && choix === null)} onClick={valider}>
          FUSIONNER
        </button>
      </div>
    </>
  );
}

/** Depuis ÉDITER : place UN occupant dans une boîte distincte (fiche conservée). */
function DetacherOccupant({
  vue,
  personne,
  busy,
  onAnnuler,
  onDetacher,
}: {
  vue: BoiteVue;
  personne: Person;
  busy: boolean;
  onAnnuler: () => void;
  onDetacher: (e: EmplacementSaisi) => void;
}) {
  const [lieu, setLieu] = useState(enTexte(vue));
  const [erreur, setErreur] = useState<string | null>(null);
  return (
    <>
      <p className="modal-text">Détacher « {nomComplet(personne)} » ?</p>
      <p className="hint">Sa fiche est conservée et placée dans une boîte distincte, à l’emplacement suivant :</p>
      <ChampsEmplacement valeur={lieu} onChange={setLieu} />
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onAnnuler}>
          ANNULER
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={() => {
            const e = lireEmplacement(lieu, vue);
            if (typeof e === 'string') setErreur(e);
            else onDetacher(e);
          }}
        >
          DÉTACHER
        </button>
      </div>
    </>
  );
}

/** ÉDITER une boîte (ou en AJOUTER une) : emplacement et occupants. */
function EditionBoite({
  vue,
  autres,
  busy,
  onAnnuler,
  onValider,
  onDetacher,
}: {
  vue: BoiteVue | null;
  autres: Person[];
  busy: boolean;
  onAnnuler: () => void;
  onValider: (e: EmplacementSaisi, o: OccupantSaisi[], rattacher: Person[]) => void;
  onDetacher?: (id: string, e: EmplacementSaisi) => void;
}) {
  const [panneau, setPanneau] = useState(vue?.panneau?.toString() ?? '');
  const [colonne, setColonne] = useState(vue?.colonne?.toString() ?? '');
  const [logement, setLogement] = useState(vue?.logement ?? '');
  const [occupants, setOccupants] = useState<OccupantSaisi[]>(
    vue ? vue.occupants.map((p) => ({ id: p.id, nom: p.nom, prenom: p.prenom ?? '' })) : [{ nom: '', prenom: '' }],
  );
  const [rattacher, setRattacher] = useState<string[]>([]);
  const [aDetacher, setADetacher] = useState<string | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  function maj(i: number, champ: 'nom' | 'prenom', valeur: string) {
    setOccupants(occupants.map((o, j) => (j === i ? { ...o, [champ]: valeur } : o)));
  }

  function valider() {
    const emplacement = lireEmplacement({ panneau, colonne, logement }, vue);
    if (typeof emplacement === 'string') {
      setErreur(emplacement);
      return;
    }
    if (occupants.some((o) => o.id && o.nom.trim() === '')) {
      setErreur('Le nom d’un occupant existant ne peut pas être vide (utilisez SUPPRIMER pour le retirer).');
      return;
    }
    onValider(
      emplacement,
      occupants,
      autres.filter((p) => rattacher.includes(p.id)),
    );
  }

  const personne = vue?.occupants.find((p) => p.id === aDetacher);
  if (vue && personne && onDetacher) {
    return (
      <DetacherOccupant
        vue={vue}
        personne={personne}
        busy={busy}
        onAnnuler={() => setADetacher(null)}
        onDetacher={(e) => onDetacher(personne.id, e)}
      />
    );
  }
  const partagee = !!onDetacher && (vue?.occupants.length ?? 0) > 1;
  // Détacher est immédiat : une saisie en cours doit d'abord être enregistrée.
  const saisieEnCours =
    !!vue &&
    (rattacher.length > 0 ||
      panneau !== (vue.panneau?.toString() ?? '') ||
      colonne !== (vue.colonne?.toString() ?? '') ||
      logement !== (vue.logement ?? '') ||
      occupants.some((o) => {
        const p = vue.occupants.find((x) => x.id === o.id);
        return p ? o.nom !== p.nom || o.prenom !== (p.prenom ?? '') : o.nom !== '' || o.prenom !== '';
      }));

  return (
    <>
      <p className="modal-text">{vue ? 'Éditer la boîte' : 'Ajouter une boîte'}</p>
      <div className="emplacement-champs">
        <label className="field">
          <span className="field-label">Panneau</span>
          <input className="input" type="text" inputMode="text" autoCapitalize="off" autoCorrect="off" maxLength={MAX_PANNEAU} value={panneau} onChange={(e) => setPanneau(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Colonne</span>
          <input className="input" inputMode="numeric" value={colonne} onChange={(e) => setColonne(e.target.value)} />
        </label>
        <label className="field">
          <span className="field-label">Logement</span>
          <input className="input" value={logement} onChange={(e) => setLogement(e.target.value)} />
        </label>
      </div>
      <span className="field-label">Occupants</span>
      {occupants.map((o, i) => (
        <div key={o.id ?? `n${i}`} className="occupant-ligne">
          <input
            className="input"
            aria-label="Nom"
            placeholder="NOM"
            autoCapitalize="characters"
            value={o.nom}
            onChange={(e) => maj(i, 'nom', e.target.value)}
          />
          <input
            className="input"
            aria-label="Prénom"
            placeholder="Prénom"
            value={o.prenom}
            onChange={(e) => maj(i, 'prenom', e.target.value)}
          />
          {partagee && o.id && (
            <button
              type="button"
              className="link-btn occupant-detacher"
              disabled={busy || saisieEnCours}
              onClick={() => setADetacher(o.id ?? null)}
            >
              Détacher {vue?.occupants.find((p) => p.id === o.id)?.nom}
            </button>
          )}
        </div>
      ))}
      <button type="button" className="link-btn" onClick={() => setOccupants([...occupants, { nom: '', prenom: '' }])}>
        + Ajouter un occupant
      </button>
      {autres.length > 0 && (
        <details className="rattacher">
          <summary className="link-btn">Rattacher un destinataire de cette adresse</summary>
          {[...autres].sort(comparerNoms).map((p) => (
            <label key={p.id} className="checkbox-row checkbox-row-neutral">
              <input
                type="checkbox"
                checked={rattacher.includes(p.id)}
                onChange={(e) =>
                  setRattacher(e.target.checked ? [...rattacher, p.id] : rattacher.filter((x) => x !== p.id))
                }
              />
              <span>
                {nomComplet(p)} <span className="hint">({emplacementTexte(p)})</span>
              </span>
            </label>
          ))}
        </details>
      )}
      {partagee && saisieEnCours && <p className="hint">Enregistrez vos modifications avant de détacher un occupant.</p>}
      {!vue && <p className="hint">Laissez les noms vides pour enregistrer une boîte vide.</p>}
      {erreur && (
        <p className="field-error" role="alert">
          {erreur}
        </p>
      )}
      <div className="form-actions">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onAnnuler}>
          ANNULER
        </button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={valider}>
          ENREGISTRER
        </button>
      </div>
    </>
  );
}

/** SUPPRIMER : choisir précisément l'occupant à retirer, confirmation explicite. */
function RetraitOccupant({
  vue,
  busy,
  onAnnuler,
  onRetirer,
}: {
  vue: BoiteVue;
  busy: boolean;
  onAnnuler: () => void;
  onRetirer: (id: string) => void;
}) {
  const [choix, setChoix] = useState<string | null>(vue.occupants.length === 1 ? vue.occupants[0].id : null);
  const p = vue.occupants.find((x) => x.id === choix);
  return (
    <>
      <p className="modal-text">Qui n’habite plus ici ?</p>
      {vue.occupants.map((o) => (
        <label key={o.id} className="checkbox-row checkbox-row-neutral">
          <input type="radio" name="retrait" checked={choix === o.id} onChange={() => setChoix(o.id)} />
          <span>{nomComplet(o)}</span>
        </label>
      ))}
      {p && <p className="hint">« {nomComplet(p)} » sera retiré de cette boîte. Les autres occupants sont conservés.</p>}
      <div className="form-actions">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onAnnuler}>
          ANNULER
        </button>
        <button type="button" className="btn btn-danger" disabled={busy || !p} onClick={() => p && onRetirer(p.id)}>
          RETIRER
        </button>
      </div>
    </>
  );
}
