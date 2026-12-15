import { useRef, useState } from 'react';
import {
  ajouterNomSaisi,
  changerBoiteCourante,
  definirPositionEntree,
  hauteurColonne,
  memeBoiteQuePrecedent,
  planActif,
  positionCourante,
  ajouterNomsDetectes,
  ajouterPanneau,
  allerA,
  colonnesDe,
  decalerEntree,
  definirColonnes,
  deplacerEntree,
  emplacementPrecedent,
  emplacements,
  emplacementSuivant,
  entreesDe,
  erreurNomPanneau,
  libelleEmplacement,
  modifierEntree,
  panneauSuivant,
  renommerPanneau,
  retirerEntree,
  type Brouillon,
  type DonneesNom,
  type EntreeBrouillon,
  type Emplacement,
  type Resultat,
} from '../../ajoutRapide/modele';
import { MAX_COLONNE } from '../../types/person';
import { MAX_PANNEAU } from '../../utils/emplacement';
import { AppareilPhotoIcon, PencilIcon, PlusIcon } from '../icons';
import ScanPanneau from './ScanPanneau';

interface Props {
  brouillon: Brouillon;
  maj: (f: (b: Brouillon) => Brouillon) => void;
  onTerminer: () => void;
}

type ModeSaisie = 'manuel' | 'photo';

/**
 * Étape 3 — saisie des noms à l'emplacement ACTIF, à la main ou par
 * photographie : les deux alimentent le même brouillon et le changement de
 * mode ne supprime jamais rien (le scan en cours reste en mémoire).
 */
export default function EtapeSaisie({ brouillon: b, maj, onTerminer }: Props) {
  const [mode, setMode] = useState<ModeSaisie>('manuel');
  const [erreur, setErreur] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [renommage, setRenommage] = useState(false);
  const [edition, setEdition] = useState<string | null>(null);
  const nomRef = useRef<HTMLInputElement>(null);
  const verrou = useRef(false);

  const actif: Emplacement = { panneauId: b.mode === 'colonne' ? null : b.actif.panneauId, colonne: b.actif.colonne };
  const nbColonnes = colonnesDe(b, actif.panneauId);
  const noms = entreesDe(b, actif.panneauId, actif.colonne);
  const suivant = emplacementSuivant(b);
  const precedent = emplacementPrecedent(b);
  const pSuivant = panneauSuivant(b);
  const panneauActif = b.panneaux.find((p) => p.id === actif.panneauId);
  const erreurRenommage = panneauActif ? erreurNomPanneau(b, panneauActif.id) : null;

  function appliquer(r: Resultat): boolean {
    if (r.erreur !== undefined) {
      setErreur(r.erreur);
      return false;
    }
    setErreur(null);
    const suivantB = r.brouillon;
    maj(() => suivantB);
    return true;
  }

  function aller(e: Emplacement | null) {
    if (!e) return;
    setErreur(null);
    setMessage(null);
    setEdition(null);
    maj((x) => allerA(x, e));
  }

  function majSaisie(champ: keyof Brouillon['saisie'], valeur: string | boolean) {
    maj((x) => ({ ...x, saisie: { ...x.saisie, [champ]: valeur } }));
  }

  /** Entrée ou bouton : un seul ajout, clavier conservé (focus dans le geste). */
  function ajouter(e: React.FormEvent) {
    e.preventDefault();
    if (verrou.current) return;
    verrou.current = true;
    requestAnimationFrame(() => {
      verrou.current = false;
    });
    setMessage(null);
    const boite = planActif(b) && positionCourante(b) <= hauteurColonne(b, actif.panneauId, actif.colonne) ? ` · boîte ${positionCourante(b)}` : '';
    if (appliquer(ajouterNomSaisi(b))) setMessage(`${b.saisie.nom.trim()} ajouté · ${libelleEmplacement(b, actif)}${boite}`);
    nomRef.current?.focus();
  }

  const compte = (e: Emplacement) => entreesDe(b, e.panneauId, e.colonne).length;
  const libelleScan = b.mode === 'colonne' ? 'SCANNER DES COLONNES' : 'SCANNER UN PANNEAU';

  return (
    <>
      <div className="card ar-carte ar-entete-saisie">
        <div className="ar-entete-ligne">
          <strong className="ar-adresse-texte">{b.adresse?.adresse}</strong>
          <span className="ar-total" aria-live="polite">
            {b.entrees.length} nom{b.entrees.length > 1 ? 's' : ''}
          </span>
        </div>

        {b.mode === 'panneau' && (
          <div className="ar-selection">
            <span className="field-label">Panneau</span>
            <div className="ar-puces" role="tablist" aria-label="Panneaux">
              {b.panneaux.map((p) => {
                const n = b.entrees.filter((e) => e.panneauId === p.id).length;
                const estActif = p.id === actif.panneauId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    role="tab"
                    aria-selected={estActif}
                    className={`ar-puce${estActif ? ' ar-actif' : ''}`}
                    onClick={() => aller({ panneauId: p.id, colonne: 1 })}
                  >
                    {p.nom.trim() || '?'}
                    {n > 0 && <span className="ar-puce-compte">{n}</span>}
                  </button>
                );
              })}
              <button
                type="button"
                className="ar-puce ar-puce-ajout"
                aria-label="Ajouter un panneau"
                onClick={() => {
                  const r = ajouterPanneau(b);
                  if (appliquer(r) && r.brouillon) {
                    const p = r.brouillon.panneaux[r.brouillon.panneaux.length - 1];
                    maj((x) => allerA(x, { panneauId: p.id, colonne: 1 }));
                    setRenommage(true);
                  }
                }}
              >
                <PlusIcon size={16} />
              </button>
            </div>
            {panneauActif &&
              (renommage ? (
                <label className="field ar-renommage">
                  <span className="field-label">Nom du panneau</span>
                  <input
                    className="input"
                    type="text"
                    autoFocus
                    autoCapitalize="characters"
                    autoCorrect="off"
                    autoComplete="off"
                    maxLength={MAX_PANNEAU}
                    value={panneauActif.nom}
                    onChange={(ev) => maj((x) => renommerPanneau(x, panneauActif.id, ev.target.value))}
                    onKeyDown={(ev) => {
                      if (ev.key === 'Enter' && !erreurRenommage) setRenommage(false);
                    }}
                  />
                  {erreurRenommage && <span className="field-error">{erreurRenommage}</span>}
                  <button type="button" className="btn btn-secondary" disabled={!!erreurRenommage} onClick={() => setRenommage(false)}>
                    OK
                  </button>
                </label>
              ) : (
                <button type="button" className="link-btn ar-lien" onClick={() => setRenommage(true)}>
                  <PencilIcon size={15} /> Renommer le panneau
                </button>
              ))}
          </div>
        )}

        <div className="ar-selection">
          <span className="field-label">Colonne</span>
          <div className="ar-puces" role="tablist" aria-label="Colonnes">
            {Array.from({ length: nbColonnes }, (_, i) => i + 1).map((c) => {
              const n = compte({ panneauId: actif.panneauId, colonne: c });
              const estActif = c === actif.colonne;
              return (
                <button
                  key={c}
                  type="button"
                  role="tab"
                  aria-selected={estActif}
                  className={`ar-puce ar-puce-colonne${estActif ? ' ar-actif' : ''}`}
                  onClick={() => aller({ panneauId: actif.panneauId, colonne: c })}
                >
                  {c}
                  <span className="ar-puce-compte">{n}</span>
                </button>
              );
            })}
            {nbColonnes < MAX_COLONNE && (
              <button
                type="button"
                className="ar-puce ar-puce-ajout"
                aria-label="Ajouter une colonne"
                onClick={() => appliquer(definirColonnes(b, actif.panneauId, nbColonnes + 1))}
              >
                <PlusIcon size={16} />
              </button>
            )}
          </div>
        </div>
      </div>

      <div className="ar-bandeau" role="status" aria-live="polite">
        {libelleEmplacement(b, actif)}
      </div>

      <div className="ar-segment" role="tablist" aria-label="Mode de saisie">
        <button type="button" role="tab" aria-selected={mode === 'manuel'} className={mode === 'manuel' ? 'ar-actif' : ''} onClick={() => setMode('manuel')}>
          <PencilIcon size={16} /> SAISIE MANUELLE
        </button>
        <button type="button" role="tab" aria-selected={mode === 'photo'} className={mode === 'photo' ? 'ar-actif' : ''} onClick={() => setMode('photo')}>
          <AppareilPhotoIcon size={17} /> {libelleScan}
        </button>
      </div>

      {erreur && <p className="field-error" role="alert">{erreur}</p>}

      {mode === 'manuel' && planActif(b) && (
        <BoiteCourante
          position={positionCourante(b)}
          total={hauteurColonne(b, actif.panneauId, actif.colonne)}
          peutRegrouper={noms.some((e) => typeof e.position === 'number')}
          onSens={(sens) => maj((x) => changerBoiteCourante(x, sens))}
          onMemeBoite={() => maj((x) => memeBoiteQuePrecedent(x))}
        />
      )}

      {mode === 'manuel' && (
        <form className="card ar-carte" onSubmit={ajouter} noValidate>
          <label className="field">
            <span className="field-label">NOM *</span>
            <input
              ref={nomRef}
              className="input"
              type="text"
              name="ajout-rapide-nom"
              autoCapitalize="characters"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="done"
              value={b.saisie.nom}
              onChange={(e) => majSaisie('nom', e.target.value)}
            />
          </label>
          <label className="field">
            <span className="field-label">Prénom</span>
            <input
              className="input"
              type="text"
              name="ajout-rapide-prenom"
              autoCapitalize="words"
              autoCorrect="off"
              autoComplete="off"
              spellCheck={false}
              enterKeyHint="done"
              value={b.saisie.prenom}
              onChange={(e) => majSaisie('prenom', e.target.value)}
            />
          </label>
          <details
            className="ar-options"
            open={b.saisie.optionsOuvertes}
            onToggle={(e) => {
              const ouvert = (e.currentTarget as HTMLDetailsElement).open;
              if (ouvert !== b.saisie.optionsOuvertes) majSaisie('optionsOuvertes', ouvert);
            }}
          >
            <summary>Options</summary>
            <label className="field">
              <span className="field-label">Logement</span>
              <input className="input" type="text" autoComplete="off" placeholder="ex. 314, A12" value={b.saisie.logement} onChange={(e) => majSaisie('logement', e.target.value)} />
            </label>
            <label className="checkbox-row checkbox-row-neutral">
              <input type="checkbox" checked={b.saisie.rfx} onChange={(e) => majSaisie('rfx', e.target.checked)} />
              <span>RFX</span>
            </label>
            <label className="checkbox-row checkbox-row-neutral">
              <input type="checkbox" checked={b.saisie.reexpedition} onChange={(e) => majSaisie('reexpedition', e.target.checked)} />
              <span>Réexpédition (sans date)</span>
            </label>
            <label className="field">
              <span className="field-label">Remarque</span>
              <textarea className="input textarea" rows={2} autoComplete="off" value={b.saisie.remarque} onChange={(e) => majSaisie('remarque', e.target.value)} />
            </label>
          </details>
          <button type="submit" className="btn btn-primary btn-lg btn-block">
            + AJOUTER LE NOM
          </button>
          {message && <p className="ar-info" role="status">{message}</p>}
        </form>
      )}

      {/* Monté en permanence : revenir à la saisie manuelle ne perd pas le scan en cours. */}
      <div hidden={mode !== 'photo'}>
        <ScanPanneau
          brouillon={b}
          actif={actif}
          onAjouter={(noms) => {
            const ok = appliquer(ajouterNomsDetectes(b, noms));
            if (ok) {
              setMessage(`${noms.length} nom${noms.length > 1 ? 's' : ''} ajouté${noms.length > 1 ? 's' : ''} au brouillon.`);
              setMode('manuel');
            }
            return ok;
          }}
          onSaisieManuelle={() => setMode('manuel')}
        />
      </div>

      <ListeNoms
        brouillon={b}
        noms={noms}
        titre={`${libelleEmplacement(b, actif)} — ${noms.length} nom${noms.length > 1 ? 's' : ''}`}
        edition={edition}
        setEdition={setEdition}
        onEditer={(id, d, vers) => {
          // Modification et déplacement appliqués ENSEMBLE (un seul état).
          const r = modifierEntree(b, id, d);
          return appliquer(r.brouillon ? deplacerEntree(r.brouillon, id, vers) : r);
        }}
        onDecaler={(id, sens) => maj((x) => decalerEntree(x, id, sens))}
        onRetirer={(id) => maj((x) => retirerEntree(x, id))}
        boites={planActif(b) ? hauteurColonne(b, actif.panneauId, actif.colonne) : 0}
        onPosition={(id, p) => maj((x) => definirPositionEntree(x, id, p))}
      />

      <div className="ar-navigation">
        <button type="button" className="btn btn-secondary" disabled={!precedent} onClick={() => aller(precedent)}>
          PRÉCÉDENT
        </button>
        {suivant && suivant.panneauId === actif.panneauId ? (
          <button type="button" className="btn btn-secondary" onClick={() => aller(suivant)}>
            COLONNE SUIVANTE
          </button>
        ) : (
          <button type="button" className="btn btn-primary" onClick={onTerminer}>
            TERMINER LA SAISIE
          </button>
        )}
        {pSuivant && (
          <button type="button" className="btn btn-secondary ar-nav-large" onClick={() => aller({ panneauId: pSuivant.id, colonne: 1 })}>
            PANNEAU SUIVANT ({pSuivant.nom.trim() || '?'})
          </button>
        )}
        {suivant && (
          <button type="button" className="btn btn-ghost ar-nav-large" onClick={onTerminer}>
            Terminer la saisie
          </button>
        )}
      </div>
    </>
  );
}

function ListeNoms({
  brouillon: b,
  noms,
  titre,
  edition,
  setEdition,
  onEditer,
  onDecaler,
  onRetirer,
  boites,
  onPosition,
}: {
  boites: number;
  onPosition: (id: string, position: number | null) => void;
  brouillon: Brouillon;
  noms: EntreeBrouillon[];
  titre: string;
  edition: string | null;
  setEdition: (id: string | null) => void;
  onEditer: (id: string, d: DonneesNom, vers: Emplacement) => boolean;
  onDecaler: (id: string, sens: -1 | 1) => void;
  onRetirer: (id: string) => void;
}) {
  if (noms.length === 0) {
    return <p className="ar-detail ar-vide">Aucun nom dans cet emplacement pour le moment.</p>;
  }
  return (
    <section className="card ar-carte" aria-label="Noms de l’emplacement actif">
      <span className="form-card-title">{titre}</span>
      <ol className="ar-noms">
        {noms.map((e, i) =>
          edition === e.id ? (
            <li key={e.id}>
              <EditionNom
                brouillon={b}
                entree={e}
                onAnnuler={() => setEdition(null)}
                onValider={(d, vers) => {
                  if (onEditer(e.id, d, vers)) setEdition(null);
                }}
              />
            </li>
          ) : (
            <li key={e.id} className="ar-nom">
              {boites > 0 ? (
                <select
                  className="ar-nom-boite"
                  aria-label={`Boîte de ${e.nom}`}
                  value={typeof e.position === 'number' ? e.position : ''}
                  onChange={(ev) => onPosition(e.id, ev.target.value === '' ? null : Number(ev.target.value))}
                >
                  <option value="">—</option>
                  {Array.from({ length: boites }, (_, k) => (
                    <option key={k} value={k + 1}>
                      B{k + 1}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="ar-nom-rang">{i + 1}</span>
              )}
              <span className="ar-nom-texte">
                <strong>{e.nom}</strong> {e.prenom}
                <span className="ar-badges">
                  {e.source === 'photo' && <span className="ar-badge">photo</span>}
                  {e.logement && <span className="ar-badge">log. {e.logement}</span>}
                  {e.rfx && <span className="ar-badge">RFX</span>}
                  {e.reexpedition && <span className="ar-badge ar-badge-alerte">Réexp.</span>}
                  {e.remarque && <span className="ar-badge">remarque</span>}
                </span>
              </span>
              <span className="ar-nom-actions">
                <button type="button" className="ar-mini" aria-label={`Monter ${e.nom}`} disabled={i === 0} onClick={() => onDecaler(e.id, -1)}>
                  ↑
                </button>
                <button type="button" className="ar-mini" aria-label={`Descendre ${e.nom}`} disabled={i === noms.length - 1} onClick={() => onDecaler(e.id, 1)}>
                  ↓
                </button>
                <button type="button" className="ar-mini" aria-label={`Modifier ${e.nom}`} onClick={() => setEdition(e.id)}>
                  <PencilIcon size={15} />
                </button>
                <button type="button" className="ar-mini ar-mini-danger" aria-label={`Retirer ${e.nom} du brouillon`} onClick={() => onRetirer(e.id)}>
                  ✕
                </button>
              </span>
            </li>
          ),
        )}
      </ol>
    </section>
  );
}

function EditionNom({
  brouillon: b,
  entree,
  onAnnuler,
  onValider,
}: {
  brouillon: Brouillon;
  entree: EntreeBrouillon;
  onAnnuler: () => void;
  onValider: (d: DonneesNom, vers: Emplacement) => void;
}) {
  const [d, setD] = useState<Required<DonneesNom>>({
    nom: entree.nom,
    prenom: entree.prenom,
    logement: entree.logement,
    rfx: entree.rfx,
    reexpedition: entree.reexpedition,
    remarque: entree.remarque,
  });
  const lieux = emplacements(b);
  const cle = (e: Emplacement) => `${e.panneauId ?? ''}|${e.colonne}`;
  const [lieu, setLieu] = useState(cle(entree));
  return (
    <form
      className="ar-edition"
      onSubmit={(e) => {
        e.preventDefault();
        const vers = lieux.find((x) => cle(x) === lieu) ?? entree;
        onValider(d, vers);
      }}
    >
      <label className="field">
        <span className="field-label">NOM *</span>
        <input className="input" autoCapitalize="characters" autoComplete="off" value={d.nom} onChange={(e) => setD({ ...d, nom: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Prénom</span>
        <input className="input" autoComplete="off" value={d.prenom} onChange={(e) => setD({ ...d, prenom: e.target.value })} />
      </label>
      <label className="field">
        <span className="field-label">Emplacement</span>
        <select className="input" value={lieu} onChange={(e) => setLieu(e.target.value)}>
          {lieux.map((x) => (
            <option key={cle(x)} value={cle(x)}>
              {libelleEmplacement(b, x)}
            </option>
          ))}
        </select>
      </label>
      <label className="field">
        <span className="field-label">Logement</span>
        <input className="input" autoComplete="off" value={d.logement} onChange={(e) => setD({ ...d, logement: e.target.value })} />
      </label>
      <label className="checkbox-row checkbox-row-neutral">
        <input type="checkbox" checked={d.rfx} onChange={(e) => setD({ ...d, rfx: e.target.checked })} />
        <span>RFX</span>
      </label>
      <label className="checkbox-row checkbox-row-neutral">
        <input type="checkbox" checked={d.reexpedition} onChange={(e) => setD({ ...d, reexpedition: e.target.checked })} />
        <span>Réexpédition (sans date)</span>
      </label>
      <label className="field">
        <span className="field-label">Remarque</span>
        <textarea className="input textarea" rows={2} value={d.remarque} onChange={(e) => setD({ ...d, remarque: e.target.value })} />
      </label>
      <div className="form-actions">
        <button type="button" className="btn btn-secondary" onClick={onAnnuler}>
          ANNULER
        </button>
        <button type="submit" className="btn btn-primary">
          ENREGISTRER
        </button>
      </div>
    </form>
  );
}

/** Plan des boîtes : boîte que prendra le prochain nom, de haut en bas. */
function BoiteCourante({
  position,
  total,
  peutRegrouper,
  onSens,
  onMemeBoite,
}: {
  position: number;
  total: number;
  peutRegrouper: boolean;
  onSens: (sens: -1 | 1) => void;
  onMemeBoite: () => void;
}) {
  const pleine = position > total;
  return (
    <div className="card ar-carte ar-boite-courante" role="group" aria-label="Boîte courante">
      <div className="ar-boite-ligne">
        <button type="button" className="btn btn-secondary ar-boite-btn" aria-label="Boîte précédente" disabled={position <= 1} onClick={() => onSens(-1)}>
          ◀
        </button>
        <span className="ar-boite-texte" aria-live="polite">
          {pleine ? (
            'Colonne remplie : les noms suivants seront à positionner'
          ) : (
            <>
              Boîte <strong>{position}</strong> / {total}
              <small>de haut en bas</small>
            </>
          )}
        </span>
        <button type="button" className="btn btn-secondary ar-boite-btn" disabled={pleine} onClick={() => onSens(1)}>
          BOÎTE VIDE ▶
        </button>
      </div>
      {peutRegrouper && (
        <button type="button" className="link-btn" onClick={onMemeBoite}>
          Même boîte que le nom précédent
        </button>
      )}
    </div>
  );
}
