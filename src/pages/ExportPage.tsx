import { useEffect, useMemo, useState } from 'react';
import AvisTelechargement from '../components/AvisTelechargement';
import { useTourneeTelechargee } from '../sync/controleur';
import { ensurePersonsLoaded, usePersonsState } from '../db/personStore';
import { ensureRuesLoaded, useRues } from '../db/rueStore';
import { useBoites } from '../db/boiteStore';
import { useTourneeActive } from '../db/tourneeStore';
import { adressesDeLaTournee } from '../services/controle';
import { genererExcel, genererPdf, nomFichierListe, partagerFichier, preparerExport } from '../services/exportListes';
import { modificationsNonSynchronisees, useEtatControleur } from '../sync/controleur';
import { normalizeText } from '../utils/normalizeText';
import { BackIcon, SearchIcon } from '../components/icons';

type Perimetre = 'adresse' | 'selection' | 'complete';

/** EXPORTER LES LISTES : une adresse, une sélection ou la tournée complète, en PDF A4 ou Excel. */
export default function ExportPage({ cleInitiale }: { cleInitiale: string | null }) {
  const tournee = useTourneeActive();
  const personsState = usePersonsState();
  const rues = useRues();
  const toutesBoites = useBoites();
  useEtatControleur(); // actualise l'information « non synchronisé »
  const tid = tournee?.id ?? '';
  const [perimetre, setPerimetre] = useState<Perimetre>(cleInitiale ? 'adresse' : 'complete');
  const [choix, setChoix] = useState<string[]>(cleInitiale ? [cleInitiale] : []);
  const [recherche, setRecherche] = useState('');
  const [busy, setBusy] = useState<'pdf' | 'xlsx' | null>(null);
  const [erreur, setErreur] = useState<string | null>(null);

  useEffect(() => {
    ensurePersonsLoaded();
    ensureRuesLoaded();
  }, []);

  // Tournée pas encore entièrement reçue : aucun export (liste incomplète).
  const telechargee = useTourneeTelechargee(tid);
  const pret = personsState.statut === 'pret' && personsState.tourneeId === tid && telechargee;
  const persons = useMemo(() => (pret ? personsState.persons : []), [pret, personsState.persons]);
  const boites = useMemo(() => toutesBoites.filter((b) => b.tourneeId === tid), [toutesBoites, tid]);
  const adresses = useMemo(() => adressesDeLaTournee(persons, boites, rues), [persons, boites, rues]);
  const visibles = useMemo(() => {
    const q = normalizeText(recherche);
    return q === '' ? adresses : adresses.filter((a) => normalizeText(`${a.numero ?? ''} ${a.rue} ${a.adresse}`).includes(q));
  }, [adresses, recherche]);

  const cles = perimetre === 'complete' ? 'toutes' : choix;
  const concernees = perimetre === 'complete' ? adresses : adresses.filter((a) => choix.includes(a.cle));
  const nbDestinataires = concernees.reduce((n, a) => n + a.nbDestinataires, 0);
  const pretAExporter = pret && concernees.length > 0 && (perimetre !== 'adresse' || choix.length === 1);

  function basculer(cle: string) {
    if (perimetre === 'adresse') setChoix([cle]);
    else setChoix(choix.includes(cle) ? choix.filter((c) => c !== cle) : [...choix, cle]);
  }

  async function generer(format: 'pdf' | 'xlsx') {
    if (!tournee) return;
    setBusy(format);
    setErreur(null);
    try {
      const d = preparerExport(tournee.nom, cles, persons, boites, rues);
      const blob = format === 'pdf' ? await genererPdf(d) : await genererExcel(d);
      await partagerFichier(blob, nomFichierListe(d, format));
    } catch {
      setErreur('Le fichier n’a pas pu être généré. Réessayez.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="screen">
      <header className="appbar">
        <button type="button" className="appbar-back" onClick={() => window.history.back()}>
          <BackIcon size={20} />
          <span>Retour</span>
        </button>
        <span className="appbar-title">Exporter les listes</span>
      </header>
      <div className="screen-body">
        <p className="db-tournee-ligne">
          Tournée <strong className="db-tournee-nom">{tournee?.nom ?? ''}</strong>
        </p>
        <AvisTelechargement tourneeId={tid} nom={tournee?.nom} className="hint" />
        <div className="mode-toggle" role="radiogroup" aria-label="Périmètre">
          {(
            [
              ['adresse', 'Une adresse'],
              ['selection', 'Plusieurs'],
              ['complete', 'Tournée'],
            ] as [Perimetre, string][]
          ).map(([p, libelle]) => (
            <button
              key={p}
              type="button"
              role="radio"
              aria-checked={perimetre === p}
              className={`mode-toggle-btn${perimetre === p ? ' active' : ''}`}
              onClick={() => {
                setPerimetre(p);
                if (p === 'adresse') setChoix(choix.slice(0, 1));
              }}
            >
              {libelle}
            </button>
          ))}
        </div>

        {perimetre !== 'complete' && (
          <>
            <div className="search-field">
              <span className="search-field-icon">
                <SearchIcon size={20} />
              </span>
              <input
                className="search-input"
                type="search"
                placeholder="Numéro ou nom de rue"
                aria-label="Rechercher une adresse"
                value={recherche}
                onChange={(e) => setRecherche(e.target.value)}
              />
            </div>
            {perimetre === 'selection' && (
              <button
                type="button"
                className="link-btn"
                onClick={() => setChoix([...new Set([...choix, ...visibles.map((a) => a.cle)])])}
              >
                Tout sélectionner
              </button>
            )}
            <div className="export-liste card">
              {visibles.map((a) => (
                <label key={a.cle} className="checkbox-row checkbox-row-neutral">
                  <input
                    type={perimetre === 'adresse' ? 'radio' : 'checkbox'}
                    name="adresse-export"
                    checked={choix.includes(a.cle)}
                    onChange={() => basculer(a.cle)}
                  />
                  <span>
                    {a.adresse} <span className="hint">({a.nbDestinataires})</span>
                  </span>
                </label>
              ))}
              {telechargee && visibles.length === 0 && <p className="hint">Aucune adresse.</p>}
            </div>
          </>
        )}

        <p className="etat-base-ligne">
          {concernees.length} adresse{concernees.length > 1 ? 's' : ''} · {nbDestinataires} destinataire
          {nbDestinataires > 1 ? 's' : ''}
        </p>
        {modificationsNonSynchronisees() && (
          <p className="hint">Certaines modifications de ce téléphone ne sont pas encore synchronisées : elles sont incluses.</p>
        )}
        {erreur && (
          <p className="field-error" role="alert">
            {erreur}
          </p>
        )}
        <button
          type="button"
          className="btn btn-primary btn-block"
          disabled={!pretAExporter || busy !== null}
          onClick={() => void generer('pdf')}
        >
          {busy === 'pdf' ? 'GÉNÉRATION…' : 'PDF A4 — IMPRESSION'}
        </button>
        <button
          type="button"
          className="btn btn-secondary btn-block"
          disabled={!pretAExporter || busy !== null}
          onClick={() => void generer('xlsx')}
        >
          {busy === 'xlsx' ? 'GÉNÉRATION…' : 'EXCEL (.XLSX)'}
        </button>
      </div>
    </div>
  );
}
