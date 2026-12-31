# Graphe de l'influence des philosophes

Cartographie interactive et générateur open-source des réseaux d'influence entre philosophes, librement inspiré des travaux de Simon Raper (*[Graphing the History of Philosophy](https://www.coppelia.io/graphing-the-history-of-philosophy)*, Coppelia, 2012), entièrement automatisé via **Wikidata (SPARQL)** et francisé.

---

## Fonctionnalités

- **Trois corpus pré-calculés et commutables en un clic** :
  1. **Version Française (Wikipédia FR)** : tous les philosophes disposant d'un article encyclopédique en français et leurs filiations intellectuelles.
  2. **Toutes langues confondues (Wikidata mondial)** : l'intégralité des philosophes connectés sur Wikidata à travers toutes les éditions linguistiques de Wikipédia dans le monde.
  3. **Sphère Francophone** : focus dédié aux relations d'influence au sein des philosophes d'expression française.
- **Analyse de réseau avancée (Python + NetworkX + NumPy)** :
  - Extraction des relations `influencé par` (`P737`) et `maître / élève` (`P1066` / `P802`).
  - Trois métriques de dimensionnement : **Degré total** (méthode originale de Coppelia), **Postérité directe** (nombre de penseurs influencés) et **PageRank d'influence historique** (influence directe + indirecte, corrigeant la sous-évaluation de penseurs charnières comme Descartes).
  - Détection automatique des écoles de pensée via l'**algorithme de Louvain** et spatialisation vectorisée de type **ForceAtlas2** avec passe anti-chevauchement.
- **Visualisation Web interactive autonome (sans build requis)** :
  - Zoom et déplacement fluides (HTML5 Canvas HiDPI), courbes style Gephi et flèches directionnelles.
  - Recherche instantanée avec autocomplétion, filtre par époque historique et par nombre minimum de connexions, filtre par courant philosophique.
  - Fiche latérale au clic : portrait, dates, mouvements, mise en surbrillance bicolore des **maîtres (amont)** et de la **postérité (aval)**, résumé **Wikipédia FR** chargé en direct.
  - Thème **Clair éditorial (Coppelia)** et thème **Sombre**, plus **Export vectoriel SVG** (zoom infini, texte cherchable, calques Inkscape / Illustrator) et **Export Poster PNG 4K (3840 × 2400)**.
- **Compatibilité SVG, Gephi & Analyse de données** :
  - Génère automatiquement des posters vectoriels `.svg`, des fichiers `.gexf` (GEXF 1.3 incluant positions `(x, y)`, tailles et couleurs des communautés) et `.csv` prêts à ouvrir dans [Gephi](https://gephi.org/).

---

## Utilisation rapide

### 1. Ouvrir la visualisation interactive

Les graphes générés sont déjà inclus dans `data/`. Vous pouvez :

- **Option sans serveur** : double-cliquer directement sur `index.html` dans votre navigateur.
- **Option serveur local Python** :
  ```bash
  python serve.py
  ```
  *(ouvre automatiquement `http://localhost:8000`)*

- **Option Docker (Nginx léger avec compression Gzip)** :
  ```bash
  docker compose up -d --build
  ```
  *(démarre le conteneur `graphe-philosophes-web` sur `http://localhost:8000`)*

  Ou avec `docker build` / `docker run` directement :
  ```bash
  docker build -t graphe-philosophes .
  docker run -d --name graphe-philosophes-web -p 8000:80 graphe-philosophes
  ```

  Pour régénérer les données Wikidata directement depuis Docker sans installer Python en local :
  ```bash
  docker compose --profile generate run --rm generator --force
  docker compose up -d --build
  ```

### 2. Mettre en ligne gratuitement sur GitHub Pages

Le projet fonctionne nativement comme site statique à la racine du dépôt :
1. Poussez ce dossier sur un dépôt GitHub.
2. Dans **Settings → Pages**, sélectionnez la branche `main` (dossier `/ (root)`).
3. Votre carte interactive est immédiatement accessible en ligne.

---

## Régénérer les données depuis Wikidata

Prérequis : **Python 3.10+**

```bash
python -m venv .venv
# Sous Windows (PowerShell) :
.\.venv\Scripts\Activate.ps1
# Sous Linux / macOS :
# source .venv/bin/activate

pip install -r requirements.txt

# Lancer le pipeline complet (extraction SPARQL Wikidata + spatialisation + exports) :
python generate.py
```

Pour forcer une nouvelle interrogation de Wikidata en ignorant le cache local :

```bash
python generate.py --force
```

---

## Structure du projet

```text
graphe-philosophes/
├── index.html                  # Application web interactive (compatible local & GitHub Pages)
├── assets/
│   ├── style.css               # Feuille de style (thèmes clair Coppelia & sombre)
│   └── app.js                  # Moteur de rendu Canvas HiDPI, recherche, filtres et export 4K
├── scripts/
│   ├── fetch_wikidata.py       # Extraction SPARQL par lots depuis Wikidata
│   └── build_graphs.py         # Louvain, PageRank d'influence, ForceAtlas2, exports JSON/GEXF/CSV
├── data/
│   ├── graph_fr.json / .js     # Graphe Version Française (Wikipédia FR)
│   ├── graph_all.json / .js    # Graphe Toutes langues confondues (Monde entier)
│   └── graph_francophone.*     # Graphe Sphère Francophone
├── exports/
│   ├── philosophes_fr.gexf     # Fichier Gephi spatialisé et coloré (Version Française)
│   ├── philosophes_all.gexf    # Fichier Gephi spatialisé et coloré (Toutes langues)
│   └── *_edges.csv / *_nodes.csv
├── generate.py                 # Script unique d'orchestration du pipeline
├── serve.py                    # Serveur HTTP local de prévisualisation
└── requirements.txt            # Dépendances Python du générateur
```

---

## Sources & Crédits

- Données extraites dynamiquement depuis **[Wikidata](https://www.wikidata.org/)** (licence CC0) et résumés issus de **[Wikipédia en français](https://fr.wikipedia.org/)** (CC BY-SA).
- Concept original inspiré de *[Graphing the History of Philosophy](https://www.coppelia.io/graphing-the-history-of-philosophy)* par Simon Raper (Coppelia, 2012).
