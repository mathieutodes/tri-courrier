import { getPersons, getRues } from '../db/database';
import type { Tournee } from '../types/tournee';
import { downloadFile, nomFichierExport, personsToCSV, tourneeToJSON } from './importExport';
import { genererSauvegardeComplete, type SauvegardeGeneree } from './sauvegardeComplete';
import {
  empreinteTournee,
  enregistrerExportTournee,
  enregistrerSauvegardeVerifiee,
} from './sauvegardeSession';

/**
 * Téléchargements (aucun serveur) : exports d'UNE tournée et sauvegarde
 * complète. Les données sont relues dans IndexedDB au moment de l'export
 * (jamais un cache potentiellement en retard).
 */

export async function exporterTourneeCSV(tournee: Tournee, date = new Date()): Promise<string> {
  const persons = await getPersons(tournee.id);
  const nomFichier = nomFichierExport(tournee.nom, 'csv', date);
  downloadFile(nomFichier, personsToCSV(persons), 'text/csv');
  return nomFichier;
}

/** Export JSON complet (rues sans destinataire comprises) ; enregistré comme preuve d'export. */
export async function exporterTourneeJSON(tournee: Tournee, date = new Date()): Promise<string> {
  const [rues, persons] = await Promise.all([getRues(tournee.id), getPersons(tournee.id)]);
  const nomFichier = nomFichierExport(tournee.nom, 'json', date);
  downloadFile(nomFichier, tourneeToJSON(tournee, rues, persons, date), 'application/json');
  enregistrerExportTournee(tournee.id, empreinteTournee(tournee, rues, persons));
  return nomFichier;
}

/** Sauvegarde complète générée, VÉRIFIÉE, téléchargée puis enregistrée comme preuve. */
export async function telechargerSauvegardeComplete(date = new Date()): Promise<SauvegardeGeneree> {
  const s = await genererSauvegardeComplete(date);
  downloadFile(s.nomFichier, s.json, 'application/json');
  enregistrerSauvegardeVerifiee({
    empreinte: s.empreinte,
    le: date.toISOString(),
    nomFichier: s.nomFichier,
    resume: s.resume,
  });
  return s;
}
