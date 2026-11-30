import { LOGO_ACCUEIL } from '../marque';

/** Tuile jaune (≈ 100 × 100 px) portant la marque, proportions conservées. */
export default function LogoMarque({ className = '' }: { className?: string }) {
  return (
    <span className={`logo-marque ${className}`.trim()} aria-hidden="true">
      <img src={`${import.meta.env.BASE_URL}${LOGO_ACCUEIL}`} alt="" className="logo-marque-image" />
    </span>
  );
}
