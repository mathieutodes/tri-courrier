import { Fragment, useEffect, useRef, useState, type CSSProperties } from 'react';
import { navigateToEditPerson } from '../App';
import type { Person } from '../types/person';
import { definirRfxSynced } from '../db/personStore';
import { messageErreur } from '../db/messages';
import { formatReexpeditionPeriode, isReexpeditionActive } from '../utils/reexpedition';
import { useToday } from '../utils/useToday';
import PlanResultat from '../plan/PlanResultat';
import {
  BackIcon,
  MailboxIcon,
  MoreIcon,
  NoteIcon,
  PencilIcon,
  PersonIcon,
  SearchIcon,
  TruckIcon,
} from './icons';

// Les chiffres PANNEAU/COLONNE/LOGEMENT suivent tous le même bleu iOS (voir
// section « couleurs » du design system) — l'ancienne palette de 16 couleurs
// par numéro de colonne a été retirée. `--card-accent` reste injecté en
// style inline uniquement pour marquer « une colonne est renseignée » (voir
// `cardStyle` plus bas et le test correspondant) ; sa valeur ne varie plus.
const COLONNE_ACCENT = 'var(--couleur-emplacement)';

interface Props {
  person: Person;
  onNewSearch: () => void;
  /** Fiche ouverte depuis la BASE DE DONNÉES : retour et modification y restent. */
  depuisListe?: { onRetour: () => void; onModifier: () => void };
}

function fullName(person: Person): string {
  return person.prenom ? `${person.nom} ${person.prenom}` : person.nom;
}

export default function SearchResultView({ person, onNewSearch, depuisListe }: Props) {
  const modifier = depuisListe?.onModifier ?? (() => navigateToEditPerson(person.id));
  // Menu « ••• » : « Modifier la fiche » (même action que APPORTER UNE
  // PRÉCISION). La suppression est réservée à l'administrateur (page ADMIN,
  // contrôlée aussi par le serveur) : elle n'apparaît pas ici.
  const [menuOpen, setMenuOpen] = useState(false);
  const [menuPos, setMenuPos] = useState<{ top: number; right: number } | null>(null);
  const menuButtonRef = useRef<HTMLButtonElement>(null);

  // Ferme le popover avec Échap, où que soit le focus.
  useEffect(() => {
    if (!menuOpen) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') setMenuOpen(false);
    }
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [menuOpen]);

  function toggleMenu() {
    if (menuOpen) {
      setMenuOpen(false);
      return;
    }
    // Position calculée dynamiquement par rapport au bouton "•••" réel
    // (jamais de coordonnées fixes propres à un seul iPhone) : le popover
    // s'ouvre juste sous le bouton, aligné à droite de l'écran.
    const rect = menuButtonRef.current?.getBoundingClientRect();
    if (rect) {
      setMenuPos({ top: rect.bottom + 10, right: window.innerWidth - rect.right });
    }
    setMenuOpen(true);
  }

  // Réexpédition (V2) : statut recalculé automatiquement au changement de
  // journée (`useToday`), selon les règles centralisées. Fiche sans dates :
  // alerte permanente, comme avant.
  const today = useToday();
  const showReexpedition = isReexpeditionActive(person, today);
  const reexpeditionPeriode = formatReexpeditionPeriode(
    person.reexpeditionDebut,
    person.reexpeditionFin,
  );

  const hasPanneau = person.panneau !== null && person.panneau !== undefined;
  const hasColonne = person.colonne !== null && person.colonne !== undefined;
  const hasLogement =
    person.logement !== null && person.logement !== undefined && person.logement.trim() !== '';

  // Chaque information présente est affichée, indépendamment des autres.
  // Valeur longue (« Côté cour », « Bâtiment B ») : taille réduite et retour
  // à la ligne autorisé — jamais tronquée.
  const longue = (v: string) => (v.length > 6 ? ' rfig-num-long' : '');
  const figures = [
    hasPanneau && {
      libelle: 'PANNEAU',
      valeur: String(person.panneau),
      classe: ` rfig-num-neutral${String(person.panneau).length > 3 ? ' rfig-num-logement' : ''}${longue(String(person.panneau))}`,
    },
    hasColonne && { libelle: 'COLONNE', valeur: String(person.colonne), classe: '' },
    // Le logement est une chaîne libre (ex. "8407", "A12") : taille réduite dédiée.
    hasLogement && {
      libelle: 'LOGEMENT',
      valeur: person.logement as string,
      classe: ` rfig-num-logement${longue(person.logement as string)}`,
    },
  ].filter((f) => f !== false);

  // Statut RFX (indépendant de l'emplacement) : activé, il REMPLACE tout
  // l'emplacement dans la carte jaune ; panneau, colonne et logement sont
  // seulement masqués, jamais modifiés, et réapparaissent dès sa
  // désactivation. Bascule immédiate à l'écran, enregistrée sur ce téléphone
  // (hors connexion comprise) puis synchronisée.
  const [rfx, setRfx] = useState(person.rfx === true);
  const [rfxErreur, setRfxErreur] = useState<string | null>(null);
  /** Écritures RFX en cours : une fiche reçue entre-temps ne fait pas « sauter » la case. */
  const [ecrituresRfx, setEcrituresRfx] = useState(0);
  const rfxFiche = person.rfx === true;
  const [rfxPrecedent, setRfxPrecedent] = useState({ id: person.id, rfx: rfxFiche });
  if (rfxPrecedent.id !== person.id || rfxPrecedent.rfx !== rfxFiche) {
    // Fiche reçue à jour (synchronisation, autre écran) : elle fait foi.
    setRfxPrecedent({ id: person.id, rfx: rfxFiche });
    if (ecrituresRfx === 0) setRfx(rfxFiche);
  }

  async function basculerRfx(valeur: boolean) {
    setRfx(valeur);
    setRfxErreur(null);
    setEcrituresRfx((n) => n + 1);
    try {
      await definirRfxSynced(person.tourneeId ?? '', person.id, valeur);
    } catch (e) {
      setRfx(!valeur);
      setRfxErreur(`${messageErreur(e)} RFX n’a pas été modifié.`);
    } finally {
      setEcrituresRfx((n) => n - 1);
    }
  }

  // Avec colonne : `--card-accent` est explicitement fixé au bleu iOS (voir
  // `COLONNE_ACCENT` en tête de fichier). Sans colonne (cas PANNEAU +
  // LOGEMENT), on n'injecte rien : la carte garde le fallback CSS global
  // (également bleu iOS désormais — voir :root) — aucune couleur inventée.
  const cardStyle = hasColonne ? ({ '--card-accent': COLONNE_ACCENT } as CSSProperties) : undefined;

  return (
    <div className="result">
      {/* Barre du haut : "‹ Recherche" (réutilise EXACTEMENT `onNewSearch`,
          la même action que l'ancien bouton NOUVELLE RECHERCHE) à gauche,
          menu "•••" (Modifier / Supprimer) à droite — équilibrés
          horizontalement. */}
      <div className="result-topbar">
        <button type="button" className="result-nav-back" onClick={depuisListe?.onRetour ?? onNewSearch}>
          <BackIcon size={16} />
          <span>{depuisListe ? 'Destinataires' : 'Recherche'}</span>
        </button>
        <button
          ref={menuButtonRef}
          type="button"
          className="result-menu-btn"
          onClick={toggleMenu}
          aria-label="Options"
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          aria-controls="result-options-menu"
        >
          <MoreIcon size={18} />
        </button>
      </div>

      {/* CARTE IDENTITÉ : avatar rond sur petite surface bleu pâle à gauche,
          NOM Prénom + adresse à droite. `min-width: 0` (voir CSS) laisse un
          nom long (ex. « KHATCHADOURIAN ») se répartir proprement sur
          plusieurs lignes, jamais tronqué. */}
      <div className="identity-card result-card-shell card card-hero">
        <span className="avatar avatar-blue avatar-lg" aria-hidden="true">
          <PersonIcon size={25} />
        </span>
        <div className="result-header">
          <div className="result-name">{fullName(person)}</div>
          {/* Information de vérification visuelle uniquement — jamais
              l'information principale pendant la tournée (voir carte
              panneau/colonne/logement ci-dessous) : réutilise directement
              `person.adresse` existant, aucune nouvelle donnée. */}
          <p className="result-address">{person.adresse}</p>
        </div>
      </div>

      {showReexpedition && (
        <div className="reexpedition-banner result-card-shell card card-hero" role="status">
          <span className="avatar avatar-red avatar-lg reexpedition-banner-icon" aria-hidden="true">
            <TruckIcon size={25} />
          </span>
          <div className="reexpedition-banner-text">
            <span className="reexpedition-banner-title">RÉEXPÉDITION</span>
            <span className="reexpedition-banner-subtitle">
              Vérifiez vos ordres de réexpédition actifs
            </span>
            {reexpeditionPeriode && (
              <span className="reexpedition-banner-period">{reexpeditionPeriode}</span>
            )}
          </div>
        </div>
      )}

      {/* CARTE EMPLACEMENT — priorité maximale pendant la tournée. Carte
          HORIZONTALE généreuse : pastille icône à gauche, grands chiffres à
          droite — la hauteur ne varie (quasiment) pas selon 1 ou 2
          informations affichées (voir CSS : pas de mode "solo" distinct). */}
      {rfx ? (
        <div className="result-card result-card-rfx result-card-shell card card-hero" role="status" aria-label="Emplacement : RFX">
          <span className="rfx-mention">RFX</span>
        </div>
      ) : (
        <div className="result-card result-card-shell card card-hero" style={cardStyle}>
          <span className="avatar avatar-blue avatar-lg result-card-icon" aria-hidden="true">
            <MailboxIcon size={26} />
          </span>
          <div className={`result-card-figures${figures.length === 3 ? ' result-card-figures-3' : ''}`}>
            {figures.length === 0 && (
              <div className="rfig">
                <span className="rfig-label">EMPLACEMENT NON RENSEIGNÉ</span>
              </div>
            )}
            {figures.map((f, i) => (
              <Fragment key={f.libelle}>
                {i > 0 && <div className="rfig-divider" aria-hidden="true" />}
                <div className="rfig">
                  <span className="rfig-label">{f.libelle}</span>
                  <span className={`rfig-num${f.classe}`}>{f.valeur}</span>
                </div>
              </Fragment>
            ))}
          </div>
        </div>
      )}

      {/* Case RFX : HORS de la carte jaune, modifiable directement. */}
      <div className="result-rfx-toggle result-card-shell card">
        <label className="checkbox-row checkbox-row-neutral">
          <input type="checkbox" checked={rfx} onChange={(e) => void basculerRfx(e.target.checked)} />
          <span>RFX</span>
        </label>
        {rfxErreur && (
          <span className="field-error" role="alert">
            {rfxErreur}
          </span>
        )}
      </div>

      {/* PLAN DES BOÎTES (facultatif) : boîte surlignée, jamais avec RFX actif. */}
      <PlanResultat person={person} rfx={rfx} />
      {person.remarque !== null && person.remarque.trim() !== '' && (
        <div className="remarque-block result-card-shell card card-hero">
          <span className="avatar avatar-blue avatar-lg remarque-icon" aria-hidden="true">
            <NoteIcon size={23} />
          </span>
          <div className="remarque-body">
            <span className="remarque-label">REMARQUE</span>
            <p className="remarque-text">{person.remarque}</p>
          </div>
        </div>
      )}

      {/* APPORTER UNE PRÉCISION : action PRIMAIRE de bas d'écran. */}
      <button
        type="button"
        className="btn btn-primary btn-block result-secondary"
        onClick={modifier}
      >
        <PencilIcon size={18} />
        APPORTER UNE PRÉCISION
      </button>

      {/* NOUVELLE RECHERCHE (V2) : juste sous APPORTER UNE PRÉCISION, mêmes
          classes donc même style, mêmes dimensions et même largeur. Réutilise
          EXACTEMENT `onNewSearch` (comme "‹ Recherche" en haut, qui est
          conservé) : vide la saisie, revient à l'accueil et remet le focus
          sur le champ. Les safe areas iOS sont gérées par `.result`. */}
      <button
        type="button"
        className="btn btn-primary btn-block result-secondary"
        onClick={onNewSearch}
      >
        <SearchIcon size={18} />
        NOUVELLE RECHERCHE
      </button>

      {/* Menu "•••" : petit popover ancré au bouton, deux actions réutilisant
          chacune un mécanisme déjà existant — aucun second système
          d'édition/suppression. La couche `.result-popover-scrim` ne sert
          qu'à détecter le clic extérieur : elle est totalement transparente
          (aucun assombrissement de l'écran résultat). */}
      {menuOpen && menuPos && (
        <div className="result-popover-scrim" onClick={() => setMenuOpen(false)}>
          <div
            id="result-options-menu"
            className="result-popover-wrap"
            style={{ top: menuPos.top, right: menuPos.right }}
            role="menu"
            aria-label="Options de la fiche"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="result-popover-notch" aria-hidden="true" />
            <div className="result-popover">
              {/* Exactement la même action que APPORTER UNE PRÉCISION. */}
              <button
                type="button"
                role="menuitem"
                className="result-popover-item"
                onClick={() => {
                  setMenuOpen(false);
                  modifier();
                }}
              >
                <PencilIcon size={18} />
                Modifier la fiche
              </button>
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
