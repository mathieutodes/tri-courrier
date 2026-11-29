import { useEffect, useState } from 'react';
import { todayCivilDate, type CivilDate } from './reexpedition';

/** Vérification de secours : couvre un changement d'heure manuel de l'appareil. */
const SAFETY_INTERVAL_MS = 60_000;

/**
 * Date civile locale du jour, mise à jour AUTOMATIQUEMENT au changement de
 * journée, même si l'application reste ouverte :
 * - minuterie calée sur le prochain minuit local (+1 s) ;
 * - vérification de secours chaque minute ;
 * - nouvelle vérification au retour au premier plan (`visibilitychange`,
 *   `focus`, `pageshow`) : iOS suspend les minuteries d'une PWA en
 *   arrière-plan, ce retour est donc le cas le plus fréquent sur iPhone.
 * Ne provoque un nouveau rendu que si la date a réellement changé.
 */
export function useToday(): CivilDate {
  const [today, setToday] = useState<CivilDate>(() => todayCivilDate());

  useEffect(() => {
    const check = () => {
      const now = todayCivilDate();
      setToday((prev) => (prev === now ? prev : now));
    };

    let midnightTimer: ReturnType<typeof setTimeout> | undefined;
    const scheduleMidnight = () => {
      const now = new Date();
      // Constructeur LOCAL : gère les changements d'heure été/hiver.
      const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 0, 0, 1);
      midnightTimer = setTimeout(() => {
        check();
        scheduleMidnight();
      }, next.getTime() - now.getTime());
    };

    scheduleMidnight();
    const interval = setInterval(check, SAFETY_INTERVAL_MS);
    document.addEventListener('visibilitychange', check);
    window.addEventListener('focus', check);
    window.addEventListener('pageshow', check);
    // Rattrape un changement de jour survenu entre le premier rendu et l'effet.
    check();

    return () => {
      clearTimeout(midnightTimer);
      clearInterval(interval);
      document.removeEventListener('visibilitychange', check);
      window.removeEventListener('focus', check);
      window.removeEventListener('pageshow', check);
    };
  }, []);

  return today;
}
