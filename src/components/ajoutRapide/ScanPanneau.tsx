import { useEffect, useMemo, useRef, useState } from 'react';
import {
  colonnesDe,
  erreurNom,
  hauteurColonne,
  planActif,
  libelleEmplacement,
  type Brouillon,
  type DonneesNom,
  type Emplacement,
} from '../../ajoutRapide/modele';
import { interpreterLigne, marquerDoublons, nettoyerTexte, SEUIL_CONFIANCE, type Candidat } from '../../ajoutRapide/ocr/analyseNoms';
import { analyserHybride, relireEtiquette, type Controle, type EtatHybride, type ModeAnalyse, type MoteurUtilise } from '../../ajoutRapide/ocr/hybride';
import type { Existant } from '../../ajoutRapide/ocr/lectures';
import { ameliorer, chargerPhoto, liberer, orienter, REGLAGES_INITIAUX, type Recadrage, type Reglages } from '../../ajoutRapide/ocr/image';
import { AnalyseAnnulee, etatRessourcesOcr, telechargerRessourcesOcr, type EtatRessources } from '../../ajoutRapide/ocr/moteur';
import { paddleDisponible, ReservePaddle, tailleTelechargement, telechargerPaddle, telephoneModeste } from '../../ajoutRapide/ocr/paddle';
import { usePersons } from '../../db/personStore';
import { cleAdresse } from '../../services/controle';
import { AppareilPhotoIcon, ImageIcon, PlusIcon, RotationIcon } from '../icons';
import { LIMITES_PAR_DEFAUT, limitesDesBoites, proposerPositions, type LimitesColonne, type PropositionPosition } from '../../plan/ocr';

interface Props {
  brouillon: Brouillon;
  actif: Emplacement;
  onAjouter: (noms: (DonneesNom & Emplacement & { position?: number | null })[]) => boolean;
  onSaisieManuelle: () => void;
}

/** Panneau entier (ou toutes les colonnes), une colonne précise, ou une partie. */
type Portee = 'tout' | 'colonne' | 'partie';

type Phase =
  | { kind: 'cible' }
  | { kind: 'chargement' }
  | { kind: 'preparation' }
  | { kind: 'analyse'; etat: EtatHybride | null }
  | { kind: 'verification'; duree: number; moteur: MoteurUtilise; avis: string[] }
  | { kind: 'erreur'; message: string };

const ECART_MIN = 0.03;

/** Reconnaissance avancée présente sur le téléphone, et taille réelle de son téléchargement. */
async function majAvancee(): Promise<{ disponible: boolean; taille: number | null }> {
  const modele = telephoneModeste() ? 'tiny' : 'small';
  const [disponible, taille] = await Promise.all([paddleDisponible(modele), tailleTelechargement(modele)]);
  return { disponible, taille };
}

const mo = (octets: number) => `${Math.round(octets / 1e6)} Mo`;

function bornes(n: number): number[] {
  return Array.from({ length: Math.max(0, n - 1) }, (_, i) => (i + 1) / n);
}

/**
 * RECONNAISSANCE PHOTOGRAPHIQUE. La photo et les extraits restent dans la
 * mémoire de cet écran uniquement : jamais enregistrés, jamais envoyés ;
 * libérés après validation, annulation ou fermeture. Aucun nom n'est ajouté
 * sans validation du facteur.
 */
export default function ScanPanneau({ brouillon: b, actif, onAjouter, onSaisieManuelle }: Props) {
  const modeColonne = b.mode === 'colonne';
  const [phase, setPhase] = useState<Phase>({ kind: 'cible' });
  const [panneauId, setPanneauId] = useState<string | null>(actif.panneauId);
  const [portee, setPortee] = useState<Portee>('tout');
  const [colonneUnique, setColonneUnique] = useState(actif.colonne);
  const [de, setDe] = useState(1);
  const [a, setA] = useState(2);
  const [inverse, setInverse] = useState(false);
  const [reglages, setReglages] = useState<Reglages>(REGLAGES_INITIAUX);
  const [separateurs, setSeparateurs] = useState<number[]>([]);
  const [zonesColonnes, setZonesColonnes] = useState<number[]>([]);
  const [candidats, setCandidats] = useState<Candidat[]>([]);
  const [ressources, setRessources] = useState<EtatRessources | null>(null);
  const [telechargement, setTelechargement] = useState<number | null>(null);
  const [alerte, setAlerte] = useState<string | null>(null);
  const [enLigne, setEnLigne] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine));
  const [mode, setMode] = useState<ModeAnalyse>('auto');
  /** Reconnaissance avancée : présente sur le téléphone ? Taille réelle du téléchargement. */
  const [avancee, setAvancee] = useState<{ disponible: boolean; taille: number | null } | null>(null);
  const [relecture, setRelecture] = useState<string | null>(null);
  const reserve = useRef<ReservePaddle | null>(null);
  const controle = useRef<Controle | null>(null);
  const persons = usePersons();
  const photo = useRef<HTMLCanvasElement | null>(null);
  // Copie affichable de la référence (jamais lue pendant le rendu via la ref).
  const [image, setImage] = useState<HTMLCanvasElement | null>(null);
  const inputPhoto = useRef<HTMLInputElement>(null);
  const inputImport = useRef<HTMLInputElement>(null);

  const pid = modeColonne ? null : panneauId;
  // PLAN DES BOÎTES (facultatif) : limites des boîtes de chaque colonne sur la
  // photo, et position retenue de chaque étiquette.
  const planOn = planActif(b);
  const [limitesPlan, setLimitesPlan] = useState<Record<number, LimitesColonne>>({});
  const [choixPositions, setChoixPositions] = useState<Record<string, number | null>>({});
  const hauteurPlan = (col: number) => hauteurColonne(b, pid, col);
  const propositions = useMemo(
    () =>
      planOn
        ? proposerPositions(
            candidats.filter((c) => !c.ecarte && !c.colonneIncertaine).map((c) => ({ id: c.id, colonne: c.colonne, yRelatif: c.yRelatif })),
            new Map(Array.from({ length: colonnesDe(b, pid) }, (_, i) => [i + 1, hauteurColonne(b, pid, i + 1)])),
            new Map(Object.entries(limitesPlan).map(([k, v]) => [Number(k), v])),
          )
        : new Map<string, PropositionPosition>(),
    [planOn, candidats, b, pid, limitesPlan],
  );
  const positionRetenue = (id: string): number | null => {
    if (id in choixPositions) return choixPositions[id];
    const p = propositions.get(id);
    return p && !p.incertaine ? p.position : null;
  };

  // Destinataires DÉJÀ ENREGISTRÉS à cette adresse, dans cette tournée : seule
  // source des suggestions de correction (jamais appliquées d'office).
  const adresseBrouillon = b.adresse?.adresse ?? '';
  const existants = useMemo<Existant[]>(() => {
    if (!adresseBrouillon) return [];
    const cle = cleAdresse(adresseBrouillon);
    return persons
      .filter((p) => (!p.tourneeId || p.tourneeId === b.tourneeId) && cleAdresse(p.adresse) === cle)
      .map((p) => ({ nom: p.nom, prenom: p.prenom ?? '' }));
  }, [persons, adresseBrouillon, b.tourneeId]);
  const nbColonnes = colonnesDe(b, pid);
  const panneau = b.panneaux.find((p) => p.id === pid);

  // Emplacement actif changé (et aucun scan en cours) : la cible le suit
  // (ajustement pendant le rendu, motif React).
  const cleActif = `${actif.panneauId ?? ''}|${actif.colonne}`;
  const [actifPrecedent, setActifPrecedent] = useState(cleActif);
  if (cleActif !== actifPrecedent) {
    setActifPrecedent(cleActif);
    if (phase.kind === 'cible') {
      setPanneauId(actif.panneauId);
      setColonneUnique(actif.colonne);
    }
  }

  const colonnesVisees = useMemo(() => {
    if (portee === 'colonne') return [Math.min(colonneUnique, nbColonnes)];
    const [d, f] = portee === 'tout' ? [1, nbColonnes] : [Math.min(de, a), Math.min(Math.max(de, a), nbColonnes)];
    const liste = Array.from({ length: f - d + 1 }, (_, i) => d + i);
    return inverse ? liste.reverse() : liste;
  }, [portee, colonneUnique, de, a, inverse, nbColonnes]);

  const libelleCible = useMemo(() => {
    const triees = [...colonnesVisees].sort((x, y) => x - y);
    const cols = triees.length === 1 ? `COLONNE ${triees[0]}` : `COLONNES ${triees[0]} À ${triees[triees.length - 1]}`;
    return modeColonne ? cols : `PANNEAU ${panneau?.nom.trim() || '?'} · ${cols}`;
  }, [colonnesVisees, modeColonne, panneau]);

  useEffect(() => {
    let actifEffet = true;
    void etatRessourcesOcr().then((e) => actifEffet && setRessources(e));
    void majAvancee().then((a) => actifEffet && setAvancee(a));
    const maj = () => setEnLigne(navigator.onLine);
    window.addEventListener('online', maj);
    window.addEventListener('offline', maj);
    return () => {
      actifEffet = false;
      window.removeEventListener('online', maj);
      window.removeEventListener('offline', maj);
    };
  }, []);

  // Fermeture de l'écran : analyse interrompue, moteurs arrêtés, mémoire rendue.
  useEffect(
    () => () => {
      arreterAnalyse();
      reserve.current?.fermer();
      liberer(photo.current);
      photo.current = null;
    },
    [],
  );

  function obtenirReserve(): ReservePaddle {
    reserve.current ??= new ReservePaddle();
    return reserve.current;
  }

  function arreterAnalyse() {
    const c = controle.current;
    if (!c) return;
    c.annulee = true;
    c.arreter?.();
    controle.current = null;
  }

  function nettoyer() {
    arreterAnalyse();
    reserve.current?.fermer();
    liberer(photo.current);
    photo.current = null;
    setImage(null);
    setCandidats([]);
    setChoixPositions({});
    setReglages(REGLAGES_INITIAUX);
    setPhase({ kind: 'cible' });
  }

  async function photoChoisie(fichier: File | undefined) {
    if (!fichier) return;
    setPhase({ kind: 'chargement' });
    try {
      liberer(photo.current);
      photo.current = await chargerPhoto(fichier);
      setImage(photo.current);
      setReglages(REGLAGES_INITIAUX);
      setSeparateurs(bornes(colonnesVisees.length));
      setZonesColonnes(colonnesVisees);
      setPhase({ kind: 'preparation' });
      // Moteur avancé ouvert et préchauffé pendant que le facteur ajuste la photo.
      void obtenirReserve().prechauffer(telephoneModeste() ? 'tiny' : 'small');
    } catch {
      setPhase({ kind: 'erreur', message: 'Cette image n’a pas pu être ouverte. Essayez une autre photo (JPEG, PNG ou HEIC selon le téléphone).' });
    }
  }

  async function analyser(r: Reglages = reglages) {
    if (!photo.current) return;
    if (ressources !== 'disponibles' && !avancee?.disponible && !navigator.onLine) {
      setPhase({ kind: 'erreur', message: 'La reconnaissance n’est pas encore disponible hors connexion sur ce téléphone : connectez-vous une première fois pour la télécharger, ou utilisez la saisie manuelle.' });
      return;
    }
    arreterAnalyse();
    const c: Controle = { annulee: false, arreter: null };
    controle.current = c;
    setPhase({ kind: 'analyse', etat: null });
    const debut = performance.now();
    try {
      const res = await analyserHybride({
        photo: photo.current,
        reglages: r,
        separateurs,
        colonnes: zonesColonnes,
        mode,
        existants,
        reserve: obtenirReserve(),
        controle: c,
        onEtat: (etat) => {
          if (!c.annulee) setPhase({ kind: 'analyse', etat });
        },
      });
      if (c.annulee) return;
      const deja = b.entrees
        .filter((e) => e.panneauId === pid)
        .map((e) => ({ nom: e.nom, prenom: e.prenom, colonne: e.colonne }));
      setCandidats(marquerDoublons(res.candidats, deja));
      setPhase({ kind: 'verification', duree: performance.now() - debut, moteur: res.moteur, avis: res.avis });
      // Ressources gardées sur le téléphone pour les prochaines analyses hors connexion.
      if (navigator.onLine) void telechargerRessourcesOcr().then(() => setRessources('disponibles')).catch(() => {});
    } catch (e) {
      if (e instanceof AnalyseAnnulee || c.annulee) {
        setPhase(photo.current ? { kind: 'preparation' } : { kind: 'cible' });
      } else {
        setPhase({
          kind: 'erreur',
          message: navigator.onLine
            ? 'La reconnaissance a échoué sur ce téléphone (mémoire ou navigateur). Essayez une photo d’une seule colonne, ou la saisie manuelle.'
            : 'La reconnaissance n’est pas disponible hors connexion sur ce téléphone pour le moment. Utilisez la saisie manuelle.',
        });
      }
    } finally {
      if (controle.current === c) controle.current = null;
    }
  }

  /** Relecture approfondie d'UNE étiquette, sans recommencer le panneau. */
  async function relire(id: string) {
    const cand = candidats.find((x) => x.id === id);
    if (!cand?.quad || !photo.current || relecture) return;
    arreterAnalyse();
    const c: Controle = { annulee: false, arreter: null };
    controle.current = c;
    setRelecture(id);
    try {
      const r = await relireEtiquette({ photo: photo.current, reglages, quad: cand.quad, reserve: obtenirReserve(), controle: c });
      if (c.annulee) return;
      setCandidats((cs) =>
        cs.map((x) => {
          if (x.id !== id) return x;
          const propositions = [...new Set([...(r.propositions ?? []), ...(x.propositions ?? [`${x.nom} ${x.prenom}`.trim()])])].filter(Boolean);
          return {
            ...x,
            propositions: propositions.length > 1 ? propositions : undefined,
            accord: propositions.length > 1 ? 'desaccord' : r.accord,
            raisons: [...x.raisons.filter((m) => !m.startsWith('Relu')), r.propositions.length ? `Relu en détail : ${r.propositions.length} lecture${r.propositions.length > 1 ? 's' : ''} distincte${r.propositions.length > 1 ? 's' : ''}` : 'Relu en détail : aucune lecture exploitable'],
          };
        }),
      );
    } catch {
      // Relecture interrompue ou impossible : le résultat initial reste affiché.
    } finally {
      if (controle.current === c) controle.current = null;
      setRelecture(null);
    }
  }

  async function telecharger() {
    setTelechargement(0);
    try {
      await telechargerRessourcesOcr((f) => setTelechargement(f * 0.1));
      setRessources(await etatRessourcesOcr());
      // Reconnaissance avancée (taille affichée au préalable).
      await telechargerPaddle(telephoneModeste() ? 'tiny' : 'small', (fait, total) => setTelechargement(0.1 + 0.9 * (total ? Math.min(1, fait / total) : 0)));
    } catch {
      setRessources(await etatRessourcesOcr());
    } finally {
      setAvancee(await majAvancee());
      setTelechargement(null);
    }
  }

  function valider() {
    const retenus = candidats.filter((c) => c.selectionne && !c.ecarte);
    for (const c of retenus) {
      if (c.colonneIncertaine) {
        setAlerte(`${c.nom || 'Étiquette'} : choisissez sa colonne (section « À placer »).`);
        return;
      }
      const e = erreurNom(c);
      if (e) {
        setAlerte(`Colonne ${c.colonne} — ${c.nom || '(nom vide)'} : ${e}`);
        return;
      }
    }
    // Ordre physique : colonne (ordre du panneau), puis ordre de lecture.
    const ordre = [...retenus].sort((x, y) => x.colonne - y.colonne);
    const ok = onAjouter(
      ordre.map((c) => ({ nom: c.nom, prenom: c.prenom, panneauId: pid, colonne: c.colonne, ...(planOn ? { position: positionRetenue(c.id) } : {}) })),
    );
    if (ok) nettoyer();
  }

  // ---------------------------------------------------------------------------

  if (phase.kind === 'cible' || phase.kind === 'chargement') {
    return (
      <div className="card ar-carte ar-scan">
        {!modeColonne && b.panneaux.length > 1 && (
          <label className="field">
            <span className="field-label">Panneau photographié</span>
            <select className="input" value={pid ?? ''} onChange={(e) => setPanneauId(e.target.value)}>
              {b.panneaux.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.nom.trim() || '?'} ({p.colonnes} colonnes)
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="ar-segment ar-segment-3" role="radiogroup" aria-label="Partie photographiée">
          {(
            [
              ['tout', modeColonne ? 'Toutes les colonnes' : 'Panneau entier'],
              ['colonne', 'Une colonne'],
              ['partie', modeColonne ? 'Plusieurs colonnes' : 'Une partie'],
            ] as const
          ).map(([v, l]) => (
            <button key={v} type="button" role="radio" aria-checked={portee === v} className={portee === v ? 'ar-actif' : ''} onClick={() => setPortee(v)}>
              {l}
            </button>
          ))}
        </div>
        {portee === 'colonne' && (
          <label className="field">
            <span className="field-label">Colonne photographiée</span>
            <select className="input" value={colonneUnique} onChange={(e) => setColonneUnique(Number(e.target.value))}>
              {Array.from({ length: nbColonnes }, (_, i) => (
                <option key={i} value={i + 1}>
                  Colonne {i + 1}
                </option>
              ))}
            </select>
          </label>
        )}
        {portee === 'partie' && (
          <div className="ar-deux-champs">
            <label className="field">
              <span className="field-label">De la colonne</span>
              <select className="input" value={de} onChange={(e) => setDe(Number(e.target.value))}>
                {Array.from({ length: nbColonnes }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              <span className="field-label">à la colonne</span>
              <select className="input" value={a} onChange={(e) => setA(Number(e.target.value))}>
                {Array.from({ length: nbColonnes }, (_, i) => (
                  <option key={i} value={i + 1}>
                    {i + 1}
                  </option>
                ))}
              </select>
            </label>
          </div>
        )}
        {portee !== 'colonne' && colonnesVisees.length > 1 && (
          <label className="checkbox-row checkbox-row-neutral">
            <input type="checkbox" checked={inverse} onChange={(e) => setInverse(e.target.checked)} />
            <span>Colonnes numérotées de droite à gauche</span>
          </label>
        )}

        <div className="ar-bandeau ar-bandeau-cible">{libelleCible}</div>
        <p className="ar-detail">Plusieurs photos successives d’un même panneau sont possibles : les noms déjà saisis sont signalés.</p>

        <div className="ar-actions-photo">
          <button type="button" className="btn btn-primary btn-lg" disabled={phase.kind === 'chargement'} onClick={() => inputPhoto.current?.click()}>
            <AppareilPhotoIcon size={20} /> PRENDRE UNE PHOTO
          </button>
          <button type="button" className="btn btn-secondary btn-lg" disabled={phase.kind === 'chargement'} onClick={() => inputImport.current?.click()}>
            <ImageIcon size={20} /> IMPORTER UNE PHOTO
          </button>
        </div>
        {phase.kind === 'chargement' && <p className="ar-detail" role="status">Ouverture de la photo…</p>}
        <input ref={inputPhoto} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { void photoChoisie(e.target.files?.[0]); e.target.value = ''; }} />
        <input ref={inputImport} type="file" accept="image/*" hidden onChange={(e) => { void photoChoisie(e.target.files?.[0]); e.target.value = ''; }} />

        <EtatHorsConnexion ressources={ressources} avancee={avancee} enLigne={enLigne} telechargement={telechargement} onTelecharger={() => void telecharger()} />
        <p className="ar-detail">Les photos restent sur ce téléphone : elles ne sont ni envoyées ni enregistrées.</p>
      </div>
    );
  }

  if (phase.kind === 'preparation' && image) {
    return (
      <Preparation
        photo={image}
        reglages={reglages}
        setReglages={setReglages}
        separateurs={separateurs}
        setSeparateurs={setSeparateurs}
        zonesColonnes={zonesColonnes}
        setZonesColonnes={setZonesColonnes}
        nbColonnes={nbColonnes}
        libelleCible={libelleCible}
        mode={mode}
        setMode={setMode}
        avancee={avancee?.disponible ?? false}
        onAnalyser={() => void analyser()}
        onAnnuler={nettoyer}
        plan={planOn ? { hauteur: hauteurPlan, limites: limitesPlan, setLimites: setLimitesPlan } : null}
      />
    );
  }

  if (phase.kind === 'analyse') {
    const e = phase.etat;
    const etapes: [EtatHybride['etape'][], string][] = [
      [['moteur'], 'Moteur'],
      [['lecture', 'standard'], 'Lecture'],
      [['complement'], 'Vérification'],
    ];
    const courante = etapes.findIndex(([ks]) => e && ks.includes(e.etape));
    const pct = e?.progres == null ? null : Math.round(e.progres * 100);
    return (
      <div className="card ar-carte ar-scan" aria-busy="true">
        <p className="ar-analyse-titre" role="status">
          Reconnaissance des noms en cours
        </p>
        <ol className="ar-etapes-analyse">
          {etapes.map(([, libelle], i) => (
            <li key={libelle} className={i < courante ? 'ar-fait' : i === courante ? 'ar-actif' : ''}>
              {libelle}
            </li>
          ))}
        </ol>
        <div
          className={`ar-barre${pct === null ? ' ar-barre-indeterminee' : ''}`}
          role="progressbar"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={pct ?? undefined}
          aria-valuetext={e?.detail}
        >
          <span style={{ width: `${pct === null ? 35 : Math.max(3, pct)}%` }} />
        </div>
        <p className="ar-detail">
          {e?.detail ?? 'Préparation…'}
          {pct !== null ? ` · ${pct} %` : ''}
        </p>
        <p className="ar-detail">{mode === 'approfondi' ? 'Analyse approfondie : plusieurs lectures de chaque étiquette.' : 'Les noms déjà saisis sont conservés.'}</p>
        <button
          type="button"
          className="btn btn-secondary btn-block"
          onClick={() => {
            arreterAnalyse();
            setPhase(photo.current ? { kind: 'preparation' } : { kind: 'cible' });
          }}
        >
          ANNULER
        </button>
      </div>
    );
  }

  if (phase.kind === 'erreur') {
    return (
      <div className="card ar-carte ar-scan">
        <p className="field-error" role="alert">
          {phase.message}
        </p>
        <div className="form-actions">
          <button type="button" className="btn btn-secondary" onClick={() => setPhase(image ? { kind: 'preparation' } : { kind: 'cible' })}>
            RÉESSAYER
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              nettoyer();
              onSaisieManuelle();
            }}
          >
            SAISIE MANUELLE
          </button>
        </div>
      </div>
    );
  }

  if (phase.kind !== 'verification') return null;

  return (
    <Verification
      brouillon={b}
      panneauId={pid}
      colonnesOrdre={[...zonesColonnes].sort((x, y) => x - y)}
      nbColonnes={nbColonnes}
      candidats={candidats}
      setCandidats={setCandidats}
      duree={phase.duree}
      moteur={phase.moteur}
      avis={phase.avis}
      relecture={relecture}
      onRelire={image ? (id) => void relire(id) : null}
      alerte={alerte}
      ameliore={reglages.ameliorer}
      positions={
        planOn
          ? {
              boites: hauteurPlan,
              proposition: (id) => propositions.get(id),
              retenue: positionRetenue,
              choisir: (id, p) => setChoixPositions((x) => ({ ...x, [id]: p })),
            }
          : null
      }
      onValider={() => {
        setAlerte(null);
        valider();
      }}
      onRelancer={() => {
        const r = { ...reglages, ameliorer: !reglages.ameliorer };
        setReglages(r);
        setCandidats([]);
        void analyser(r);
      }}
      onReprendre={() => {
        setCandidats([]);
        setPhase({ kind: 'preparation' });
      }}
      onAnnuler={nettoyer}
    />
  );
}

function EtatHorsConnexion({
  ressources,
  avancee,
  enLigne,
  telechargement,
  onTelecharger,
}: {
  ressources: EtatRessources | null;
  avancee: { disponible: boolean; taille: number | null } | null;
  enLigne: boolean;
  telechargement: number | null;
  onTelecharger: () => void;
}) {
  if (ressources === null || avancee === null) return null;
  if (ressources === 'cache-indisponible') {
    return <p className="ar-detail">Ce navigateur ne permet pas de garder la reconnaissance hors connexion : une connexion sera nécessaire.</p>;
  }
  if (ressources === 'disponibles' && avancee.disponible) {
    return <p className="ar-detail ar-ok">Reconnaissance avancée disponible hors connexion sur ce téléphone.</p>;
  }
  if (!enLigne) {
    return ressources === 'disponibles' ? (
      <p className="ar-detail">Lecture standard disponible hors connexion. La reconnaissance avancée se télécharge une seule fois, avec une connexion.</p>
    ) : (
      <p className="ar-avertissement" role="alert">
        La reconnaissance n’est pas encore disponible hors connexion sur ce téléphone. Connectez-vous une première fois pour la télécharger, ou utilisez la saisie manuelle.
      </p>
    );
  }
  const taille = avancee.taille ? mo(avancee.taille + (ressources === 'disponibles' ? 0 : 5e6)) : null;
  return (
    <div className="ar-telechargement">
      <p className="ar-detail">
        {ressources === 'disponibles' ? 'Lecture standard prête hors connexion. ' : ''}
        Reconnaissance avancée (plus précise sur les photos inclinées, sombres ou avec reflets) :{' '}
        {taille ? <strong>{taille} à télécharger une seule fois</strong> : 'à télécharger une seule fois'} depuis Tri Courrier, puis gardés sur ce
        téléphone. Wi-Fi conseillé.
      </p>
      <button type="button" className="btn btn-secondary btn-block" disabled={telechargement !== null} onClick={onTelecharger}>
        {telechargement === null ? 'TÉLÉCHARGER LA RECONNAISSANCE AVANCÉE' : `Téléchargement… ${Math.round(telechargement * 100)} %`}
      </button>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Préparation : orientation, recadrage, limites des colonnes, amélioration
// ---------------------------------------------------------------------------

type Poignee =
  | { type: 'coin'; coin: 'hg' | 'hd' | 'bg' | 'bd' }
  | { type: 'separateur'; index: number }
  | { type: 'plan'; colonne: number; bord: 'haut' | 'bas' };

/** Plan des boîtes : emplacements superposés sur la photo, limites ajustables. */
export interface PlanPhoto {
  hauteur: (colonne: number) => number;
  limites: Record<number, LimitesColonne>;
  setLimites: (f: (l: Record<number, LimitesColonne>) => Record<number, LimitesColonne>) => void;
}

/** Position d'une étiquette : choix du facteur, sinon proposition SÛRE uniquement. */
export interface PositionsPhoto {
  boites: (colonne: number) => number;
  proposition: (id: string) => PropositionPosition | undefined;
  retenue: (id: string) => number | null;
  choisir: (id: string, position: number | null) => void;
}

function Preparation({
  photo,
  reglages: r,
  setReglages,
  separateurs,
  setSeparateurs,
  zonesColonnes,
  setZonesColonnes,
  nbColonnes,
  libelleCible,
  mode,
  setMode,
  avancee,
  onAnalyser,
  onAnnuler,
  plan,
}: {
  plan: PlanPhoto | null;
  photo: HTMLCanvasElement;
  reglages: Reglages;
  setReglages: (f: (r: Reglages) => Reglages) => void;
  separateurs: number[];
  setSeparateurs: (f: (s: number[]) => number[]) => void;
  zonesColonnes: number[];
  setZonesColonnes: (z: number[]) => void;
  nbColonnes: number;
  libelleCible: string;
  mode: ModeAnalyse;
  setMode: (m: ModeAnalyse) => void;
  avancee: boolean;
  onAnalyser: () => void;
  onAnnuler: () => void;
}) {
  const affichage = useRef<HTMLCanvasElement>(null);
  const zone = useRef<HTMLDivElement>(null);
  const [poignee, setPoignee] = useState<Poignee | null>(null);

  // Aperçu réduit (orientation + amélioration), jamais la photo entière à l'écran.
  useEffect(() => {
    const echelle = Math.min(1, 1000 / Math.max(photo.width, photo.height));
    const apercu = orienter(photo, r.quarts, r.inclinaison, echelle);
    if (r.ameliorer) ameliorer(apercu, r);
    const c = affichage.current;
    if (c) {
      c.width = apercu.width;
      c.height = apercu.height;
      c.getContext('2d')?.drawImage(apercu, 0, 0);
    }
    liberer(apercu);
  }, [photo, r]);

  const rc = r.recadrage;
  const setRecadrage = (n: Recadrage) => setReglages((x) => ({ ...x, recadrage: n }));

  function deplacer(e: React.PointerEvent) {
    if (!poignee || !zone.current) return;
    const box = zone.current.getBoundingClientRect();
    const fx = Math.min(1, Math.max(0, (e.clientX - box.left) / box.width));
    const fy = Math.min(1, Math.max(0, (e.clientY - box.top) / box.height));
    if (poignee.type === 'coin') {
      let { x, y, l, h } = rc;
      const droite = x + l;
      const bas = y + h;
      if (poignee.coin.includes('g')) x = Math.min(fx, droite - 0.08);
      if (poignee.coin.includes('d')) l = Math.max(0.08, fx - x);
      else l = droite - x;
      if (poignee.coin.includes('h')) y = Math.min(fy, bas - 0.08);
      if (poignee.coin.includes('b')) h = Math.max(0.08, fy - y);
      else h = bas - y;
      setRecadrage({ x, y, l, h });
    } else if (poignee.type === 'plan') {
      if (!plan) return;
      const rel = Math.min(1, Math.max(0, (fy - rc.y) / rc.h));
      const { colonne, bord } = poignee;
      plan.setLimites((l) => {
        const v = l[colonne] ?? LIMITES_PAR_DEFAUT;
        const n = bord === 'haut' ? { ...v, haut: Math.min(rel, v.bas - 0.05) } : { ...v, bas: Math.max(rel, v.haut + 0.05) };
        return { ...l, [colonne]: n };
      });
    } else {
      const i = poignee.index;
      setSeparateurs((s) => {
        const rel = (fx - rc.x) / rc.l;
        const min = (s[i - 1] ?? 0) + ECART_MIN;
        const max = (s[i + 1] ?? 1) - ECART_MIN;
        const n = [...s];
        n[i] = Math.min(max, Math.max(min, rel));
        return n;
      });
    }
  }

  function saisir(p: Poignee) {
    return (e: React.PointerEvent) => {
      e.preventDefault();
      (e.target as Element).setPointerCapture?.(e.pointerId);
      setPoignee(p);
    };
  }

  const tourner = (sens: 1 | -1) =>
    setReglages((x) => ({ ...x, quarts: (((x.quarts + sens) % 4) + 4) % 4 as Reglages['quarts'], recadrage: REGLAGES_INITIAUX.recadrage }));

  const limites = [0, ...separateurs, 1];

  return (
    <div className="card ar-carte ar-scan">
      <div className="ar-bandeau ar-bandeau-cible">{libelleCible}</div>
      <p className="ar-detail">
        Recadrez avec les coins, puis placez les limites des colonnes (traits jaunes). Les colonnes peuvent avoir des largeurs différentes.
      </p>
      {plan && (
        <p className="ar-detail">
          Plan des boîtes : ajustez dans chaque colonne le haut de la première boîte et le bas de la dernière (traits bleus). Les positions proposées en découlent et restent à vérifier.
        </p>
      )}
      <div className="ar-photo" ref={zone} onPointerMove={deplacer} onPointerUp={() => setPoignee(null)} onPointerCancel={() => setPoignee(null)}>
        <canvas ref={affichage} className="ar-photo-image" aria-label="Aperçu de la photo" />
        <div className="ar-masque" style={{ left: 0, top: 0, right: 0, height: `${rc.y * 100}%` }} />
        <div className="ar-masque" style={{ left: 0, bottom: 0, right: 0, height: `${(1 - rc.y - rc.h) * 100}%` }} />
        <div className="ar-masque" style={{ left: 0, top: `${rc.y * 100}%`, width: `${rc.x * 100}%`, height: `${rc.h * 100}%` }} />
        <div className="ar-masque" style={{ right: 0, top: `${rc.y * 100}%`, width: `${(1 - rc.x - rc.l) * 100}%`, height: `${rc.h * 100}%` }} />
        <div className="ar-cadre" style={{ left: `${rc.x * 100}%`, top: `${rc.y * 100}%`, width: `${rc.l * 100}%`, height: `${rc.h * 100}%` }}>
          {limites.slice(0, -1).map((g, i) => (
            <span key={`z${i}`} className="ar-zone-numero" style={{ left: `${((g + limites[i + 1]) / 2) * 100}%` }}>
              {zonesColonnes[i]}
            </span>
          ))}
          {separateurs.map((s, i) => (
            <div
              key={`s${i}`}
              className="ar-separateur"
              style={{ left: `${s * 100}%` }}
              onPointerDown={saisir({ type: 'separateur', index: i })}
              role="slider"
              aria-label={`Limite entre les colonnes ${zonesColonnes[i]} et ${zonesColonnes[i + 1]}`}
              aria-valuenow={Math.round(s * 100)}
              aria-valuemin={0}
              aria-valuemax={100}
              tabIndex={0}
              onKeyDown={(e) => {
                const d = e.key === 'ArrowLeft' ? -0.01 : e.key === 'ArrowRight' ? 0.01 : 0;
                if (d) setSeparateurs((x) => x.map((v, j) => (j === i ? Math.min((x[i + 1] ?? 1) - ECART_MIN, Math.max((x[i - 1] ?? 0) + ECART_MIN, v + d)) : v)));
              }}
            >
              <span className="ar-separateur-poignee" />
            </div>
          ))}
          {plan &&
            limites.slice(0, -1).map((g, i) => {
              const col = zonesColonnes[i];
              const n = plan.hauteur(col);
              const lim = plan.limites[col] ?? LIMITES_PAR_DEFAUT;
              const traits = limitesDesBoites(lim, n);
              return (
                <div key={`p${i}`} className="ar-plan-zone" style={{ left: `${g * 100}%`, width: `${(limites[i + 1] - g) * 100}%` }}>
                  {traits.map((t, k) =>
                    k === 0 || k === traits.length - 1 ? null : <span key={k} className="ar-plan-trait" style={{ top: `${t * 100}%` }} />,
                  )}
                  {Array.from({ length: n }, (_, k) => (
                    <span key={`b${k}`} className="ar-plan-num" style={{ top: `${((traits[k] + traits[k + 1]) / 2) * 100}%` }}>
                      {k + 1}
                    </span>
                  ))}
                  {(['haut', 'bas'] as const).map((bord) => (
                    <div
                      key={bord}
                      className={`ar-plan-limite is-${bord}`}
                      style={{ top: `${lim[bord] * 100}%` }}
                      role="slider"
                      tabIndex={0}
                      aria-label={`Colonne ${col} : ${bord === 'haut' ? 'haut de la première boîte' : 'bas de la dernière boîte'}`}
                      aria-valuenow={Math.round(lim[bord] * 100)}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      onPointerDown={saisir({ type: 'plan', colonne: col, bord })}
                      onKeyDown={(e) => {
                        const d = e.key === 'ArrowUp' ? -0.01 : e.key === 'ArrowDown' ? 0.01 : 0;
                        if (!d) return;
                        plan.setLimites((l) => {
                          const v = l[col] ?? LIMITES_PAR_DEFAUT;
                          return { ...l, [col]: bord === 'haut' ? { ...v, haut: Math.max(0, Math.min(v.bas - 0.05, v.haut + d)) } : { ...v, bas: Math.min(1, Math.max(v.haut + 0.05, v.bas + d)) } };
                        });
                      }}
                    />
                  ))}
                </div>
              );
            })}
          {(['hg', 'hd', 'bg', 'bd'] as const).map((coin) => (
            <span key={coin} className={`ar-coin ar-coin-${coin}`} onPointerDown={saisir({ type: 'coin', coin })} aria-hidden="true" />
          ))}
        </div>
      </div>

      <div className="ar-outils">
        <button type="button" className="btn btn-secondary" aria-label="Pivoter à gauche" onClick={() => tourner(-1)}>
          <RotationIcon size={18} sens={-1} />
        </button>
        <button type="button" className="btn btn-secondary" aria-label="Pivoter à droite" onClick={() => tourner(1)}>
          <RotationIcon size={18} />
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => setRecadrage(REGLAGES_INITIAUX.recadrage)}>
          Photo entière
        </button>
      </div>
      <label className="field">
        <span className="field-label">Redresser l’inclinaison : {r.inclinaison > 0 ? '+' : ''}{r.inclinaison}°</span>
        <input type="range" min={-15} max={15} step={0.5} value={r.inclinaison} onChange={(e) => setReglages((x) => ({ ...x, inclinaison: Number(e.target.value) }))} />
      </label>

      {zonesColonnes.length > 1 && (
        <details className="ar-options">
          <summary>Numéros des colonnes</summary>
          <div className="ar-zones">
            {zonesColonnes.map((c, i) => (
              <label key={i} className="field">
                <span className="field-label">Zone {i + 1} (gauche → droite)</span>
                <select
                  className="input"
                  value={c}
                  onChange={(e) => setZonesColonnes(zonesColonnes.map((x, j) => (j === i ? Number(e.target.value) : x)))}
                >
                  {Array.from({ length: nbColonnes }, (_, k) => (
                    <option key={k} value={k + 1}>
                      Colonne {k + 1}
                    </option>
                  ))}
                </select>
              </label>
            ))}
            <button type="button" className="btn btn-secondary" onClick={() => setZonesColonnes([...zonesColonnes].reverse())}>
              Inverser l’ordre
            </button>
            <button type="button" className="btn btn-secondary" onClick={() => setSeparateurs(() => bornes(zonesColonnes.length))}>
              Limites à intervalles égaux
            </button>
          </div>
        </details>
      )}

      <details className="ar-options">
        <summary>Amélioration de l’image</summary>
        <label className="checkbox-row checkbox-row-neutral">
          <input type="checkbox" checked={r.ameliorer} onChange={(e) => setReglages((x) => ({ ...x, ameliorer: e.target.checked }))} />
          <span>Améliorer (niveaux de gris, contraste, netteté)</span>
        </label>
        {r.ameliorer && (
          <>
            <label className="field">
              <span className="field-label">Contraste : {r.contraste}</span>
              <input type="range" min={-50} max={50} value={r.contraste} onChange={(e) => setReglages((x) => ({ ...x, contraste: Number(e.target.value) }))} />
            </label>
            <label className="field">
              <span className="field-label">Luminosité : {r.luminosite}</span>
              <input type="range" min={-50} max={50} value={r.luminosite} onChange={(e) => setReglages((x) => ({ ...x, luminosite: Number(e.target.value) }))} />
            </label>
            <label className="checkbox-row checkbox-row-neutral">
              <input type="checkbox" checked={r.nettete} onChange={(e) => setReglages((x) => ({ ...x, nettete: e.target.checked }))} />
              <span>Netteté</span>
            </label>
          </>
        )}
        {!r.ameliorer && <p className="ar-detail">L’image originale sera analysée telle quelle.</p>}
      </details>

      <div className="ar-segment ar-segment-2 ar-mode-analyse" role="radiogroup" aria-label="Type d’analyse">
        {(
          [
            ['auto', 'RECONNAISSANCE AUTOMATIQUE', 'Rapide, relit seulement les étiquettes douteuses'],
            ['approfondi', 'ANALYSE APPROFONDIE', 'Plus lente, plusieurs lectures de chaque étiquette'],
          ] as const
        ).map(([v, l, d]) => (
          <button key={v} type="button" role="radio" aria-checked={mode === v} className={mode === v ? 'ar-actif' : ''} onClick={() => setMode(v)}>
            <span>{l}</span>
            <small>{d}</small>
          </button>
        ))}
      </div>
      {!avancee && <p className="ar-detail">Reconnaissance avancée non téléchargée : la lecture standard sera utilisée.</p>}

      <div className="form-actions">
        <button type="button" className="btn btn-secondary" onClick={onAnnuler}>
          ANNULER
        </button>
        <button type="button" className="btn btn-primary" onClick={onAnalyser}>
          ANALYSER
        </button>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Vérification des résultats
// ---------------------------------------------------------------------------

let numeroManuel = 0;

function Verification({
  brouillon: b,
  panneauId,
  colonnesOrdre,
  nbColonnes,
  candidats,
  setCandidats,
  duree,
  moteur,
  avis,
  relecture,
  onRelire,
  alerte,
  ameliore,
  onValider,
  onRelancer,
  onReprendre,
  onAnnuler,
  positions,
}: {
  positions: PositionsPhoto | null;
  brouillon: Brouillon;
  panneauId: string | null;
  colonnesOrdre: number[];
  nbColonnes: number;
  candidats: Candidat[];
  setCandidats: (f: (c: Candidat[]) => Candidat[]) => void;
  duree: number;
  moteur: MoteurUtilise;
  avis: string[];
  relecture: string | null;
  onRelire: ((id: string) => void) | null;
  alerte: string | null;
  ameliore: boolean;
  onValider: () => void;
  onRelancer: () => void;
  onReprendre: () => void;
  onAnnuler: () => void;
}) {
  const changer = (id: string, p: Partial<Candidat>) => setCandidats((cs) => cs.map((c) => (c.id === id ? { ...c, ...p } : c)));
  const utiles = candidats.filter((c) => !c.ecarte);
  const ecartes = candidats.filter((c) => c.ecarte);
  const aPlacer = utiles.filter((c) => c.colonneIncertaine);
  const places = utiles.filter((c) => !c.colonneIncertaine);
  const aVerifier = utiles.filter((c) => c.incertain || c.doublon).length;
  const retenus = utiles.filter((c) => c.selectionne).length;
  const colonnes = [...new Set([...colonnesOrdre, ...places.map((c) => c.colonne)])].sort((x, y) => x - y);
  /** Lecture choisie par le facteur (proposition d'un moteur ou suggestion) : nom et prénom redécoupés, rien d'autre. */
  const choisirTexte = (c: Candidat, texte: string) => {
    const i = interpreterLigne(texte);
    changer(c.id, { nom: i.nom, prenom: i.prenom });
  };
  const fiche = (c: Candidat, aPlacerIci: boolean) => (
    <li key={c.id} className={`ar-candidat${c.incertain || c.doublon || c.illisible ? ' ar-incertain' : ''}${c.selectionne ? '' : ' ar-desactive'}`}>
      <div className="ar-candidat-tete">
        <label className="ar-candidat-choix">
          <input type="checkbox" checked={c.selectionne} onChange={(e) => changer(c.id, { selectionne: e.target.checked })} />
          <span className="sr-only">Retenir {c.nom || 'ce nom'}</span>
        </label>
        {c.extrait ? <img className="ar-extrait" src={c.extrait} alt={`Étiquette lue : ${c.texteBrut}`} /> : <span className="ar-detail">Ajouté à la main</span>}
        <button type="button" className="ar-mini ar-mini-danger" aria-label={`Supprimer ${c.nom || 'ce nom'}`} onClick={() => setCandidats((cs) => cs.filter((x) => x.id !== c.id))}>
          ✕
        </button>
      </div>
      {c.accord === 'concordant' && <p className="ar-indice ar-indice-accord">Deux lectures identiques (à vérifier tout de même)</p>}
      {c.illisible && <p className="ar-indice">Zone détectée mais illisible : saisissez le nom si c’est une étiquette.</p>}
      <div className="ar-candidat-champs">
        <label className="field">
          <span className="field-label">NOM</span>
          <input className="input" autoCapitalize="characters" autoComplete="off" value={c.nom} onChange={(e) => changer(c.id, { nom: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">Prénom</span>
          <input className="input" autoComplete="off" value={c.prenom} onChange={(e) => changer(c.id, { prenom: e.target.value })} />
        </label>
        <label className="field">
          <span className="field-label">{aPlacerIci ? 'Colonne à confirmer' : 'Colonne'}</span>
          <select
            className="input"
            value={aPlacerIci ? '' : c.colonne}
            onChange={(e) =>
              changer(c.id, {
                colonne: Number(e.target.value),
                colonneIncertaine: false,
                selectionne: aPlacerIci ? true : c.selectionne,
                raisons: c.raisons.filter((r) => r !== 'Colonne à confirmer'),
              })
            }
          >
            {aPlacerIci && (
              <option value="" disabled>
                Choisir… (proche de la {c.colonne})
              </option>
            )}
            {Array.from({ length: nbColonnes }, (_, k) => (
              <option key={k} value={k + 1}>
                {k + 1}
              </option>
            ))}
          </select>
        </label>
      </div>
      {positions && !aPlacerIci && <PositionCandidat c={c} positions={positions} />}
      {c.propositions && c.propositions.length > 1 && (
        <div className="ar-propositions" role="group" aria-label="Lectures proposées">
          <span className="ar-detail">Lectures possibles :</span>
          {c.propositions.map((p) => {
            const lu = interpreterLigne(p);
            const actif = c.nom === lu.nom && c.prenom === lu.prenom;
            return (
              <button key={p} type="button" className={`ar-proposition${actif ? ' ar-actif' : ''}`} aria-pressed={actif} onClick={() => choisirTexte(c, p)}>
                {p}
              </button>
            );
          })}
        </div>
      )}
      {c.suggestion && (
        <div className="ar-suggestion">
          <span>
            Lu : « {c.texteBrut} ». Ressemble à <strong>{`${c.suggestion.nom} ${c.suggestion.prenom}`.trim()}</strong>, déjà enregistré à cette adresse.
          </span>
          <button type="button" className="btn btn-secondary" onClick={() => changer(c.id, { nom: c.suggestion!.nom, prenom: c.suggestion!.prenom, suggestion: null })}>
            Utiliser
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => changer(c.id, { suggestion: null })}>
            Garder la lecture
          </button>
        </div>
      )}
      {c.connu && !c.suggestion && <p className="ar-indice">Déjà enregistré à cette adresse : il sera complété, jamais dupliqué.</p>}
      {(c.raisons.length > 0 || c.doublon || c.confiance < SEUIL_CONFIANCE) && (
        <p className="ar-raisons">{[...c.raisons.filter((r) => r !== 'Colonne à confirmer' || !aPlacerIci), ...(c.doublon ? [c.doublon] : [])].join(' · ')}</p>
      )}
      {c.quad && onRelire && (
        <button type="button" className="btn btn-ghost ar-relire" disabled={relecture !== null} onClick={() => onRelire(c.id)}>
          {relecture === c.id ? 'Relecture de l’étiquette…' : 'Relire cette étiquette en détail'}
        </button>
      )}
    </li>
  );
  const titre = libelleEmplacement(b, { panneauId, colonne: 1 }).replace(/ · COLONNE 1$|^COLONNE 1$/, '');

  return (
    <div className="ar-verification">
      <div className="card ar-carte">
        <span className="form-card-title">{titre || 'Résultats'}</span>
        <p className="ar-resume">
          {utiles.length} nom{utiles.length > 1 ? 's' : ''} reconnu{utiles.length > 1 ? 's' : ''} · {aVerifier} à vérifier · {retenus} sélectionné{retenus > 1 ? 's' : ''}
        </p>
        <p className="ar-detail">
          {moteur === 'tesseract' ? 'Lecture standard' : 'Reconnaissance avancée'} en {(duree / 1000).toFixed(1)} s. Les indices de lecture, même concordants, ne garantissent pas l’exactitude : vérifiez chaque nom avant l’ajout. Les résultats en orange sont à vérifier en priorité.
        </p>
        {avis.map((a) => (
          <p key={a} className="ar-avertissement">
            {a}
          </p>
        ))}
      </div>

      {aPlacer.length > 0 && (
        <section className="card ar-carte" aria-label="Étiquettes à placer">
          <span className="form-card-title">À placer — {aPlacer.length} étiquette{aPlacer.length > 1 ? 's' : ''}</span>
          <p className="ar-detail">Ces étiquettes chevauchent une limite de colonne : choisissez leur colonne (rien n’est attribué au hasard).</p>
          <ul className="ar-candidats">{aPlacer.map((c) => fiche(c, true))}</ul>
        </section>
      )}

      {colonnes.map((col) => {
        const liste = places.filter((c) => c.colonne === col);
        return (
          <section key={col} className="card ar-carte" aria-label={`Colonne ${col}`}>
            <span className="form-card-title">
              Colonne {col} — {liste.length} nom{liste.length > 1 ? 's' : ''}
            </span>
            {liste.length === 0 && <p className="ar-detail">Aucun nom reconnu dans cette colonne.</p>}
            <ul className="ar-candidats">{liste.map((c) => fiche(c, false))}</ul>
            <button
              type="button"
              className="btn btn-secondary btn-block"
              onClick={() =>
                setCandidats((cs) => [
                  ...cs,
                  {
                    id: `manuel-${++numeroManuel}`,
                    texteBrut: '',
                    nom: '',
                    prenom: '',
                    incertain: false,
                    raisons: [],
                    ecarte: false,
                    motifEcart: null,
                    colonne: col,
                    confiance: 100,
                    selectionne: true,
                    extrait: null,
                    doublon: null,
                  },
                ])
              }
            >
              <PlusIcon size={16} /> Ajouter un nom manquant
            </button>
          </section>
        );
      })}

      {ecartes.length > 0 && (
        <details className="card ar-carte ar-options">
          <summary>Textes écartés ({ecartes.length})</summary>
          <p className="ar-detail">Textes qui ne semblent pas être des noms. Récupérez-les si besoin.</p>
          <ul className="ar-candidats">
            {ecartes.map((c) => (
              <li key={c.id} className="ar-ecarte">
                {c.extrait && <img className="ar-extrait" src={c.extrait} alt={`Texte lu : ${c.texteBrut}`} />}
                <span className="ar-ecarte-texte">
                  « {c.texteBrut || '—'} » <span className="ar-detail">{c.motifEcart}</span>
                </span>
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => changer(c.id, { ecarte: false, selectionne: true, incertain: true, nom: nettoyerTexte(c.texteBrut), prenom: '', raisons: ['Texte récupéré : à vérifier'] })}
                >
                  Récupérer
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}

      {alerte && <p className="field-error" role="alert">{alerte}</p>}
      <button type="button" className="btn btn-primary btn-lg btn-block" disabled={retenus === 0} onClick={onValider}>
        AJOUTER LES NOMS DÉTECTÉS ({retenus})
      </button>
      <div className="ar-navigation">
        <button type="button" className="btn btn-secondary" onClick={onReprendre}>
          Ajuster la photo
        </button>
        <button type="button" className="btn btn-secondary" onClick={onRelancer}>
          {ameliore ? 'Analyser l’original' : 'Analyser l’image améliorée'}
        </button>
        <button type="button" className="btn btn-ghost ar-nav-large" onClick={onAnnuler}>
          Annuler ce scan
        </button>
      </div>
    </div>
  );
}

/** Boîte d'une étiquette (plan) : jamais retenue sans certitude ou confirmation. */
function PositionCandidat({ c, positions }: { c: Candidat; positions: PositionsPhoto }) {
  const n = positions.boites(c.colonne);
  const prop = positions.proposition(c.id);
  const retenue = positions.retenue(c.id);
  return (
    <div className="ar-position">
      <label className="field ar-position-champ">
        <span className="field-label">Boîte (de haut en bas)</span>
        <select className="input" value={retenue ?? ''} onChange={(e) => positions.choisir(c.id, e.target.value === '' ? null : Number(e.target.value))}>
          <option value="">À positionner plus tard</option>
          {Array.from({ length: n }, (_, k) => (
            <option key={k} value={k + 1}>
              Boîte {k + 1}
            </option>
          ))}
        </select>
      </label>
      {retenue === null && prop?.position && (
        <button type="button" className="btn btn-secondary" onClick={() => positions.choisir(c.id, prop.position)}>
          Boîte {prop.position} ? Confirmer
        </button>
      )}
      {retenue !== null && prop?.partagee && retenue === prop.position && <p className="ar-indice">Même boîte qu’une autre étiquette : boîte à plusieurs noms.</p>}
    </div>
  );
}
