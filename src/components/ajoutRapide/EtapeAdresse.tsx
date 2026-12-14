import { useMemo, useState } from 'react';
import type { AdresseBrouillon } from '../../ajoutRapide/modele';
import { adressesDeLaTournee, cleAdresse } from '../../services/controle';
import type { Boite } from '../../types/boite';
import type { Person } from '../../types/person';
import type { Rue } from '../../types/rue';
import { buildAdresse, decomposeAdresse } from '../../utils/adresse';
import { cleanStored, normalizeText } from '../../utils/normalizeText';
import { parseNumero } from '../../utils/validation';
import { ChevronRightIcon, PlusIcon, SearchIcon } from '../icons';

interface Props {
  persons: Person[];
  boites: Boite[];
  rues: Rue[];
  choisie: AdresseBrouillon | null;
  onChoisir: (a: AdresseBrouillon) => void;
  onContinuer: () => void;
}

const MAX_AFFICHEES = 60;
const NOUVELLE_RUE = '__nouvelle__';

/**
 * Étape 1 — adresse de TOUTE la session. Rues et numéros : système existant
 * (rues de la tournée, comparaison normalisée) ; jamais de doublon d'adresse
 * ni de rue : une adresse ou une rue déjà connue est reprise telle quelle.
 * Une rue nouvelle n'est créée qu'à la validation finale (dans la même
 * transaction que les destinataires).
 */
export default function EtapeAdresse({ persons, boites, rues, choisie, onChoisir, onContinuer }: Props) {
  const [recherche, setRecherche] = useState('');
  const [creation, setCreation] = useState(false);
  const [numero, setNumero] = useState('');
  const [rueChoisie, setRueChoisie] = useState('');
  const [nouvelleRue, setNouvelleRue] = useState('');
  const [erreur, setErreur] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const adresses = useMemo(() => adressesDeLaTournee(persons, boites, rues), [persons, boites, rues]);
  const filtrees = useMemo(() => {
    const q = normalizeText(recherche);
    return q === '' ? adresses : adresses.filter((a) => normalizeText(`${a.numero ?? ''} ${a.rue} ${a.adresse}`).includes(q));
  }, [adresses, recherche]);
  const nbExistants = choisie ? adresses.find((a) => a.cle === cleAdresse(choisie.adresse))?.nbDestinataires ?? 0 : 0;

  function choisirExistante(adresse: string) {
    const d = decomposeAdresse(adresse, rues);
    const rue = d ? rues.find((r) => r.id === d.rueId) : undefined;
    onChoisir({ adresse, numeroRue: d?.numeroRue ?? null, rueId: d?.rueId ?? null, rueNom: rue?.nom ?? null, nouvelle: false });
    setErreur(null);
  }

  function creer() {
    setInfo(null);
    const n = parseNumero(numero);
    if (n === null) {
      setErreur('Indiquez un numéro (nombre entier).');
      return;
    }
    let rue: Rue | undefined;
    let nomRue = '';
    if (rueChoisie === NOUVELLE_RUE || rues.length === 0) {
      nomRue = cleanStored(nouvelleRue);
      if (nomRue === '') {
        setErreur('Indiquez le nom de la rue.');
        return;
      }
      if (nomRue.length > 200) {
        setErreur('Nom de rue trop long (200 caractères au maximum).');
        return;
      }
      // Rue déjà connue (casse, accents, espaces ignorés) : jamais de doublon.
      rue = rues.find((r) => normalizeText(r.nom) === normalizeText(nomRue));
    } else {
      rue = rues.find((r) => r.id === rueChoisie);
      if (!rue) {
        setErreur('Choisissez une rue.');
        return;
      }
    }
    const adresse = buildAdresse(n, rue?.nom ?? nomRue);
    const existante = adresses.find((a) => a.cle === cleAdresse(adresse));
    if (existante) {
      choisirExistante(existante.adresse);
      setInfo('Cette adresse existe déjà dans la tournée : elle a été sélectionnée.');
    } else {
      onChoisir({ adresse, numeroRue: n, rueId: rue?.id ?? null, rueNom: rue?.nom ?? nomRue, nouvelle: true });
      if (rue && rueChoisie === NOUVELLE_RUE) setInfo(`La rue « ${rue.nom} » existe déjà : elle est reprise.`);
    }
    setErreur(null);
    setCreation(false);
  }

  return (
    <>
      {choisie && (
        <div className="card ar-carte ar-adresse-choisie" aria-live="polite">
          <span className="form-card-title">Adresse sélectionnée</span>
          <strong className="ar-adresse-texte">{choisie.adresse}</strong>
          <span className="ar-detail">
            {choisie.nouvelle
              ? choisie.rueId
                ? 'Nouvelle adresse'
                : `Nouvelle adresse · rue « ${choisie.rueNom} » créée à la validation`
              : `${nbExistants} destinataire${nbExistants > 1 ? 's' : ''} déjà enregistré${nbExistants > 1 ? 's' : ''}`}
          </span>
          <span className="ar-detail">Attribuée automatiquement à tous les noms de cette session.</span>
        </div>
      )}
      {info && <p className="ar-info" role="status">{info}</p>}

      {!creation ? (
        <button type="button" className="btn btn-secondary btn-block" onClick={() => { setCreation(true); setErreur(null); }}>
          <PlusIcon size={18} /> Créer une nouvelle adresse
        </button>
      ) : (
        <div className="card ar-carte">
          <span className="form-card-title">Nouvelle adresse</span>
          <label className="field">
            <span className="field-label">Numéro *</span>
            <input className="input" type="text" inputMode="numeric" value={numero} onChange={(e) => setNumero(e.target.value)} />
          </label>
          {rues.length > 0 && (
            <label className="field">
              <span className="field-label">Rue *</span>
              <select className="input" value={rueChoisie} onChange={(e) => setRueChoisie(e.target.value)}>
                <option value="">— Choisir une rue —</option>
                {rues.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.nom}
                  </option>
                ))}
                <option value={NOUVELLE_RUE}>+ Nouvelle rue…</option>
              </select>
            </label>
          )}
          {(rueChoisie === NOUVELLE_RUE || rues.length === 0) && (
            <label className="field">
              <span className="field-label">Nom de la nouvelle rue *</span>
              <input className="input" type="text" placeholder="ex. Rue des Lilas" value={nouvelleRue} onChange={(e) => setNouvelleRue(e.target.value)} />
              <span className="field-hint">Créée uniquement dans cette tournée, à la validation de l’ajout.</span>
            </label>
          )}
          {erreur && <p className="field-error" role="alert">{erreur}</p>}
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={() => { setCreation(false); setErreur(null); }}>
              ANNULER
            </button>
            <button type="button" className="btn btn-primary" onClick={creer}>
              UTILISER CETTE ADRESSE
            </button>
          </div>
        </div>
      )}

      <div className="search-field">
        <span className="search-field-icon">
          <SearchIcon size={20} />
        </span>
        <input
          className="search-input"
          type="search"
          inputMode="search"
          placeholder="Rechercher une adresse"
          aria-label="Rechercher une adresse"
          value={recherche}
          onChange={(e) => setRecherche(e.target.value)}
        />
      </div>

      <div className="ar-liste-adresses" role="list" aria-label="Adresses de la tournée">
        {filtrees.length === 0 && (
          <p className="empty-note">{adresses.length === 0 ? 'Aucune adresse dans cette tournée : créez-en une.' : 'Aucune adresse ne correspond.'}</p>
        )}
        {filtrees.slice(0, MAX_AFFICHEES).map((a) => {
          const active = choisie !== null && cleAdresse(choisie.adresse) === a.cle;
          return (
            <button
              key={a.cle}
              type="button"
              role="listitem"
              className={`ar-ligne-adresse${active ? ' ar-actif' : ''}`}
              aria-pressed={active}
              onClick={() => choisirExistante(a.adresse)}
            >
              <span className="ar-ligne-texte">
                <span className="ar-ligne-titre">{a.adresse}</span>
                <span className="ar-detail">
                  {a.nbDestinataires} destinataire{a.nbDestinataires > 1 ? 's' : ''}
                </span>
              </span>
              <ChevronRightIcon size={18} />
            </button>
          );
        })}
        {filtrees.length > MAX_AFFICHEES && <p className="ar-detail">… affinez la recherche pour voir les {filtrees.length - MAX_AFFICHEES} autres.</p>}
      </div>

      <div className="ar-pied">
        <button type="button" className="btn btn-primary btn-lg btn-block" disabled={!choisie} onClick={onContinuer}>
          CONTINUER
        </button>
      </div>
    </>
  );
}
