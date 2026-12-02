/** Détection du téléphone (instructions d'installation uniquement). */
export type Plateforme = 'ios' | 'android' | 'autre';

export function plateforme(): Plateforme {
  if (typeof navigator === 'undefined') return 'autre';
  const ua = navigator.userAgent;
  // iPadOS se présente comme un Mac, mais tactile.
  if (/iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1)) return 'ios';
  return /Android/.test(ua) ? 'android' : 'autre';
}

/** Page ouverte dans l'application installée (et non dans un navigateur). */
export function estApplicationInstallee(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia?.('(display-mode: standalone)').matches === true
  );
}
