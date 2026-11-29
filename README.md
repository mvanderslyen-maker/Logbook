# Carnet de vol (PWA Android)

Carnet de vol pilote au format EASA, installable sur Android depuis Chrome, qui fonctionne hors ligne.
Les données restent sur le téléphone (IndexedDB). Le code ne contient aucune donnée personnelle.

## Fonctions
- **Import de l'ancien carnet** : CSV ou Excel exporté depuis Numbers. Les colonnes sont détectées automatiquement, y compris les changements de mise en page au fil des années. La fonction PIC ou F/O est déduite de la liste d'équipage, et les séances SIM sont reconnues.
- **Import du roster PDF** (« Personal Crew Schedule Report ») : vols, heures prévues, duties, standby et équipage.
- **Cases Décollage / Atterrissage** pour chaque vol, classées automatiquement en jour ou en nuit.
- **Heures de nuit** calculées selon la définition EASA (soleil à plus de 6° sous l'horizon), le long de la route orthodromique. On peut les corriger à la main.
- **Heures sur 28 / 90 / 365 jours** ou sur une durée libre, avec les limites ORO.FTL.210 et l'expérience récente sur 90 jours.
- **Prochain duty** : heure de présentation en UTC, en heure de la base et en heure locale.
- **Carnet au format EASA** (AMC1 FCL.050), avec les reports de page. Impression ou PDF en A4 paysage.
- **Totaux par type d'avion**, liste des immatriculations volées, recherche par pilote, totaux par année.
- **Sauvegarde et restauration** en JSON, export Excel et CSV. Saisie des heures antérieures à reporter.

## Installation sur le téléphone
1. Publier le dossier avec GitHub Pages : Settings › Pages › Deploy from branch, puis choisir la branche et `/ (root)`.
2. Ouvrir l'adresse dans Chrome sur Android, puis menu ⋮ › **Ajouter à l'écran d'accueil**.

## Tests
```
node tests/legacy.test.mjs <carnet.csv>
node tests/roster.test.mjs <roster.pdf>   # nécessite pdfjs-dist installé
```
