import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as PE } from 'react';
import type { Person } from '../types/person';
import { isReexpeditionActive } from '../utils/reexpedition';
import { useToday } from '../utils/useToday';
import type { ColonneVue, EmplacementVue, PanneauVue, PlanVue } from './modele';

/**
 * Plan graphique d'un panneau de boîtes aux lettres.
 *
 * Lecture : défilement horizontal et vertical natif, repères de colonnes et
 * de positions toujours visibles (collants), zoom (boutons, pincement), vue
 * d'ensemble, plein écran, centrage automatique sur la boîte recherchée.
 *
 * Édition : APPUI LONG (450 ms) sur une boîte = déplacement VERTICAL
 * uniquement, dans sa colonne d'origine. Le mouvement horizontal du doigt est
 * ignoré par construction (seul l'axe Y est lu) : aucune boîte ne peut
 * changer de colonne, de panneau ou d'adresse. Un glissement avant la fin de
 * l'appui long est un défilement : il n'arme jamais de déplacement.
 */

export const DELAI_APPUI_LONG = 450;
const SEUIL_DEFILEMENT = 10;
const LARGEUR = 128;
const HAUTEUR = 46;
const ECART = 6;
const ZOOMS = [0.5, 0.65, 0.8, 1, 1.2, 1.45];
const ZOOM_MIN = 0.3;
const ZOOM_MAX = 1.6;

export interface SelectionPlan {
  panneau: PanneauVue;
  colonne: ColonneVue;
  emplacement: EmplacementVue;
}

interface Props {
  plan: PlanVue;
  /** Clé de la boîte à surligner (résultat de recherche). */
  cible?: string | null;
  edition?: boolean;
  /** Hauteur réduite (sous un résultat de recherche). */
  compact?: boolean;
  panneauInitial?: string;
  onToucher?: (s: SelectionPlan) => void;
  /** Déplacement vertical demandé (positions à partir de 0). */
  onDeplacer?: (colonne: ColonneVue, de: number, vers: number) => void;
}

interface Glisse {
  col: number;
  de: number;
  vers: number;
  dy: number;
}

const nomCourt = (p: Person) => (p.prenom ? `${p.nom} ${p.prenom.charAt(0)}.` : p.nom);

export default function PlanBoites({ plan, cible = null, edition = false, compact = false, panneauInitial, onToucher, onDeplacer }: Props) {
  const today = useToday();
  const [cleChoisie, setCleChoisie] = useState<string | null>(panneauInitial ?? null);
  const panneau = plan.panneaux.find((p) => p.cle === cleChoisie) ?? plan.panneaux[0];
  const [zoom, setZoom] = useState(1);
  const [pleinEcran, setPleinEcran] = useState(false);
  const [glisse, setGlisse] = useState<Glisse | null>(null);
  const zone = useRef<HTMLDivElement>(null);
  const ancre = useRef<{ x: number; y: number; z: number } | null>(null);
  const zoomRef = useRef(zoom);
  useLayoutEffect(() => {
    zoomRef.current = zoom;
  }, [zoom]);
  const glisseRef = useRef<Glisse | null>(null);
  const dernierY = useRef(0);

  // La boîte recherchée choisit son panneau (nouvelle recherche : nouveau choix).
  const [initialPrecedent, setInitialPrecedent] = useState(panneauInitial);
  if (initialPrecedent !== panneauInitial) {
    setInitialPrecedent(panneauInitial);
    if (panneauInitial) setCleChoisie(panneauInitial);
  }

  const L = LARGEUR * zoom;
  const H = HAUTEUR * zoom;
  const pas = H + ECART;
  const colonnes = panneau?.colonnes ?? [];
  const lignes = Math.max(0, ...colonnes.map((c) => c.emplacements.length));
  const apercu = zoom < 0.5;

  // ---- Zoom : le point visé (centre, ou milieu des doigts) reste en place ----
  const zoomer = useCallback(
    (z: number, x?: number, y?: number) => {
      const el = zone.current;
      const nz = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, z));
      if (el) ancre.current = { x: x ?? el.clientWidth / 2, y: y ?? el.clientHeight / 2, z: zoom };
      setZoom(nz);
    },
    [zoom],
  );
  useLayoutEffect(() => {
    const el = zone.current;
    const a = ancre.current;
    if (!el || !a) return;
    ancre.current = null;
    const r = zoom / a.z;
    el.scrollLeft = (el.scrollLeft + a.x) * r - a.x;
    el.scrollTop = (el.scrollTop + a.y) * r - a.y;
  }, [zoom]);

  function vueEnsemble() {
    const el = zone.current;
    if (!el) return;
    if (apercu) return zoomer(1);
    const n = Math.max(1, colonnes.length);
    const fit = (el.clientWidth - 34) / (n * LARGEUR + (n - 1) * ECART);
    setZoom(Math.min(1, Math.max(ZOOM_MIN, fit)));
  }

  // ---- Centrage automatique sur la boîte recherchée ----
  useLayoutEffect(() => {
    const el = zone.current;
    if (!el || !cible) return;
    const c = el.querySelector<HTMLElement>(`[data-cle="${CSS.escape(cible)}"]`);
    if (!c) return;
    const re = el.getBoundingClientRect();
    const rc = c.getBoundingClientRect();
    el.scrollLeft += rc.left - re.left - (re.width - rc.width) / 2;
    el.scrollTop += rc.top - re.top - (re.height - rc.height) / 2;
  }, [cible, panneau?.cle, pleinEcran]);

  // ---- Pincement (deux doigts) ; le zoom de page de Safari est bloqué ici ----
  useEffect(() => {
    const el = zone.current;
    if (!el) return;
    let depart: { d: number; z: number } | null = null;
    const dist = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
    const debut = (e: TouchEvent) => {
      if (e.touches.length === 2) depart = { d: dist(e.touches), z: zoomRef.current };
    };
    const mouvement = (e: TouchEvent) => {
      if (glisseRef.current) {
        // Déplacement armé : le doigt ne fait plus défiler.
        e.preventDefault();
        return;
      }
      if (e.touches.length !== 2 || !depart) return;
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left;
      const my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      const z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, (depart.z * dist(e.touches)) / depart.d));
      ancre.current = { x: mx, y: my, z: zoomRef.current };
      setZoom(z);
    };
    const fin = (e: TouchEvent) => {
      if (e.touches.length < 2) depart = null;
    };
    const geste = (e: Event) => e.preventDefault();
    el.addEventListener('touchstart', debut, { passive: true });
    el.addEventListener('touchmove', mouvement, { passive: false });
    el.addEventListener('touchend', fin);
    el.addEventListener('gesturestart', geste);
    return () => {
      el.removeEventListener('touchstart', debut);
      el.removeEventListener('touchmove', mouvement);
      el.removeEventListener('touchend', fin);
      el.removeEventListener('gesturestart', geste);
    };
  }, []);

  // ---- Plein écran : défilement de la page bloqué ----
  useEffect(() => {
    if (!pleinEcran) return;
    const avant = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const echap = (e: KeyboardEvent) => e.key === 'Escape' && setPleinEcran(false);
    window.addEventListener('keydown', echap);
    return () => {
      document.body.style.overflow = avant;
      window.removeEventListener('keydown', echap);
    };
  }, [pleinEcran]);

  // ---- Appui long et déplacement vertical ----
  const appui = useRef<{
    id: number;
    x: number;
    y: number;
    col: number;
    ligne: number;
    el: HTMLElement;
    minuteur: number;
    actif: boolean;
    scroll0: number;
  } | null>(null);
  const ignorerClic = useRef(false);
  const defil = useRef<number | null>(null);

  const majGlisse = (g: Glisse | null) => {
    glisseRef.current = g;
    setGlisse(g);
  };

  function annulerAppui() {
    const a = appui.current;
    if (a) window.clearTimeout(a.minuteur);
    appui.current = null;
    if (defil.current !== null) cancelAnimationFrame(defil.current);
    defil.current = null;
    if (glisseRef.current) majGlisse(null);
  }

  useEffect(() => () => annulerAppui(), []);

  function calculer(clientY: number) {
    const a = appui.current;
    const el = zone.current;
    if (!a || !el) return;
    const n = colonnes[a.col]?.emplacements.length ?? 0;
    // Axe vertical SEUL : la position horizontale du doigt n'est jamais lue.
    const brut = clientY - a.y + (el.scrollTop - a.scroll0);
    const dy = Math.max(-a.ligne * pas, Math.min((n - 1 - a.ligne) * pas, brut));
    const vers = Math.max(0, Math.min(n - 1, a.ligne + Math.round(dy / pas)));
    if (glisseRef.current && vers !== glisseRef.current.vers) navigator.vibrate?.(8);
    majGlisse({ col: a.col, de: a.ligne, vers, dy });
  }

  function pointeurBas(e: PE<HTMLElement>, col: number, ligne: number) {
    if (!edition || !onDeplacer || e.button !== 0 || !e.isPrimary) return;
    annulerAppui();
    const el = e.currentTarget;
    const id = e.pointerId;
    const x = e.clientX;
    const y = e.clientY;
    dernierY.current = y;
    appui.current = {
      id,
      x,
      y,
      col,
      ligne,
      el,
      actif: false,
      scroll0: zone.current?.scrollTop ?? 0,
      minuteur: window.setTimeout(() => {
        const a = appui.current;
        if (!a || a.id !== id) return;
        a.actif = true;
        try {
          el.setPointerCapture(id);
        } catch {
          /* pointeur déjà relâché */
        }
        navigator.vibrate?.(15);
        majGlisse({ col, de: ligne, vers: ligne, dy: 0 });
        defilerAuBord();
      }, DELAI_APPUI_LONG),
    };
  }

  function defilerAuBord() {
    const pas = () => {
      const el = zone.current;
      const a = appui.current;
      if (!el || !a?.actif) return;
      const r = el.getBoundingClientRect();
      const bord = 36;
      const y = dernierY.current;
      const v = y < r.top + bord ? -8 : y > r.bottom - bord ? 8 : 0;
      if (v !== 0) {
        el.scrollTop += v;
        calculer(y);
      }
      defil.current = requestAnimationFrame(pas);
    };
    defil.current = requestAnimationFrame(pas);
  }

  function pointeurMouvement(e: PE<HTMLElement>) {
    const a = appui.current;
    if (!a || a.id !== e.pointerId) return;
    dernierY.current = e.clientY;
    if (!a.actif) {
      // Le doigt bouge avant l'appui long : c'est un défilement.
      if (Math.hypot(e.clientX - a.x, e.clientY - a.y) > SEUIL_DEFILEMENT) annulerAppui();
      return;
    }
    calculer(e.clientY);
  }

  function pointeurHaut(e: PE<HTMLElement>) {
    const a = appui.current;
    if (!a || a.id !== e.pointerId) return;
    const g = glisseRef.current;
    const col = colonnes[a.col];
    const actif = a.actif;
    annulerAppui();
    if (!actif) return; // appui court : le clic ouvre la fiche
    ignorerClic.current = true;
    window.setTimeout(() => (ignorerClic.current = false), 0);
    if (g && col && g.vers !== g.de) {
      navigator.vibrate?.(10);
      onDeplacer?.(col, g.de, g.vers);
    }
  }

  function decalage(col: number, ligne: number): CSSProperties | undefined {
    if (!glisse || glisse.col !== col) return undefined;
    if (ligne === glisse.de) return { transform: `translate3d(0, ${glisse.dy}px, 0) scale(1.04)`, transition: 'none', zIndex: 4 };
    if (glisse.de < glisse.vers && ligne > glisse.de && ligne <= glisse.vers) return { transform: `translate3d(0, ${-pas}px, 0)` };
    if (glisse.vers < glisse.de && ligne >= glisse.vers && ligne < glisse.de) return { transform: `translate3d(0, ${pas}px, 0)` };
    return undefined;
  }

  const style = useMemo(
    () =>
      ({
        '--plan-l': `${L}px`,
        '--plan-h': `${H}px`,
        '--plan-ecart': `${ECART}px`,
        '--plan-police': `${Math.max(9, Math.round(13 * Math.min(1.2, zoom)))}px`,
        gridTemplateColumns: `26px repeat(${colonnes.length}, ${L}px)`,
        gridTemplateRows: `24px repeat(${lignes}, ${H}px)`,
      }) as CSSProperties,
    [L, H, zoom, colonnes.length, lignes],
  );

  if (!panneau) return null;
  const titre = panneau.designation ?? (panneau.panneau !== null ? `Panneau ${panneau.panneau}` : 'Panneau');

  return (
    <div className={`plan${pleinEcran ? ' is-plein-ecran' : ''}${compact ? ' is-compact' : ''}${edition ? ' is-edition' : ''}`}>
      <div className="plan-barre">
        <div className="plan-titres">
          <span className="plan-titre">{titre}</span>
          {panneau.designation && panneau.panneau !== null && <span className="plan-sous-titre">Panneau {panneau.panneau}</span>}
        </div>
        <div className="plan-outils">
          <button type="button" className="plan-outil" aria-label="Dézoomer" onClick={() => zoomer(ZOOMS.filter((z) => z < zoom - 0.01).pop() ?? ZOOM_MIN)}>
            −
          </button>
          <button type="button" className="plan-outil" aria-label="Zoomer" onClick={() => zoomer(ZOOMS.find((z) => z > zoom + 0.01) ?? ZOOM_MAX)}>
            +
          </button>
          <button type="button" className={`plan-outil${apercu ? ' is-actif' : ''}`} aria-label="Vue d’ensemble" aria-pressed={apercu} onClick={vueEnsemble}>
            <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <rect x="3" y="3" width="7" height="7" rx="1.5" />
              <rect x="14" y="3" width="7" height="7" rx="1.5" />
              <rect x="3" y="14" width="7" height="7" rx="1.5" />
              <rect x="14" y="14" width="7" height="7" rx="1.5" />
            </svg>
          </button>
          <button
            type="button"
            className="plan-outil"
            aria-label={pleinEcran ? 'Quitter le plein écran' : 'Plein écran'}
            onClick={() => setPleinEcran((v) => !v)}
          >
            {pleinEcran ? (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            ) : (
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
                <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />
              </svg>
            )}
          </button>
        </div>
      </div>

      {plan.panneaux.length > 1 && (
        <div className="plan-onglets" role="tablist" aria-label="Panneaux">
          {plan.panneaux.map((p) => (
            <button
              key={p.cle}
              type="button"
              role="tab"
              aria-selected={p.cle === panneau.cle}
              className={`plan-onglet${p.cle === panneau.cle ? ' is-actif' : ''}`}
              onClick={() => setCleChoisie(p.cle)}
            >
              {p.designation ?? (p.panneau !== null ? `Panneau ${p.panneau}` : 'Sans panneau')}
            </button>
          ))}
        </div>
      )}

      <div ref={zone} className={`plan-zone${glisse ? ' is-glisse' : ''}`}>
        <div className="plan-grille" style={style} role="grid" aria-label={`Plan : ${titre}`}>
          <div className="plan-coin" aria-hidden="true" />
          {colonnes.map((c, ci) => (
            <div key={c.ligne.id} className="plan-entete" style={{ gridColumn: ci + 2, gridRow: 1 }} role="columnheader">
              {c.colonne}
            </div>
          ))}
          {Array.from({ length: lignes }, (_, r) => (
            <div key={`n${r}`} className="plan-num" style={{ gridColumn: 1, gridRow: r + 2 }} role="rowheader">
              {r + 1}
            </div>
          ))}
          {colonnes.map((c, ci) =>
            c.emplacements.map((e, r) => {
              const b = e.boite;
              const estCible = !!b && b.cle === cible;
              const n = b?.occupants.length ?? 0;
              const visibles = b ? b.occupants.slice(0, n > 3 ? 2 : 3) : [];
              const classes = [
                'plan-case',
                b ? (n === 0 ? 'is-boite-vide' : 'is-occupee') : e.cle ? 'is-inconnue' : 'is-vide',
                estCible ? 'is-cible' : '',
                glisse && glisse.col === ci && glisse.de === r ? 'is-saisie' : '',
                n >= 2 ? `is-multi${n >= 3 ? ' is-multi-3' : ''}` : '',
              ]
                .filter(Boolean)
                .join(' ');
              const libelle = b
                ? n === 0
                  ? 'Boîte sans nom'
                  : b.occupants.map((p) => (p.prenom ? `${p.nom} ${p.prenom}` : p.nom)).join(', ')
                : e.cle
                  ? 'Boîte non disponible sur ce téléphone'
                  : 'Emplacement vide';
              return (
                <button
                  key={`${c.ligne.id}:${r}`}
                  type="button"
                  className={classes}
                  data-cle={b?.cle}
                  style={{ gridColumn: ci + 2, gridRow: r + 2, ...decalage(ci, r) }}
                  aria-label={`Colonne ${c.colonne}, position ${r + 1} : ${libelle}`}
                  aria-current={estCible ? 'true' : undefined}
                  onPointerDown={(ev) => pointeurBas(ev, ci, r)}
                  onPointerMove={pointeurMouvement}
                  onPointerUp={pointeurHaut}
                  onPointerCancel={annulerAppui}
                  onContextMenu={(ev) => edition && ev.preventDefault()}
                  onClick={(ev) => {
                    if (ignorerClic.current) return;
                    if (apercu) {
                      // Vue d'ensemble : un toucher revient à la taille normale sur cette boîte.
                      const el = zone.current;
                      const cell = ev.currentTarget;
                      if (el) {
                        const re = el.getBoundingClientRect();
                        const rc = cell.getBoundingClientRect();
                        ancre.current = { x: rc.left - re.left + rc.width / 2, y: rc.top - re.top + rc.height / 2, z: zoom };
                      }
                      setZoom(1);
                      return;
                    }
                    onToucher?.({ panneau, colonne: c, emplacement: e });
                  }}
                >
                  {!apercu && b && n === 0 && <span className="plan-sans-nom">Sans nom</span>}
                  {!apercu &&
                    visibles.map((p) => (
                      <span key={p.id} className="plan-nom">
                        {nomCourt(p)}
                        {p.rfx === true && <span className="plan-tag is-rfx">RFX</span>}
                        {isReexpeditionActive(p, today) && <span className="plan-tag is-reexp">R</span>}
                      </span>
                    ))}
                  {!apercu && n > 3 && <span className="plan-plus">+{n - 2}</span>}
                  {!apercu && !b && e.cle && <span className="plan-sans-nom">?</span>}
                </button>
              );
            }),
          )}
        </div>
      </div>
      {edition && !compact && <p className="plan-aide">Appui long sur une boîte puis glisser vers le haut ou le bas : elle reste dans sa colonne. Ou touchez-la puis MONTER / DESCENDRE.</p>}
    </div>
  );
}
