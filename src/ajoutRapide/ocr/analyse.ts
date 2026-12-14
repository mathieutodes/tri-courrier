import { grouperEnLignes, interpreterLigne, type Candidat } from './analyseNoms';
import { agrandirSiUtile, decouperZones, extrait, liberer, preparer, type Reglages } from './image';
import type { SessionOcr } from './moteur';

export interface EtatAnalyse {
  /** Zone en cours (0 = première). */
  zone: number;
  total: number;
  colonne: number;
  /** Avancement global, de 0 à 1. */
  progres: number;
}

let numero = 0;

/**
 * Analyse d'une photographie, zone de colonne par zone de colonne, dans
 * l'ordre physique (de haut en bas). `colonnes[i]` : numéro de colonne de la
 * i-ème zone en partant de la gauche. Toutes les images intermédiaires sont
 * libérées à la fin, même en cas d'annulation ou d'erreur.
 */
export async function analyserPhoto(options: {
  photo: HTMLCanvasElement;
  reglages: Reglages;
  separateurs: number[];
  colonnes: number[];
  session: SessionOcr;
  onEtat: (e: EtatAnalyse) => void;
}): Promise<Candidat[]> {
  const { photo, reglages, separateurs, colonnes, session, onEtat } = options;
  const image = preparer(photo, reglages);
  const zones = decouperZones(image, separateurs);
  liberer(image);
  const total = zones.length;
  const candidats: Candidat[] = [];
  try {
    for (let i = 0; i < total; i++) {
      const colonne = colonnes[i];
      onEtat({ zone: i, total, colonne, progres: i / total });
      const { canvas } = agrandirSiUtile(zones[i].canvas);
      try {
        const mots = await session.lire(canvas, (f) => onEtat({ zone: i, total, colonne, progres: (i + f) / total }));
        for (const ligne of grouperEnLignes(mots)) {
          const interpretation = interpreterLigne(ligne.texte, ligne.confiance);
          candidats.push({
            ...interpretation,
            id: `ocr-${++numero}`,
            colonne,
            confiance: ligne.confiance,
            selectionne: !interpretation.ecarte,
            extrait: extrait(canvas, ligne.cadre),
            doublon: null,
          });
        }
      } finally {
        if (canvas !== zones[i].canvas) liberer(canvas);
        liberer(zones[i].canvas);
      }
    }
    onEtat({ zone: total - 1, total, colonne: colonnes[total - 1], progres: 1 });
    return candidats;
  } finally {
    liberer(...zones.map((z) => z.canvas));
  }
}
