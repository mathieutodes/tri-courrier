# Migration IndexedDB v3 (tournées) : fonctionnement et récupération

Ce document décrit la migration de la base locale `tri-courrier` vers la
version 3, qui ajoute les tournées, ainsi que la procédure de récupération
en cas de problème. Le code se trouve dans `src/db/connection.ts`, et les
tests dans `src/db/migrationV3.test.ts`.

## 1. Ce que fait la migration

Elle s'exécute automatiquement, une seule fois, à la première ouverture de
l'application V2 :

1. **Sonde.** La base est ouverte sans numéro de version pour lire sa
   version réelle. Aucune modification n'est faite à ce stade.
2. **Sauvegarde préalable (version < 3 seulement).**
   - Tous les destinataires et toutes les rues sont copiés tels quels (tous
     les champs, UUID compris) dans une base **séparée** :
     `tri-courrier-sauvegardes`.
   - La sauvegarde est **relue** puis comparée champ par champ.
   - **Si l'écriture ou la vérification échoue, la migration ne commence
     pas** et la base reste en v2, intacte.
3. **Migration atomique.** Tout se fait dans l'unique transaction de mise à
   niveau d'IndexedDB :
   - vérification que les données n'ont pas changé depuis la sauvegarde
     (écriture d'un autre onglet entre-temps) ;
   - contrôles préalables : identifiants valides, aucune donnée déjà
     rattachée à une tournée ;
   - création des stores `tournees` et `meta`, et des index `tourneeId` ;
   - création de la tournée « Tournée principale » (UUID neuf) ;
   - ajout du **seul** champ `tourneeId` à chaque destinataire et à chaque
     rue. Tous les autres champs et tous les UUID sont conservés ;
   - vérification **champ par champ** après migration, puis contrôle des
     relations ;
   - écriture du journal `migration-v3` dans `meta`, en dernier. Il contient
     les nombres avant et après, l'identifiant de la sauvegarde et les
     avertissements.
   - **À la moindre incohérence, la transaction est annulée :** la base reste
     en v2 avec ses données d'origine. La sauvegarde est conservée et une
     nouvelle tentative a lieu au démarrage suivant.
4. **Contrôle d'intégrité à chaque démarrage.** Les points vérifiés sont :
   - que chaque rue et chaque destinataire appartiennent à une tournée
     existante ;
   - qu'aucun destinataire ne référence une rue d'une autre tournée ;
   - que le journal de migration est présent.

   En cas d'anomalie, **les écritures sont bloquées** (la lecture reste
   possible) jusqu'à résolution. **Aucun orphelin n'est rattaché
   automatiquement** à une tournée : il est signalé.

Une référence de rue introuvable (rue supprimée alors qu'un destinataire
l'utilisait encore, ce que la V1 permettait) n'est **pas** une anomalie
bloquante. Elle est migrée telle quelle et signalée en avertissement dans le
journal.

## 2. Autres onglets

- **Un ancien onglet de l'application est ouvert.** L'état passe à
  `bloquee-par-autre-onglet` et la migration attend sa fermeture. Aucune
  donnée n'est touchée pendant l'attente : il faut fermer les autres onglets
  ou fenêtres de Tri Courrier.
- **Une version plus récente demande la base.** La connexion est libérée et
  l'état passe à `remplacee`. Il faut alors recharger l'application.

## 3. Ce qui n'est jamais fait automatiquement

- **Supprimer une sauvegarde :** aucune fonction de suppression n'existe dans
  `src/db/backupStore.ts`.
- **Rattacher en silence un enregistrement orphelin.**
- **Considérer `navigator.storage.persist()` comme une garantie.**
  L'application le demande, mais le navigateur peut refuser, et l'iPhone peut
  malgré tout effacer les données d'un site (manque d'espace, réglages,
  suppression de l'application). **La seule protection fiable reste l'export
  régulier vers un fichier**, conservé hors de l'appareil.

## 4. Procédure de récupération

### Avant le déploiement de la V2 (recommandé)

Sur l'iPhone, avec la version actuellement installée : **Base de données →
EXPORT JSON** et **EXPORT CSV**. Conservez ces fichiers hors du téléphone
(iCloud Drive, e-mail).

### Cas A : la migration a échoué (message « Migration annulée » ou « Sauvegarde impossible »)

Les données d'origine sont **intactes en v2** : la transaction a été annulée.

1. Fermer tous les onglets et fenêtres de Tri Courrier, puis rouvrir
   l'application : une nouvelle tentative a lieu, avec une nouvelle
   sauvegarde.
2. Si l'échec persiste, ne rien supprimer. Faire un export depuis
   l'ordinateur de développement (voir le cas C) et transmettre le message
   d'erreur.

### Cas B : anomalie d'intégrité (écritures bloquées)

Les données restent **lisibles**. Ne pas réinstaller l'application et ne pas
effacer les données du site.

1. Relever la liste des anomalies affichée (elle sera visible dans « Gérer
   les tournées » à l'étape 3).
2. Exporter les données (cas C).
3. Corriger au cas par cas, en décidant explicitement de la tournée de chaque
   enregistrement orphelin. Il n'y a jamais de correction automatique.

### Cas C : récupérer le contenu d'une sauvegarde de migration

Sur Mac, connecter l'iPhone, ouvrir Safari → Développement → [iPhone] →
Tri Courrier, puis dans la console :

```js
// 1. Lister les sauvegardes (jamais supprimées automatiquement)
const ouvrir = () => new Promise((ok, ko) => {
  const r = indexedDB.open('tri-courrier-sauvegardes');
  r.onsuccess = () => ok(r.result); r.onerror = () => ko(r.error);
});
const db = await ouvrir();
const toutes = await new Promise((ok) => {
  const r = db.transaction('sauvegardes').objectStore('sauvegardes').getAll();
  r.onsuccess = () => ok(r.result);
});
toutes.map((s) => ({ id: s.id, creeLe: s.creeLe, destinataires: s.persons.length, rues: s.rues.length }));

// 2. Télécharger la sauvegarde choisie (ici la plus ancienne) au format de récupération
const s = toutes[0];
const blob = new Blob([JSON.stringify({ format: 'tri-courrier-sauvegarde-migration', version: 1,
  sauvegardeId: s.id, creeLe: s.creeLe, versionSource: s.versionSource, empreinte: s.empreinte,
  destinataires: s.persons, rues: s.rues }, null, 2)], { type: 'application/json' });
const a = document.createElement('a'); a.href = URL.createObjectURL(blob);
a.download = 'tri-courrier-sauvegarde-migration.json'; a.click();
```

Le fichier produit est identique à celui de `sauvegardeEnJSON()`. Son champ
`destinataires` reprend le format d'export JSON V1, avec les mêmes UUID et
les mêmes champs. Le test « Procédure de récupération » de
`src/db/migrationV3.test.ts` vérifie qu'il permet de reconstruire
exactement la base d'origine.

La restauration de ce fichier dans l'application passera par l'import JSON
(étape 4) et par la restauration complète, qui fera l'objet d'une étape
dédiée avec aperçu et validation.

### Cas D : retour à la V1 publiée

Une V1 ne peut pas ouvrir une base v3 (IndexedDB refuse d'ouvrir une base
dans une version plus ancienne). Les données restent intactes. Un retour en
arrière nécessite donc une version corrective capable d'ouvrir la v3, ou une
restauration des fichiers exportés sur une installation vierge.
