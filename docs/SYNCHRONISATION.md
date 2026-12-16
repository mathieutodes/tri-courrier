# Synchronisation Supabase : architecture (inscription des téléphones et ADMIN)

Statut : **préparé et testé localement, non connecté**. Aucun projet Supabase
n'existe et aucune donnée réelle n'est envoyée. La mise en service attend la
validation de l'employeur.

## 1. Principes

- **Facteurs : rien à saisir.** Pas de compte, pas d'identifiant, pas de mot
  de passe. Chaque téléphone est inscrit une seule fois par l'administrateur.
- **Une base centrale, une tournée par téléphone de facteur.** Chaque
  téléphone est affecté à UNE tournée, seule accessible ; une session ADMIN
  valide accède à toutes (la tournée active y reste une préférence locale).
- **Interface facteur minimale :** recherche dans sa tournée, ajout et
  modification des destinataires (remarques, réexpéditions).
- **Page ADMIN** (bouton discret de l'accueil, mot de passe, session de 12 h) :
  destinataires (dont suppressions), import xlsx/CSV/JSON, export, tournées,
  rues, sauvegardes et restaurations, téléphones, alertes, anomalies, outil de
  migration.
- **Hors connexion d'abord.** L'application lit et écrit toujours dans son
  IndexedDB locale. La synchronisation est un rapprochement en arrière-plan,
  jamais une condition pour travailler.

## 2. Inscription des téléphones et session administrateur

| Élément | Mise en œuvre |
|---|---|
| Identité technique du téléphone | Session **anonyme** Supabase (« Anonymous sign-ins »), créée automatiquement : invisible, sans e-mail ni nom |
| Inscription d'un téléphone | **Lien individuel** créé dans ADMIN › Téléphones (`public.admin_creer_invitation`) : **usage unique**, valable **15 minutes**. Le jeton n'est renvoyé qu'une fois ; seul son **hachage SHA-256** est conservé. Ouvrir le lien (`#/inscription/<jeton>`) ne le consomme **jamais** : l'inscription (`public.inscrire_appareil_tournee`, avec le choix de la tournée) n'a lieu qu'après validation explicite, de préférence dans l'application installée (lien collé, ou proposé automatiquement sur Android). ADMIN suit CETTE invitation par l'empreinte de son jeton (`public.admin_invitation_utilisee`). Sans réseau, le lien validé est gardé et l'inscription se fait au retour de la connexion |
| QR code | Non affiché : il faudrait une dépendance supplémentaire, non validée. Le lien peut être copié ou partagé (feuille de partage du téléphone) |
| Mot de passe administrateur | **Aucune longueur minimale** (choix validé ; non vide, 200 caractères au plus), défini uniquement dans l'éditeur SQL (`tri.definir_mot_de_passe_admin`), stocké en **bcrypt** (coût 12), vérifié par le serveur. Le changer ferme toutes les sessions administrateur. La limitation des tentatives est alors la principale protection : un mot de passe plus long reste conseillé |
| Session administrateur | **12 heures** (`duree_session_admin`), liée au téléphone. Bouton « Se déconnecter » dans ADMIN |
| Premier appareil administrateur | Ouvrir la session ADMIN avec le mot de passe **inscrit** le téléphone (aucun lien nécessaire) : voir la procédure ci-dessous |
| Limitation des tentatives | Mot de passe : 5 échecs par téléphone en 15 min, 20 au total en 1 h. Liens : 5 échecs par téléphone en 15 min, 100 au total en 1 h. Un vrai lien/mot de passe est refusé pendant le blocage |
| Retrait d'accès | ADMIN › Téléphones : retirer un téléphone, ou tous les autres d'un coup. Effet immédiat côté serveur |
| Inactivité | Un téléphone qui n'a pas contacté le serveur depuis 90 jours perd son inscription (nouveau lien nécessaire) |
| Alerte d'activité | Un téléphone **non administrateur** qui dépasse 200 modifications acceptées en une heure environ apparaît dans ADMIN › Téléphones. **Jamais bloquant** (seuil réglable) |
| Secrets | Seules l'URL et la clé « anon » (publiques par conception) sont dans l'application. Aucune clé `service_role`, aucun mot de passe dans le code source |

**Procédure d'initialisation du premier appareil administrateur**

1. Dans l'éditeur SQL Supabase (accès réservé au propriétaire du projet) :
   `select tri.definir_mot_de_passe_admin('…mot de passe choisi…');`
   Le mot de passe est choisi hors de l'application et n'est jamais transmis
   par message.
2. Sur le téléphone de l'administrateur : ouvrir l'application, bouton
   **ADMIN**, saisir le mot de passe (réseau requis). Le téléphone est inscrit
   et la session ouverte pour 12 h.
3. ADMIN › Téléphones : créer un lien par téléphone de facteur et l'ouvrir sur
   ce téléphone (en main propre de préférence). Un lien intercepté ne sert
   qu'une fois et expire en 15 min ; un téléphone inconnu se retire en un geste.

Tant qu'aucun mot de passe n'est défini, **aucune** session administrateur
n'est possible (`mot-de-passe-non-configure`).

**Mode local (aucun serveur)** : la page ADMIN est protégée par un mot de passe
**local** (non vide, sans longueur minimale), créé à la première ouverture sans modifier
aucune donnée. Seul un hachage salé et itéré (SHA-256 ×20 000) est conservé
dans le stockage du navigateur ; session de 12 h. **Ce n'est pas une sécurité
serveur** : c'est une protection d'affichage contre l'ouverture par mégarde.
En cas d'oubli, supprimer la clé `tri-courrier.admin-local.v1` du stockage
local du site (outils de développement de Safari/Chrome) permet d'en créer un
nouveau : aucune donnée n'est touchée.

## 3. Serveur (`supabase/migrations/0001_tri_courrier.sql`)

- **Refus par défaut :**
  - toutes les tables sont dans le schéma privé `tri`, non exposé par l'API ;
  - RLS est activé sans aucune règle, et aucun droit n'est accordé ;
  - les seules entrées sont les fonctions `public.*`, réservées au rôle
    `authenticated`, qui vérifient l'inscription (et, pour l'administration,
    la session ADMIN) **à chaque appel** ;
  - l'exécution accordée par défaut à `anon` est retirée.
- **Permissions imposées par le serveur, opération par opération :**
  - facteurs : lecture, création et modification des destinataires de LEUR
    tournée seulement (voir « Affectation ») ;
  - réservé à une session ADMIN valide : **toute suppression** (même d'une
    seule fiche), création/modification des **tournées** et des **rues**,
    corbeille, restauration, autorisation de suppression massive, liens
    d'inscription, liste et retrait des téléphones, alertes ;
  - le contrôle a lieu **au moment de l'application**, donc aussi pour une
    opération préparée **hors connexion** : une suppression saisie pendant une
    session ADMIN expirée depuis est refusée (`admin-requis`). Le refus est
    noté dans `tri.conflits` mais n'est pas définitif : renvoyée depuis une
    session valide, l'opération s'applique ;
  - sur le téléphone, une opération refusée pour ce motif **rétablit** la
    version du serveur (rien ne disparaît) et l'anomalie est consultable.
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
    demandé après confirmation par l'administrateur (seul autorisé à supprimer).
- **Cloisonnement imposé par la base :** une clé étrangère composée
  `(rue_id, tournee_id)` interdit les relations entre tournées. Un
  destinataire ne peut pas changer de tournée. Les noms de tournée sont
  uniques (casse et accents ignorés).
- **Minimisation :** une fiche supprimée n'est transmise que par son
  identifiant, sa tournée et sa version.

**Administration** (éditeur SQL Supabase, aucune interface dans l'application) :

```sql
select tri.definir_mot_de_passe_admin('mot de passe choisi');
update tri.config set duree_session_admin = '12 hours';
update tri.config set duree_invitation = '15 minutes';
update tri.config set seuil_alerte_modifications = 200;  -- alerte, jamais bloquante
update tri.config set corbeille_jours = 30;           -- durée de la corbeille
update tri.config set seuil_suppressions = 20, seuil_pourcentage = 10;
update tri.config set duree_inactivite_max = '90 days';
```

### Affectation des téléphones (migration 0006)

- `tri.appareils.tournee_id` et `tri.perimetre()` décident seuls de l'accès :
  `tout` (session ADMIN), l'identifiant de la tournée, ou `aucun`. Un
  identifiant envoyé par le téléphone n'est jamais cru : c'est la tournée
  **réelle** de chaque fiche qui est contrôlée, en lecture comme en écriture.
- **Inscription :** `tournees_pour_inscription` (identifiants et noms, sans
  consommer l'invitation), puis `inscrire_appareil_tournee` (atomique).
- **Téléphone déjà inscrit sans tournée, ou tournée supprimée :** aucune
  donnée ; `tournees_a_choisir` / `choisir_tournee`, une seule fois. Ensuite,
  seul `admin_affecter_tournee` peut changer l'affectation.
- **Changement de périmètre** (`changements_depuis_v3`) : le téléphone met de
  côté ses saisies non envoyées, oublie la base de comparaison des tournées
  retirées, puis les efface localement. Ce retrait n'est jamais envoyé comme
  une suppression ; il est repris après un arrêt brutal (`aPurger`).
- **Saisies mises de côté :** celles d'un facteur sont refusées par le serveur
  et conservées dans les anomalies ADMIN (bouton « Appliquer », 30 jours côté
  serveur) ; celles d'une session ADMIN expirée attendent la suivante sur le
  téléphone.
- **Anciennes versions de l'application :** même isolation côté serveur. Sans
  tournée, elles reçoivent `tournee-requise` (erreur sans verrouillage) et
  gardent leurs modifications jusqu'à leur mise à jour ; leur ancien cache
  n'est nettoyé qu'après cette mise à jour.
- **Limites :** un téléphone hors connexion garde ses données jusqu'à sa
  prochaine synchronisation. Les copies de sécurité locales et les tournées
  jamais envoyées ne sont pas effacées (accessibles seulement par ADMIN).

### Rôle ROULEUR (migration 0016)

- **Trois rôles**, décidés par le serveur : FACTEUR (une tournée, inchangé),
  ROULEUR (toutes les tournées existantes et futures, **droits d'un facteur**)
  et ADMIN (session par mot de passe, inchangée). Le rouleur a son propre
  périmètre `rouleur`, jamais `tout` : toutes les fonctions ADMIN le refusent
  (`admin-requis`) et ses suppressions, tournées et renommages de rue sont
  refusés comme pour un facteur.
- **Écritures :** toute tournée existante et non supprimée
  (`tri.dans_perimetre`) ; tournée en corbeille ou inconnue :
  `tournee-non-autorisee`, saisie conservée pour l'ADMIN.
- **Inscription :** ADMIN › Téléphones, type d'accès FACTEUR ou ROULEUR
  (`admin_creer_invitation_role`). Même lien, même QR code, même usage unique
  et même durée. Le rôle vient de l'invitation (`tri.invitations.role`), jamais
  du téléphone ; un rouleur n'a aucune tournée à choisir.
- **Changement de rôle** (`admin_definir_role`, ADMIN seul, confirmé) : nom et
  inscription conservés, aucune réinstallation, effet immédiat côté serveur,
  appliqué par le téléphone à sa synchronisation suivante. Rouleur → facteur :
  tournée obligatoire ; les saisies non envoyées pour les autres tournées sont
  refusées par le serveur et rangées dans les anomalies ADMIN (rien n'est
  appliqué ni perdu), puis ces tournées quittent le téléphone.
- **Téléphone :** sélecteur de tournée de l'accueil, mention « MODE ROULEUR »,
  dernière tournée mémorisée. La tournée active fixe le périmètre de toutes
  les fonctions (recherche, base, vérification, plans, ajout rapide, exports,
  nouvelles fiches).
- **Hors connexion et premier téléchargement :** toutes les tournées sont
  reçues comme pour l'ADMIN (pages de 500 lignes). Une tournée n'est déclarée
  téléchargée qu'après une lecture complète (`tourneesTelechargees`) : avant,
  l'application affiche « pas encore téléchargée » (jamais « aucun
  destinataire ») et n'exporte rien.
- **Migration additive :** deux colonnes `role` (défaut `facteur`) : tous les
  téléphones et invitations existants gardent leurs droits ; aucune donnée de
  tournée lue ni modifiée. Les versions 1 et 2 de l'application lisent tout ;
  la version 3 reçoit `mise-a-jour-requise` (rien n'est effacé).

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
- **Première liaison :** les tournées déjà présentes sur le téléphone ne sont
  **jamais** envoyées ni fusionnées automatiquement. Seul l'administrateur peut
  les envoyer, avec l'outil de migration. Une tournée jamais envoyée et
  **vide** (ex. « Tournée principale » créée à l'installation) est simplement
  masquée dès qu'une tournée commune existe ; elle n'est pas supprimée. Un
  téléphone vierge ne supprime jamais rien.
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
  - Mot de passe administrateur de test (fictif) : `admin-fictif-2027-tri-courrier`.
  - Base simulée : `idb://tri-courrier-serveur-simule-v2` (l'ancienne base du
    modèle « code commun » est laissée intacte).
  - Un seul appareil : rien n'est réellement partagé.
  - Jamais inclus dans la version publiée (vérifié sur `dist/`).

**Écrans :**
- **Accueil (facteurs) :** recherche, sélecteur de tournée, bouton **+**
  (ajout), indicateur discret de synchronisation et bouton **ADMIN** discret.
  Fiche facteur : `#/fiche/nouvelle` et `#/fiche/<id>` (« APPORTER UNE
  PRÉCISION »). Aucune suppression côté facteur.
- **Téléphone non inscrit ou retiré, sans donnée propre :** simple
  explication (demander un lien), aucune saisie demandée.
- **Indicateur discret** de synchronisation : synchronisé, en cours, hors
  connexion, en attente, erreur, conflit, téléphone non inscrit, confirmation
  requise. Un appui ouvre le détail (dernière synchronisation, modifications en
  attente, synchronisation manuelle, accès aux anomalies dans ADMIN).
- **ADMIN** (`#/admin`, mot de passe) : bandeau de session (fin, « Se
  déconnecter ») ; destinataires (recherche, filtre, modification, suppression
  individuelle et collective) ; tournées (création, renommage, suppression
  sécurisée) ; rues ; import **xlsx**, CSV, JSON avec choix de la tournée ;
  exports ; sauvegarde et restauration ; Téléphones et alertes ; Anomalies ;
  **Envoyer au serveur les données de ce téléphone**.
- **Outil de migration** (ADMIN, exceptionnel) : choix, aperçu (comptes,
  références de rue invalides, conflits de nom à renommer), copie de sécurité
  locale vérifiée, confirmation explicite, puis envoi. Les anciens
  identifiants non conformes sont ré-identifiés atomiquement.
- **Anomalies :**
  - suppressions massives : confirmer, ou annuler en rétablissant les fiches ;
  - noms de tournée déjà utilisés : renommer, réessayer ;
  - références de rue invalides : retirer la rue ;
  - refus du serveur (dont « réservé à l'administrateur ») : réessayer ;
  - conflits : valeur retenue et valeur écartée, possibilité de rétablir la
    valeur écartée ;
  - fiches supprimées ailleurs : les recréer ;
  - historique consultable.

**Import Excel :** bibliothèque `read-excel-file` (chargée seulement au moment
d'un import). Première feuille, première ligne = en-têtes (mêmes noms que le
CSV, accents et majuscules tolérés). Dates converties en `AAAA-MM-JJ`, cases
VRAI en « oui », puis **même validation** que le CSV (aperçu, doublons,
numéros de ligne réels de la feuille). Les anciens `.xls` sont refusés avec
explication.

## 6. Verrouillage, hors connexion et perte de téléphone

- **Travail quotidien :** jamais dépendant du serveur. Les données
  téléchargées restent utilisables hors connexion sans limite de durée.
- **Retrait d'accès** (téléphone retiré dans ADMIN, ou inactif plus de
  90 jours) :
  - dès que le serveur le signale, les tournées **communes** sont
    **verrouillées** (masquées), et ce verrouillage est mémorisé : il persiste
    au redémarrage, même hors connexion ;
  - les données propres au téléphone (jamais envoyées) restent utilisables ;
  - aucune donnée ni modification en attente n'est supprimée : tout est envoyé
    après réinscription par un nouveau lien.
- **Simple absence de réseau :** **jamais** de verrouillage.
- **Limites de la protection locale sur iPhone :**
  - un téléphone **qui reste hors connexion** après une révocation ne peut pas
    l'apprendre : ses données communes restent visibles jusqu'à sa prochaine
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
  automatique court sur chaque téléphone ; retirer l'accès du téléphone dans
  ADMIN dès sa perte.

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
  - Accès : sans authentification, rôle `anon`, session non inscrite, accès
    direct aux tables et fonctions internes.
  - Inscription : lien à usage unique, expiration, hachage seul, limitation
    des tentatives, retrait d'un téléphone ou de tous, inactivité.
  - Session ADMIN : premier appareil, 12 h, mot de passe court accepté, en
    bcrypt, tentatives limitées, déconnexion et expiration.
  - Permissions par opération : facteur autorisé sur les destinataires,
    refusé (`admin-requis`) pour suppressions, tournées et rues, y compris
    pour une opération préparée hors connexion pendant une session expirée.
  - Alerte d'activité non bloquante.
  - Règles serveur : métadonnées, curseur, fusion, réexpédition atomique,
    cloisonnement, suppressions logiques, corbeille et pierres tombales,
    garde-fou (y compris cumulé), idempotence.
- `moteur.scenarios.test.ts` : **plusieurs téléphones** face au vrai SQL.
  Modifications simultanées, conflits, saisie pendant une synchronisation,
  pertes de réseau, réponses perdues, redémarrages et arrêts brutaux,
  suppressions concurrentes, suppressions massives (y compris cumulées),
  téléphone vierge, première liaison, cloisonnement, import de 600 fiches,
  téléphone retiré puis réinscrit, téléphone de facteur (suppression hors
  connexion refusée et fiche rétablie).
- `adaptateursIndexedDB.test.ts` : bout en bout avec la vraie base IndexedDB
  de l'application.
- `planificateur.test.ts` : déclencheurs automatiques.
