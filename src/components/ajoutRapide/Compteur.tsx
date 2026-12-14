import { MoinsIcon, PlusIcon } from '../icons';

interface Props {
  valeur: number;
  min: number;
  max: number;
  libelle: string;
  onChange: (n: number) => void;
}

/** Compteur moins / plus à grandes zones tactiles. */
export default function Compteur({ valeur, min, max, libelle, onChange }: Props) {
  return (
    <div className="ar-compteur" role="group" aria-label={libelle}>
      <button type="button" className="ar-compteur-btn" aria-label={`${libelle} : moins`} disabled={valeur <= min} onClick={() => onChange(valeur - 1)}>
        <MoinsIcon size={20} />
      </button>
      <span className="ar-compteur-valeur" aria-live="polite">
        {valeur}
      </span>
      <button type="button" className="ar-compteur-btn" aria-label={`${libelle} : plus`} disabled={valeur >= max} onClick={() => onChange(valeur + 1)}>
        <PlusIcon size={20} />
      </button>
    </div>
  );
}
