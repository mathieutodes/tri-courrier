import { formatCivilDateFr } from '../utils/reexpedition';

interface Props {
  label: string;
  /** Date ISO `AAAA-MM-JJ`, ou chaîne vide. */
  value: string;
  onChange: (value: string) => void;
  min?: string;
  error?: string;
}

/**
 * Sélecteur de date adapté à l'iPhone, affiché au format français JJ/MM/AAAA.
 *
 * Un `<input type="date">` NATIF (roue/calendrier iOS, valeur ISO, aucune
 * date inexistante possible) est posé, transparent, sur un champ texte de
 * même allure que les autres `.input`. Raison : iOS formate l'input natif
 * selon les réglages de l'appareil (ex. « 1 janv. 2027 »), alors que le
 * format attendu est JJ/MM/AAAA. Toucher le champ ouvre bien le sélecteur
 * natif.
 */
export default function DateField({ label, value, onChange, min, error }: Props) {
  const display = formatCivilDateFr(value);

  function openPicker(e: React.MouseEvent<HTMLInputElement>) {
    // Souris (ordinateur) : ouvre le calendrier au clic, partout sur le champ.
    // Sur iPhone, le toucher ouvre déjà le sélecteur natif : rien à faire.
    if (!window.matchMedia?.('(pointer: fine)').matches) return;
    try {
      e.currentTarget.showPicker?.();
    } catch {
      // showPicker indisponible ou refusé : comportement natif conservé.
    }
  }

  return (
    <label className="field">
      <span className="field-label">{label}</span>
      <span className={`input date-input${display ? '' : ' date-input-empty'}`}>
        <span className="date-input-text" aria-hidden="true">
          {display || 'JJ/MM/AAAA'}
        </span>
        <input
          className="date-input-native"
          type="date"
          aria-label={label}
          value={value}
          min={min}
          onChange={(e) => onChange(e.target.value)}
          onClick={openPicker}
        />
      </span>
      {error && <span className="field-error">{error}</span>}
    </label>
  );
}
