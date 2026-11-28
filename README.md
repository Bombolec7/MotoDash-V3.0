# MotoDash Web (iPhone / GitHub Pages)

Version web statique et adaptée à Safari sur iPhone. Elle reprend le thème noir/rouge MotoDash et utilise directement `assets/450SR.png` pour l’indicateur d’inclinaison.

## Publication sur GitHub Pages

Copie le contenu de ce dossier à la racine du dépôt qui héberge l’ancien site, puis publie la branche/dossier choisi dans **Settings → Pages**. Le point d’entrée est `index.html`; aucun serveur applicatif ni étape de compilation n’est nécessaire.

Publie le site en HTTPS. Safari exige un contexte sécurisé et une autorisation utilisateur pour accéder à la géolocalisation et aux capteurs de mouvement. Pour l’installer sur l’écran d’accueil de l’iPhone, ouvre le site dans Safari puis choisis **Partager → Sur l’écran d’accueil**.

## Fonctionnalités

- Enregistrement d’une session GPS et capteurs, avec pause/reprise et temps de session actif.
- Historique, carte, angle, graphiques synchronisés, curseur manuel et lecture accélérée.
- Import et export de fichiers JSON compatibles avec les sessions MotoDash (`SessionRecord`).
- Stockage local IndexedDB : les données ne sont pas envoyées au dépôt GitHub ni à un serveur MotoDash.
- Parcours cartographique avec fond CARTO/© OpenStreetMap (connexion Internet requise pour les tuiles).

Les anciens JSON sans mesures horodatées restent consultables ; l’écran n’invente pas de mesures pour eux. Les sessions enregistrées dans le navigateur restent sur cet appareil et ce navigateur. Utilise **Exporter** pour en garder une copie ou la transférer.

## Structure

- `index.html` — interface et vues
- `styles.css` — thème et mise en page responsive
- `app.js` — sessions, capteurs, carte, import/export et graphiques
- `assets/450SR.png` — silhouette d’origine, copiée sans retouche
- `assets/motodash-icon.png` — icône de l’application web
- `manifest.webmanifest` — métadonnées d’installation

## Limitations navigateur

La demande d’accès aux capteurs dépend de la version d’iOS et des autorisations Safari. L’angle et les accélérations sont fournis par les capteurs du téléphone et leur orientation de montage ; calibre l’angle avant de rouler. L’interface web ne peut pas garantir exactement les mêmes fréquences ou la même calibration que l’application Android.
