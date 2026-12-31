#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Extraction automatisée du réseau mondial des philosophes depuis Wikidata (SPARQL).

Récupère :
1. Les sous-classes de la profession « philosophe » (wd:Q4964182).
2. Toutes les relations d'influence intellectuelle (P737 « influencé par »)
   ainsi que les relations maître-élève (P1066 / P802) entre philosophes humains (Q5).
3. Les métadonnées détaillées par lots (noms en français et multilingues, dates,
   pays, mouvements philosophiques, langues d'expression, portrait, liens Wikipédia FR
   et autres langues, nombre d'éditions linguistiques).

Les données brutes sont sauvegardées dans `data/raw_cache/` pour permettre
de recalculer les graphes instantanément sans réinterroger Wikidata.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import time
import urllib.parse
from pathlib import Path
from typing import Any, Dict, List, Set

import requests

SPARQL_ENDPOINT = "https://query.wikidata.org/sparql"
USER_AGENT = (
    "GraphePhilosophesBot/1.0 "
    "(https://github.com/local/graphe-philosophes; projet open-source influence des philosophes) "
    "python-requests"
)

ROOT_DIR = Path(__file__).resolve().parent.parent
CACHE_DIR = ROOT_DIR / "data" / "raw_cache"


def run_sparql(query: str, retries: int = 4, timeout: int = 60) -> List[Dict[str, Any]]:
    """Exécute une requête SPARQL sur Wikidata avec gestion automatique des limites et erreurs."""
    headers = {
        "Accept": "application/sparql-results+json",
        "User-Agent": USER_AGENT,
    }
    for attempt in range(1, retries + 1):
        try:
            resp = requests.post(
                SPARQL_ENDPOINT,
                data={"query": query},
                headers=headers,
                timeout=timeout,
            )
            if resp.status_code == 429:
                wait = int(resp.headers.get("Retry-After", 5 * attempt))
                print(f"  [429] Limite de requêtes Wikidata atteinte, pause de {wait}s...")
                time.sleep(wait)
                continue
            resp.raise_for_status()
            payload = resp.json()
            return payload.get("results", {}).get("bindings", [])
        except Exception as exc:
            if attempt == retries:
                raise RuntimeError(f"Échec SPARQL après {retries} tentatives : {exc}") from exc
            wait = 3 * attempt
            print(f"  [Avertissement] Tentative {attempt}/{retries} échouée ({exc}). Nouvel essai dans {wait}s...")
            time.sleep(wait)
    return []


def qid_from_uri(uri: str) -> str:
    """Extrait l'identifiant Wikidata (ex: 'Q9358') depuis une URI d'entité."""
    return uri.rsplit("/", 1)[-1]


def fetch_philosopher_occupations() -> List[str]:
    """Récupère wd:Q4964182 (philosophe) et ses sous-classes pertinentes."""
    print("1/3 — Récupération des catégories de philosophes sur Wikidata...")
    query = """
    SELECT DISTINCT ?occ ?occLabel WHERE {
      ?occ wdt:P279* wd:Q4964182 .
      SERVICE wikibase:label { bd:serviceParam wikibase:language "fr,en". }
    }
    """
    rows = run_sparql(query)
    occs = []
    for r in rows:
        qid = qid_from_uri(r["occ"]["value"])
        occs.append(qid)
    if "Q4964182" not in occs:
        occs.insert(0, "Q4964182")
    print(f"      -> {len(occs)} sous-catégories de philosophes identifiées.")
    return sorted(set(occs))


def fetch_influence_edges(occupations: List[str], include_student_links: bool = False) -> List[Dict[str, str]]:
    """
    Récupère tous les liens d'influence entre deux philosophes.
    Pour éviter toute jointure quadratique sur le serveur SPARQL de Wikidata :
    1) On récupère l'ensemble des QIDs ayant une occupation philosophique (P106).
    2) On récupère les liens P737 (et optionnellement P1066/P802) partant/arrivant sur ces philosophes.
    3) On filtre en Python (en quelques millisecondes) pour ne garder que les paires (philosophe -> philosophe).
    """
    print("2/3 — Extraction de la liste mondiale des philosophes et de leurs liens d'influence...", flush=True)
    occ_values = " ".join(f"wd:{q}" for q in occupations)

    # Étape 2a : ensemble complet des philosophes sur Wikidata (toutes langues confondues)
    q_all_philos = f"""
    SELECT DISTINCT ?p WHERE {{
      VALUES ?occ {{ {occ_values} }}
      ?p wdt:P106 ?occ .
    }}
    """
    philo_rows = run_sparql(q_all_philos, timeout=60)
    philo_set: Set[str] = {qid_from_uri(r["p"]["value"]) for r in philo_rows}
    print(f"      -> {len(philo_set)} philosophes répertoriés au total sur Wikidata.", flush=True)

    # Étape 2b : liens directs P737 (« influencé par ») sans double jointure
    query_p737 = f"""
    SELECT DISTINCT ?source ?target WHERE {{
      VALUES ?occ {{ {occ_values} }}
      ?target wdt:P106 ?occ ;
              wdt:P737 ?source .
    }}
    """
    rows_p737 = run_sparql(query_p737, timeout=60)
    edges_map: Dict[tuple[str, str], str] = {}
    for r in rows_p737:
        src = qid_from_uri(r["source"]["value"])
        tgt = qid_from_uri(r["target"]["value"])
        if src != tgt and src in philo_set and tgt in philo_set:
            edges_map[(src, tgt)] = "influence"

    print(f"      -> {len(edges_map)} liens directs « influencé par » (P737) entre philosophes.", flush=True)

    if include_student_links:
        q_p1066 = f"""
        SELECT DISTINCT ?source ?target WHERE {{
          VALUES ?occ {{ {occ_values} }}
          ?target wdt:P106 ?occ ;
                  wdt:P1066 ?source .
        }}
        """
        q_p802 = f"""
        SELECT DISTINCT ?source ?target WHERE {{
          VALUES ?occ {{ {occ_values} }}
          ?source wdt:P106 ?occ ;
                  wdt:P802 ?target .
        }}
        """
        added = 0
        for q_stu in (q_p1066, q_p802):
            for r in run_sparql(q_stu, timeout=60):
                src = qid_from_uri(r["source"]["value"])
                tgt = qid_from_uri(r["target"]["value"])
                if src != tgt and src in philo_set and tgt in philo_set and (src, tgt) not in edges_map:
                    edges_map[(src, tgt)] = "maitre_eleve"
                    added += 1
        print(f"      -> +{added} liens complémentaires « maître / élève » (P1066/P802).", flush=True)

    edges = [
        {"source": src, "target": tgt, "type": rel_type}
        for (src, tgt), rel_type in sorted(edges_map.items())
    ]
    return edges


def parse_year(date_str: str | None) -> int | None:
    """Convertit une date ISO Wikidata (y compris av. J.-C., ex: '-0427-01-01T00:00:00Z') en année entière."""
    if not date_str:
        return None
    date_str = date_str.strip()
    if date_str.startswith("http"):
        return None  # Valeur inconnue ("somevalue")
    neg = date_str.startswith("-")
    clean = date_str[1:] if neg else date_str.lstrip("+")
    parts = clean.split("-", 1)
    if not parts or not parts[0].isdigit():
        return None
    year = int(parts[0])
    return -year if neg else year


def clean_wiki_title(wiki_url: str | None) -> str | None:
    """Extrait le nom canonique en français depuis l'URL Wikipédia FR (sans parenthèses d'homonymie)."""
    if not wiki_url or "/wiki/" not in wiki_url:
        return None
    raw_slug = urllib.parse.unquote(wiki_url.split("/wiki/", 1)[1]).replace("_", " ")
    cleaned = re.sub(r"\s*\([^)]*\)\s*$", "", raw_slug).strip()
    return cleaned or raw_slug


FRENCH_STATE_QIDS = {
    "Q142",     # France
    "Q70972",   # Royaume de France
    "Q70802",   # Troisième République
    "Q58296",   # Première République
    "Q58326",   # Deuxième République
    "Q71084",   # Premier Empire
    "Q71092",   # Second Empire
    "Q69323",   # Quatrième République
    "Q212429",  # France métropolitaine
}

FRANCOPHONE_SPHERE_QIDS = {
    "Q31",    # Belgique
    "Q39",    # Suisse
    "Q23366230",  # République de Genève
    "Q16",    # Canada
    "Q176",   # Québec
    "Q262",   # Algérie
    "Q1041",  # Sénégal
    "Q948",   # Tunisie
    "Q1028",  # Maroc
    "Q790",   # Haïti
    "Q32",    # Luxembourg
}


def fetch_philosophers_metadata(qids: List[str], batch_size: int = 200) -> Dict[str, Dict[str, Any]]:
    """
    Récupère les métadonnées complètes pour une liste d'identifiants Wikidata,
    par lots rapides pour éviter tout dépassement de délai SPARQL.
    Note : on n'associe pas `SERVICE wikibase:label` avec `rdfs:label` dans le même bloc
    car Blazegraph intercepte `rdfs:label` lorsque le service de labels est actif.
    """
    total = len(qids)
    print(f"3/3 — Récupération des fiches détaillées pour {total} philosophes (par lots de {batch_size})...", flush=True)
    nodes: Dict[str, Dict[str, Any]] = {}

    for start in range(0, total, batch_size):
        batch = qids[start : start + batch_size]
        values_clause = " ".join(f"wd:{q}" for q in batch)

        # Requête 1a : métadonnées biographiques et vrais labels FR / EN explicites
        q_core = f"""
        SELECT ?item
               (SAMPLE(?lFr) AS ?labelFr)
               (SAMPLE(?lEn) AS ?labelEn)
               (SAMPLE(?lAny) AS ?labelAny)
               (SAMPLE(?dFr) AS ?descFr)
               (SAMPLE(?dEn) AS ?descEn)
               (MIN(?birth) AS ?minBirth)
               (MIN(?death) AS ?minDeath)
               (SAMPLE(?img) AS ?image)
               (SAMPLE(?wikiFr) AS ?frUrl)
               (SAMPLE(?wikiEn) AS ?enUrl)
               (MAX(?sitelinks) AS ?numSitelinks)
        WHERE {{
          VALUES ?item {{ {values_clause} }}
          OPTIONAL {{ ?item rdfs:label ?lFr . FILTER(LANG(?lFr) = "fr") }}
          OPTIONAL {{ ?item rdfs:label ?lEn . FILTER(LANG(?lEn) = "en") }}
          OPTIONAL {{ ?item rdfs:label ?lAny . }}
          OPTIONAL {{ ?item schema:description ?dFr . FILTER(LANG(?dFr) = "fr") }}
          OPTIONAL {{ ?item schema:description ?dEn . FILTER(LANG(?dEn) = "en") }}
          OPTIONAL {{ ?item wdt:P569 ?birth . }}
          OPTIONAL {{ ?item wdt:P570 ?death . }}
          OPTIONAL {{ ?item wdt:P18 ?img . }}
          OPTIONAL {{ ?item wikibase:sitelinks ?sitelinks . }}
          OPTIONAL {{
            ?wikiFr schema:about ?item ;
                    schema:isPartOf <https://fr.wikipedia.org/> .
          }}
          OPTIONAL {{
            ?wikiEn schema:about ?item ;
                    schema:isPartOf <https://en.wikipedia.org/> .
          }}
        }}
        GROUP BY ?item
        """
        rows_core = run_sparql(q_core, timeout=60)
        for r in rows_core:
            qid = qid_from_uri(r["item"]["value"])
            wiki_fr = r.get("frUrl", {}).get("value")
            wiki_en = r.get("enUrl", {}).get("value")

            wiki_fr_title = clean_wiki_title(wiki_fr)
            label_fr = r.get("labelFr", {}).get("value")
            label_en = r.get("labelEn", {}).get("value")
            label_any = r.get("labelAny", {}).get("value")

            # Priorité au titre canonique de Wikipédia FR (insensible au vandalisme ponctuel Wikidata), puis label FR
            label = wiki_fr_title or label_fr or label_en or label_any or qid

            sitelinks_raw = r.get("numSitelinks", {}).get("value")
            sitelinks = int(sitelinks_raw) if sitelinks_raw and sitelinks_raw.isdigit() else 0

            nodes[qid] = {
                "id": qid,
                "label": label,
                "label_fr": wiki_fr_title or label_fr,
                "has_label_fr": bool(wiki_fr_title or label_fr),
                "has_fr_wiki": bool(wiki_fr),
                "wiki_fr": wiki_fr,
                "wiki_en": wiki_en,
                "description": r.get("descFr", {}).get("value") or r.get("descEn", {}).get("value") or "",
                "birth_year": parse_year(r.get("minBirth", {}).get("value")),
                "death_year": parse_year(r.get("minDeath", {}).get("value")),
                "image": r.get("image", {}).get("value"),
                "sitelinks": sitelinks,
                "countries": [],
                "movements": [],
                "languages": [],
                "is_francophone": False,
                "_in_franco_sphere": False,
                "_speaks_french": False,
            }

        # Requête 2 du lot : pays (P27), mouvements (P135), langue maternelle/écriture (P103/P6886) vs parlée (P1412)
        q_tax = f"""
        SELECT ?item ?prop ?val ?valLabel WHERE {{
          VALUES ?item {{ {values_clause} }}
          {{
            BIND("country" AS ?prop)
            ?item wdt:P27 ?val .
          }}
          UNION
          {{
            BIND("movement" AS ?prop)
            ?item wdt:P135 ?val .
          }}
          UNION
          {{
            BIND("primary_lang" AS ?prop)
            ?item wdt:P103|wdt:P6886 ?val .
          }}
          UNION
          {{
            BIND("spoken_lang" AS ?prop)
            ?item wdt:P1412 ?val .
          }}
          SERVICE wikibase:label {{
            bd:serviceParam wikibase:language "fr,en" .
          }}
        }}
        """
        rows_tax = run_sparql(q_tax, timeout=60)
        for r in rows_tax:
            qid = qid_from_uri(r["item"]["value"])
            if qid not in nodes:
                continue
            prop = r["prop"]["value"]
            val_qid = qid_from_uri(r["val"]["value"])
            val_label = r.get("valLabel", {}).get("value", "")
            if val_label.startswith("Q") and val_label[1:].isdigit():
                val_label = ""

            node = nodes[qid]
            if prop == "country":
                if val_label and val_label not in node["countries"]:
                    node["countries"].append(val_label)
                if val_qid in FRENCH_STATE_QIDS or "France" in val_label:
                    node["is_francophone"] = True
                elif val_qid in FRANCOPHONE_SPHERE_QIDS or "Genève" in val_label:
                    node["_in_franco_sphere"] = True
            elif prop == "movement":
                if val_label and val_label not in node["movements"]:
                    node["movements"].append(val_label)
            elif prop in ("primary_lang", "spoken_lang"):
                if val_label and val_label not in node["languages"]:
                    node["languages"].append(val_label)
                if val_qid == "Q150":  # Français
                    node["_speaks_french"] = True
                    if prop == "primary_lang":
                        node["is_francophone"] = True

        for q in batch:
            if q in nodes:
                n = nodes[q]
                if n.get("_in_franco_sphere") and n.get("_speaks_french"):
                    n["is_francophone"] = True
                n.pop("_in_franco_sphere", None)
                n.pop("_speaks_french", None)
            else:
                nodes[q] = {
                    "id": q,
                    "label": q,
                    "label_fr": None,
                    "has_label_fr": False,
                    "has_fr_wiki": False,
                    "wiki_fr": None,
                    "wiki_en": None,
                    "description": "",
                    "birth_year": None,
                    "death_year": None,
                    "image": None,
                    "sitelinks": 0,
                    "countries": [],
                    "movements": [],
                    "languages": [],
                    "is_francophone": False,
                }

        done = min(start + batch_size, total)
        print(f"      -> Lot {done}/{total} terminé.", flush=True)
        time.sleep(0.3)

    return nodes


def main() -> int:
    if hasattr(sys.stdout, "reconfigure"):
        sys.stdout.reconfigure(line_buffering=True, encoding="utf-8")
    parser = argparse.ArgumentParser(description="Extrait les philosophes et leurs influences depuis Wikidata.")
    parser.add_argument(
        "--include-students",
        action="store_true",
        help="Inclure également les liens maître/élève (P1066/P802) en complément de P737.",
    )
    parser.add_argument(
        "--force",
        action="store_true",
        help="Forcer le re-téléchargement même si le cache existe déjà.",
    )
    args = parser.parse_args()

    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    cache_file = CACHE_DIR / "wikidata_philosophers_raw.json"

    if cache_file.exists() and not args.force:
        print(f"Cache existant détecté : {cache_file}")
        print("Utilisez --force pour réinterroger Wikidata.")
        return 0

    t0 = time.time()
    occupations = fetch_philosopher_occupations()
    edges = fetch_influence_edges(occupations, include_student_links=args.include_students)

    qids: Set[str] = set()
    for e in edges:
        qids.add(e["source"])
        qids.add(e["target"])

    sorted_qids = sorted(qids)
    nodes = fetch_philosophers_metadata(sorted_qids)

    fr_wiki_count = sum(1 for n in nodes.values() if n["has_fr_wiki"])
    francophone_count = sum(1 for n in nodes.values() if n["is_francophone"])

    payload = {
        "generated_at_epoch": int(time.time()),
        "source": "Wikidata SPARQL (https://query.wikidata.org/sparql)",
        "stats": {
            "total_philosophers": len(nodes),
            "total_edges": len(edges),
            "fr_wiki_philosophers": fr_wiki_count,
            "francophone_philosophers": francophone_count,
        },
        "nodes": nodes,
        "edges": edges,
    }

    with cache_file.open("w", encoding="utf-8") as f:
        json.dump(payload, f, ensure_ascii=False, indent=2)

    elapsed = time.time() - t0
    print("\nExtraction terminée avec succès !")
    print(f"  - Philosophes connectés (toutes langues confondues) : {len(nodes)}")
    print(f"  - Philosophes présents sur Wikipédia FR             : {fr_wiki_count}")
    print(f"  - Philosophes de la sphère francophone              : {francophone_count}")
    print(f"  - Relations d'influence extraites                   : {len(edges)}")
    print(f"  - Fichier sauvegardé : {cache_file} ({elapsed:.1f}s)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
