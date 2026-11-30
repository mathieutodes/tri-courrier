# Identité visuelle de Tri Courrier

## Palette (variables CSS, `src/styles.css`, bloc `:root`)

Identité claire inspirée d'iOS (base : design d'avant la refonte sombre).

| Rôle | Variable | Valeur |
|---|---|---|
| Fond principal | `--c-fond` | `#F2F2F7` |
| Cartes et champs | `--c-carte` | `#FFFFFF` |
| Accent La Poste | `--c-jaune` | `#FFD500` |
| Texte principal | `--c-texte` | `#1C1C1E` |
| Texte secondaire | `--c-texte-2` | `#636366` |
| Placeholders | `--text-tertiary` | `#6E6E73` |
| Réexpédition, erreurs, destructif | `--c-rouge` | `#D70015` |

Règles de contraste :
- le jaune est utilisé **en remplissage uniquement**, avec texte et
  pictogrammes **noirs** : aucun texte jaune sur blanc, aucun texte blanc sur
  jaune ;
- liens et éléments interactifs sur fond clair : texte foncé (liens soulignés
  discrètement) ;
- champs et boutons secondaires : fond blanc, bordure grise nette ; focus :
  bordure foncée et halo jaune.

PANNEAU / COLONNE / LOGEMENT : carte et pastilles jaunes, chiffres noirs.
Réexpédition : rouge sur fond rouge très pâle.

Liquid Glass discret : verre blanc translucide et flou sur les éléments peu
nombreux (sélecteur, boutons d'en-tête, recherche, cartes du résultat,
dialogues), bordures lumineuses fines, ombres douces, capsules, transitions
courtes. Alternative opaque si le flou n'est pas pris en charge ou si
« Réduire la transparence » est actif ; animations coupées si « Réduire les
animations ». Aucune police externe.

## Marque et icônes

**Par défaut : pictogramme neutre et original** (enveloppe noire sur fond
jaune), utilisable sans autorisation :
- accueil : `public/marque/logo-neutre.svg` (chemin dans `src/marque.ts`) ;
- icônes PWA : `public/apple-touch-icon.png` (180), `icon-192.png`,
  `icon-512.png`, `icon-512-maskable.png`, `favicon.svg`, générées par
  `python3 scripts/generer-icones-neutres.py public`.

**Logo officiel de La Poste (essais privés, si l'utilisation est autorisée)** :
l'application ne le contient pas. Pour l'essayer :
1. Obtenir la ressource graphique **officielle** (PNG, fond transparent ou
   jaune) et l'autorisation d'utilisation.
2. La déposer, **sans la retoucher**, dans `public/marque/` (par ex.
   `logo-officiel.png`) et remplacer le chemin `LOGO_ACCUEIL` dans
   `src/marque.ts`. Le logo est affiché en `contain` sur la tuile jaune :
   proportions conservées, jamais déformé.
3. Icônes : `sh scripts/generer-icones.sh public/marque/logo-officiel.png`
   (redimensionnement proportionnel et centrage sur fond jaune, outil `sips`
   de macOS ; marge de sécurité plus large pour l'icône maskable).
4. Sans autorisation : ne rien changer, le pictogramme neutre reste en place.

## Mise à jour sur les iPhone déjà équipés

- Les fichiers d'icônes gardent **les mêmes noms** ; le service worker
  (`autoUpdate`) se met à jour seul et supprime ses anciens caches.
- Les **données** (IndexedDB) ne sont jamais touchées par une mise à jour du
  service worker, des icônes ou du manifeste.
- **Important :** ne pas supprimer l'application de l'écran d'accueil pour
  « rafraîchir » son icône. Sur iPhone, supprimer une application web
  installée peut effacer ses données locales. iOS peut conserver l'ancienne
  icône de l'écran d'accueil : c'est sans conséquence. Si vous voulez quand
  même réinstaller, faites d'abord une **sauvegarde complète** (ADMIN ›
  Sauvegarde et restauration).

## Mot de passe ADMIN d'essai (développement uniquement)

Fichier `.env.local` à la racine (ignoré par Git) :

```
TRI_MDP_ADMIN_ESSAI=votre-mot-de-passe-d-essai
```

Lu uniquement par le serveur de développement (`npm run dev`) : mode simulé
(hachage posé dans le serveur simulé) et mode local (mot de passe local
redéfini au démarrage). Chaîne vide dans le build de production et les
tests. Pour le vrai serveur Supabase, le même mot de passe se configure avec
`tri.definir_mot_de_passe_admin` (aucune longueur minimale, bcrypt) ; un test
SQL le vérifie à partir de `.env.local`, sans l'écrire dans le code. Redémarrer le serveur de
développement après modification du fichier.
