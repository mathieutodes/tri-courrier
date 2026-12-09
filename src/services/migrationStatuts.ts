import { enregistrerCopieSecuriteVerifiee } from '../db/backupStore';
import { migrerStatutsLocaux } from '../db/database';
import type { JournalMigrationStatuts } from '../db/schema';
import { genererSauvegardeComplete } from './sauvegardeComplete';

/**
 * Migration des anciennes mentions RFX (logement) / FSD (panneau) de CE
 * téléphone : copie de sécurité complète, relue et vérifiée, puis migration
 * (voir `migrerStatutsLocaux`). Rejouable : ne fait rien s'il n'y a rien à
 * migrer. Les changements sont ensuite synchronisés comme toute modification.
 */
export async function migrerStatuts(): Promise<JournalMigrationStatuts | null> {
  return migrerStatutsLocaux(async () => {
    const s = await genererSauvegardeComplete();
    const copie = await enregistrerCopieSecuriteVerifiee({
      type: 'avant-migration',
      json: s.json,
      empreinte: s.empreinte,
      contexte: { raison: 'Avant la migration des mentions RFX / FSD en statuts' },
      resume: {
        tournees: s.resume.tournees.length,
        destinataires: s.resume.totalDestinataires,
        rues: s.resume.totalRues,
      },
    });
    return copie.id;
  });
}
