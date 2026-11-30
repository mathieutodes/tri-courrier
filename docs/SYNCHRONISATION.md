# Synchronisation Supabase : architecture (accès commun)

Statut : **préparé et testé localement, non connecté**. Aucun projet Supabase
n'existe et aucune donnée réelle n'est envoyée. La mise en service attend la
validation de l'employeur.

## 1. Principes

- **Une seule application, identique pour tous.** Pas de compte individuel,
  pas de profil, pas d'inscription, pas de gestion d'utilisateurs.
- **Une base centrale** contenant toutes les tournées. Tout facteur autorisé
  peut lire et modifier toutes les tournées. La tournée active reste une
  préférence locale à chaque téléphone.
- **Hors connexion d'abord.** L'application lit et écrit toujours dans son
  IndexedDB locale. La synchronisation est un rapprochement en arrière-plan,
  jamais une condition pour travailler.

## 2. Accès commun

| Élément | Mise en œuvre |
|---|---|
| Identité technique du téléphone | Session **anonyme** Supabase (« Anonymous sign-ins »), créée automatiquement : invisible, sans e-mail ni nom |
| Autorisation | **Code commun** saisi une fois (`public.valider_code`), vérifié côté serveur contre un **hachage bcrypt** (le code n'est jamais stocké en clair) |
| Session mémorisée | Jeton de rafraîchissement Supabase conservé par le téléphone : le code n'est pas redemandé chaque jour |
| Limitation des tentatives | 5 échecs par téléphone en 15 min ; 100 échecs au total en 1 h (verrouillage temporaire). À compléter par la limite de création de sessions anonymes de Supabase et, si besoin, un CAPTCHA Cloudflare Turnstile (gratuit) |
| Renouvellement | `select tri.definir_code('…');` dans l'éditeur SQL Supabase : **tous** les téléphones sont révoqués immédiatement |
| Inactivité | Un téléphone qui n'a pas contacté le serveur depuis 90 jours (`duree_inactivite_max`) perd son autorisation |
| Secrets | Seules l'URL et la clé « anon » (publiques par conception) sont dans l'application. Aucune clé `service_role`, aucun code d'accès dans le code source |

**Limites acceptées :** il n'est pas possible de révoquer un seul facteur
(il faut changer le code pour tous), ni d'attribuer une modification à une
personne. Un attaquant qui épuise volontairement les tentatives peut bloquer
temporairement **l'ajout de nouveaux téléphones**. Les téléphones déjà
autorisés ne sont pas affectés.

## 3. Serveur (`supabase/migrations/0001_tri_courrier.sql`)

- **Refus par défaut :**
  - toutes les tables sont dans le schéma privé `tri`, non exposé par l'API ;
  - RLS est activé sans aucune règle, et aucun droit n'est accordé ;
  - les seules entrées sont 8 fonctions `public.*`, réservées au rôle
    `authenticated`, qui vérifient l'autorisation **à chaque appel** ;
  - l'exécution accordée par défaut à `anon` est retirée.
- **Métadonnées serveur :** `version`, `seq`, `cree_le` et `modifie_le` sont
  fixés par des déclencheurs ; les valeurs envoyées par un client sont ignorées.
- **Curseur fiable :** la séquence serveur `seq`. Les écritures sont
  sérialisées par un verrou, donc les numéros sont validés dans l'ordre, sans
  dépendre de l'horloge des téléphones.
- **Idempotence :** chaque opération porte un `op_id`. Un renvoi retourne le
  résultat déjà obtenu, sans rien réappliquer.
- **Fusion par groupes de champs atomiques :**
  - `adresse` : adresse, numéro, rue ;
  - `localisation` : colonne, panneau, logement ;
  - `reexpedition` : indicateur et deux dates ;
  - `nom`, `prenom` et `remarque`, chacun seul.

  Des groupes différents sont fusionnés. Pour un même groupe, **la dernière
  modification reçue par le serveur gagne** et la valeur écartée est conservée
  dans `tri.conflits`.
- **Suppressions logiques :**
  - la suppression gagne sur une modification simultanée, dont les valeurs
    sont conservées dans l'historique ;
  - une fiche supprimée ne peut être ni modifiée ni recréée ;
  - la corbeille dure 30 jours (configurable) ; ensuite, une « pierre
    tombale » (identifiant seul) empêche toute réapparition, même depuis un
    téléphone resté longtemps hors connexion ;
  - une tournée supprimée l'est en cascade et peut être restaurée en bloc.
- **Garde-fou anti-suppression massive :**
  - seuil à partir de 20 suppressions, ou 10 % d'une tournée (règle des 10 %
    appliquée à partir de 5 suppressions) ;
  - **cumul** sur 24 h, sur tous les lots et tous les téléphones ;
  - au-delà, il faut un jeton d'autorisation à usage unique, valable 10 min,
    demandé après confirmation par l'utilisateur.
- **Cloisonnement imposé par la base :** une clé étrangère composée
  `(rue_id, tournee_id)` interdit les relations entre tournées. Un
  destinataire ne peut pas changer de tournée. Les noms de tournée sont
  uniques (casse et accents ignorés).
- **Minimisation :** une fiche supprimée n'est transmise que par son
  identifiant, sa tournée et sa version.

**Administration** (éditeur SQL Supabase, aucune interface dans l'application) :

```sql
select tri.definir_code('nouveau code commun (12 caractères minimum)');
update tri.config set corbeille_jours = 30;           -- durée de la corbeille
update tri.config set seuil_suppressions = 20, seuil_pourcentage = 10;
update tri.config set duree_inactivite_max = '90 days';
```

## 4. Moteur de synchronisation (`src/sync`)

- **Détection automatique :** comparaison de la base locale avec la dernière
  version connue du serveur. Aucune écriture de l'application n'a besoin de
  prévenir le moteur.
- **Opérations persistantes :** le lot est enregistré **avant** l'envoi. Après
  un arrêt brutal ou une réponse perdue, il est renvoyé à l'identique.
- **Ordre des écritures :** d'abord les données, ensuite l'état. Rejouer une
  étape interrompue ne perd et n'écrase rien.
- **Aucun écrasement silencieux :**
  - une fiche modifiée localement et non envoyée n'est jamais remplacée par
    une réception ; le serveur fusionne à l'envoi ;
  - une saisie faite **pendant** une synchronisation est conservée, puis
    envoyée ;
  - un refus du serveur garde la saisie locale, la note dans l'historique et
    ne la renvoie pas en boucle.
- **Première liaison :** les tournées déjà présentes sur le téléphone restent
  **locales**. Rien n'est envoyé ni fusionné automatiquement. Un téléphone
  vierge ne supprime jamais rien.
- **Suppressions massives :**
  - à l'envoi, confirmation exigée, puis copie de sécurité locale avant envoi ;
  - à la réception, copie de sécurité locale vérifiée **avant** application.
- **États :** non relié, en cours, synchronisé, en attente, hors connexion,
  erreur, conflit, accès requis, confirmation requise.
- **Déclencheurs :** démarrage, retour au premier plan, retour du réseau,
  1,5 s après une modification, toutes les 60 s quand l'application est
  visible. Il n'y a pas de dépendance à une tâche de fond, que Safari iOS
  suspend.

## 5. Intégration dans l'application

**Modes** (`src/sync/configuration.ts`) :
- **local** (par défaut, aucune variable) : rien ne démarre, l'application est
  strictement identique à la version sans synchronisation.
- **supabase** : `VITE_SUPABASE_URL` (https) et `VITE_SUPABASE_ANON_KEY` fournies
  au build (variables GitHub Actions, déjà prévues dans `deploy.yml` sur la
  branche de sauvegarde). Le client est dans `src/sync/supabase.ts` : appels
  `fetch` directs, sans dépendance.
- **simule** (développement uniquement) : `VITE_SYNC_MODE=simule npm run dev`.
  - Serveur simulé dans le navigateur (vrai schéma SQL, PGlite), persistant.
  - Code commun de test : `code-commun-fictif-2027`.
  - Un seul appareil : rien n'est réellement partagé.
  - Jamais inclus dans la version publiée (vérifié sur `dist/`).

**Écrans :**
- **Accès commun :** titre, champ du code, VALIDER. Aucun nom, aucun e-mail.
  Le lien « Continuer sans synchronisation » donne accès aux tournées locales
  du téléphone.
- **Indicateur discret** sur l'accueil, à gauche du bouton Base de données.
  Il distingue synchronisé, en cours, hors connexion, en attente, erreur,
  conflit, accès requis et confirmation requise. Un appui ouvre le détail
  (date de dernière synchronisation, synchronisation manuelle, code,
  anomalies, partage).
- **Gérer les tournées :** badges « PARTAGÉE » / « LOCALE » et section
  Synchronisation.
- **Partager des tournées :**
  - choix explicite, puis aperçu (comptes, références de rue invalides,
    conflits de nom à renommer) ;
  - copie de sécurité locale vérifiée, puis envoi ;
  - les anciens identifiants non conformes sont ré-identifiés atomiquement,
    relations comprises.
- **Anomalies :**
  - suppressions massives : confirmer, ou annuler en rétablissant les fiches ;
  - noms de tournée déjà utilisés : renommer, réessayer ;
  - références de rue invalides : retirer la rue ;
  - refus du serveur : réessayer ;
  - conflits : valeur retenue et valeur écartée, possibilité de rétablir la
    valeur écartée ;
  - fiches supprimées ailleurs : les recréer ;
  - historique consultable.

## 6. Verrouillage, hors connexion et perte de téléphone

- **Travail quotidien :** jamais dépendant du serveur. Les données
  téléchargées restent utilisables hors connexion sans limite de durée.
- **Révocation** (code renouvelé, session expirée ou appareil inactif plus de
  90 jours) :
  - dès que le serveur la signale, les tournées **partagées** sont
    **verrouillées** (masquées), et ce verrouillage est mémorisé : il persiste
    au redémarrage, même hors connexion ;
  - les tournées locales restent utilisables ;
  - aucune donnée ni modification en attente n'est supprimée : tout est envoyé
    après saisie du nouveau code.
- **Simple absence de réseau :** **jamais** de verrouillage.
- **Limites de la protection locale sur iPhone :**
  - un téléphone **qui reste hors connexion** après une révocation ne peut pas
    l'apprendre : ses données partagées restent visibles jusqu'à sa prochaine
    connexion au serveur ;
  - les données sont stockées en clair dans le stockage du navigateur (non
    chiffrées par l'application). Elles sont protégées uniquement par le code
    de déverrouillage de l'iPhone, qui active le chiffrement matériel de
    l'appareil ;
  - le verrouillage **masque** les données dans l'application ; il ne les
    efface pas, conformément à la règle « aucune suppression ». Une personne
    disposant du téléphone déverrouillé et d'outils de développement pourrait
    les lire ;
  - aucun effacement à distance n'est possible sans gestion de flotte (MDM).
- **Recommandé :** code de déverrouillage, Face ID et verrouillage
  automatique court sur chaque téléphone ; renouveler le code commun dès la
  perte d'un téléphone.

## 7. Hébergement à 0 €

- **Supabase gratuit :** région UE (Francfort ou Paris), 500 Mo de base
  (largement suffisant), 5 Go de trafic par mois.
- **Mise en pause après 1 semaine d'inactivité :** l'application continue de
  fonctionner hors connexion, et la synchronisation reprend après
  réactivation manuelle dans la console.
- **Pas de sauvegarde serveur** dans l'offre gratuite : les sauvegardes
  complètes de l'application (et les copies locales) restent la protection.
- **Anonymous sign-ins** et **pg_cron** sont disponibles dans l'offre gratuite.
- **GitHub Pages** est conservé pour l'application.
- **Données réelles : aucune avant la validation de l'employeur (RGPD).**

## 8. Tests (`src/sync`)

- `serveur.sql.test.ts` : le **vrai SQL** dans PostgreSQL en mémoire (PGlite).
  - Accès : sans authentification, rôle `anon`, session non autorisée, code
    invalide, limitation des tentatives, révocation par renouvellement du code,
    expiration pour inactivité, accès direct aux tables.
  - Règles serveur : métadonnées, curseur, fusion, réexpédition atomique,
    cloisonnement, suppressions logiques, corbeille et pierres tombales,
    garde-fou (y compris cumulé), idempotence.
- `moteur.scenarios.test.ts` : **plusieurs téléphones** face au vrai SQL.
  Modifications simultanées, conflits, saisie pendant une synchronisation,
  pertes de réseau, réponses perdues, redémarrages et arrêts brutaux,
  suppressions concurrentes, suppressions massives (y compris cumulées),
  téléphone vierge, première liaison, cloisonnement, import de 600 fiches,
  code renouvelé.
- `adaptateursIndexedDB.test.ts` : bout en bout avec la vraie base IndexedDB
  de l'application.
- `planificateur.test.ts` : déclencheurs automatiques.
