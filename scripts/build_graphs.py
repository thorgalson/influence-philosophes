#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
Construction, analyse réseau et spatialisation des graphes de philosophes.

À partir du cache Wikidata (`data/raw_cache/wikidata_philosophers_raw.json`), génère :
1. Version « Française » (`fr`) : tous les philosophes référencés sur Wikipédia en français.
2. Version « Toutes langues confondues » (`all`) : tous les philosophes connectés sur Wikidata
   à travers toutes les éditions linguistiques du monde.
3. Version « Sphère francophone » (`francophone`) : focus sur les philosophes d'expression française.

Pour chaque version :
- Calcul du degré entrant, sortant, total et du PageRank (influence directe + indirecte).
- Détection automatique des communautés / courants via l'algorithme de Louvain.
- Spatialisation vectorisée de type ForceAtlas2 (répulsion pondérée par le degré + gravité + anti-chevauchement).
- Export Web (`data/graph_<id>.json` + `data/graph_<id>.js` compatible double-clic `file://` et GitHub Pages).
- Export Gephi / analyse externe (`exports/philosophes_<id>.gexf`, `exports/philosophes_<id>_edges.csv`, `exports/philosophes_<id>_nodes.csv`).
"""

from __future__ import annotations

import csv
import json
import math
import sys
import time
import xml.etree.ElementTree as ET
from collections import Counter
from pathlib import Path
from typing import Any, Callable, Dict, List, Tuple
from xml.sax.saxutils import escape as xml_escape

import networkx as nx
import numpy as np

ROOT_DIR = Path(__file__).resolve().parent.parent
RAW_FILE = ROOT_DIR / "data" / "raw_cache" / "wikidata_philosophers_raw.json"
DATA_DIR = ROOT_DIR / "data"
EXPORTS_DIR = ROOT_DIR / "exports"

# Palette éditoriale inspirée de Coppelia / Gephi (haute lisibilité sur fond clair et sombre)
PALETTE = [
    "#1b9e77",  # Vert émeraude (style philosophie continentale Coppelia)
    "#7570b3",  # Violet royal (style empiristes / pragmatistes Coppelia)
    "#d93870",  # Magenta cramoisi (style philosophie analytique Coppelia)
    "#2b7bba",  # Bleu cobalt
    "#d97706",  # Ambre / ocre antique
    "#0d9488",  # Turquoise profond
    "#c2410c",  # Terre de Sienne
    "#6366f1",  # Indigo
    "#65a30d",  # Vert olive
    "#be185d",  # Rose carmin
    "#0284c7",  # Bleu céruléen
    "#9333ea",  # Pourpre
    "#b45309",  # Bronze
    "#475569",  # Ardoise (petites communautés périphériques)
]


def hex_to_rgb(hex_color: str) -> Tuple[int, int, int]:
    h = hex_color.lstrip("#")
    return int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16)


def compute_influence_pagerank(G: nx.DiGraph, alpha: float = 0.85, max_iter: int = 100, tol: float = 1e-8) -> Dict[str, float]:
    """
    Calcule le PageRank d'influence historique (sans dépendance à SciPy).
    Dans notre graphe, `u -> v` signifie « u a influencé v » (donc v « cite » u comme maître).
    On propage donc le score en sens inverse (`v -> u`) afin qu'un philosophe ayant influencé
    des penseurs eux-mêmes très influents (ex. Socrate -> Platon -> Aristote, ou Descartes -> Spinoza/Kant)
    reçoive toute son importance historique directe et indirecte.
    """
    nodes = list(G.nodes())
    n = len(nodes)
    if n == 0:
        return {}
    idx = {u: i for i, u in enumerate(nodes)}

    # Sur le graphe inversé : un philosophe v redistribue son crédit aux maîtres u qui l'ont influencé (in_edges de v)
    masters_of: List[List[int]] = [[] for _ in range(n)]
    for u, v in G.edges():
        masters_of[idx[v]].append(idx[u])

    out_counts = np.array([len(m) for m in masters_of], dtype=np.float64)
    rank = np.full(n, 1.0 / n, dtype=np.float64)
    base = (1.0 - alpha) / n

    for _ in range(max_iter):
        dangling_sum = float(np.sum(rank[out_counts == 0]))
        new_rank = np.full(n, base + alpha * dangling_sum / n, dtype=np.float64)
        for v_i, m_list in enumerate(masters_of):
            if m_list:
                share = alpha * rank[v_i] / len(m_list)
                for u_i in m_list:
                    new_rank[u_i] += share
        if float(np.sum(np.abs(new_rank - rank))) < tol:
            rank = new_rank
            break
        rank = new_rank

    return {nodes[i]: float(rank[i]) for i in range(n)}


def compute_era_label(birth_year: int | None, death_year: int | None) -> str:
    """Détermine la grande période historique à partir de l'année de naissance (ou décès)."""
    y = birth_year if birth_year is not None else (death_year - 60 if death_year is not None else None)
    if y is None:
        return "Époque non datée"
    if y < 500:
        return "Antiquité"
    if y < 1450:
        return "Moyen Âge"
    if y < 1789:
        return "Époque moderne (XVIe–XVIIIe)"
    if y < 1900:
        return "XIXe siècle"
    return "XXe–XXIe siècles"


def force_atlas2_layout(
    nodes_list: List[str],
    edges_idx: List[Tuple[int, int]],
    degrees: np.ndarray,
    comm_ids: np.ndarray,
    iterations: int = 220,
    seed: int = 42,
) -> np.ndarray:
    """
    Spatialisation vectorisée en NumPy inspirée de ForceAtlas2 (Gephi) :
    - Initialisation groupée par communauté pour accélérer la séparation topologique
    - Répulsion pondérée par (deg_i + 1) * (deg_j + 1) (découpage par blocs pour limiter la RAM)
    - Attraction linéaire sur les arêtes orientées
    - Gravité centrale douce pour maintenir les composantes secondaires dans le champ visuel
    - Passe finale d'anti-chevauchement sur les grands nœuds
    """
    rng = np.random.default_rng(seed)
    n = len(nodes_list)
    if n == 0:
        return np.zeros((0, 2), dtype=np.float32)
    if n == 1:
        return np.zeros((1, 2), dtype=np.float32)

    # Initialisation déterministe autour de centroïdes de communautés disposés en spirale d'or
    unique_comms = np.unique(comm_ids)
    comm_centers: Dict[int, np.ndarray] = {}
    golden_angle = math.pi * (3.0 - math.sqrt(5.0))
    spread = max(18.0, math.sqrt(n) * 1.4)
    for idx, cid in enumerate(unique_comms):
        r = spread * math.sqrt((idx + 0.5) / max(1, len(unique_comms)))
        theta = idx * golden_angle
        comm_centers[int(cid)] = np.array([r * math.cos(theta), r * math.sin(theta)], dtype=np.float32)

    pos = np.zeros((n, 2), dtype=np.float32)
    for i in range(n):
        center = comm_centers[int(comm_ids[i])]
        pos[i] = center + rng.normal(0.0, spread * 0.22, size=2).astype(np.float32)

    mass = (degrees.astype(np.float32) + 1.0)
    src_arr = np.array([e[0] for e in edges_idx], dtype=np.int32) if edges_idx else np.empty(0, dtype=np.int32)
    tgt_arr = np.array([e[1] for e in edges_idx], dtype=np.int32) if edges_idx else np.empty(0, dtype=np.int32)

    kr = 1.6  # Constante de répulsion
    kg = 0.065  # Gravité centrale
    chunk_size = 750

    for it in range(iterations):
        forces = np.zeros((n, 2), dtype=np.float32)
        cooling = 1.0 - 0.78 * (it / max(1, iterations - 1))

        # 1. Répulsion par blocs O(N^2) vectorisée en float32
        for start in range(0, n, chunk_size):
            end = min(start + chunk_size, n)
            # diff: (chunk, n, 2)
            diff = pos[start:end, None, :] - pos[None, :, :]
            dist_sq = diff[:, :, 0] ** 2 + diff[:, :, 1] ** 2 + 0.25
            # Éviter l'auto-répulsion
            for local_i in range(end - start):
                dist_sq[local_i, start + local_i] = 1e9

            # ForceAtlas2 : F_rep = kr * mass_i * mass_j / dist -> vecteur diff * (F_rep / dist) = diff * kr * m_i * m_j / dist^2
            factor = kr * (mass[start:end, None] * mass[None, :]) / dist_sq
            forces[start:end, 0] += np.sum(diff[:, :, 0] * factor, axis=1)
            forces[start:end, 1] += np.sum(diff[:, :, 1] * factor, axis=1)

        # 2. Attraction le long des arêtes
        if len(src_arr) > 0:
            delta = pos[tgt_arr] - pos[src_arr]
            dist = np.sqrt(delta[:, 0] ** 2 + delta[:, 1] ** 2 + 1e-4)
            # Attraction modérée type LinLog / ressort doux
            att_scale = np.log1p(dist) / dist * 1.35
            att_vec = delta * att_scale[:, None]
            np.add.at(forces, src_arr, att_vec)
            np.subtract.at(forces, tgt_arr, att_vec)

        # 3. Gravité vers l'origine (proportionnelle à la masse)
        dist_center = np.sqrt(pos[:, 0] ** 2 + pos[:, 1] ** 2 + 1.0)
        grav_factor = kg * mass * np.sqrt(dist_center) / dist_center
        forces -= pos * grav_factor[:, None]

        # 4. Déplacement borné par l'inertie (masse) et le refroidissement
        step = forces / (mass[:, None] * 0.65 + 2.0)
        step_norm = np.sqrt(step[:, 0] ** 2 + step[:, 1] ** 2 + 1e-8)
        max_step = max(0.35, spread * 0.14 * cooling)
        clamp = np.minimum(1.0, max_step / step_norm)
        pos += step * (clamp[:, None] * cooling)

    # Centrage et normalisation dans [-500, 500]
    pos -= np.mean(pos, axis=0, keepdims=True)
    max_abs = float(np.percentile(np.abs(pos), 99.2)) if n > 10 else float(np.max(np.abs(pos)))
    if max_abs < 1e-5:
        max_abs = 1.0
    pos = (pos / max_abs) * 450.0

    # 5. Passe anti-chevauchement ("Prevent Overlap" de Gephi)
    radii = 2.5 + np.sqrt(degrees.astype(np.float32)) * 2.1
    for _ in range(25):
        moved = False
        for start in range(0, n, chunk_size):
            end = min(start + chunk_size, n)
            diff = pos[start:end, None, :] - pos[None, :, :]
            dist = np.sqrt(diff[:, :, 0] ** 2 + diff[:, :, 1] ** 2 + 1e-6)
            min_dist = radii[start:end, None] + radii[None, :] + 1.4
            for local_i in range(end - start):
                dist[local_i, start + local_i] = 1e9
            overlap = min_dist - dist
            mask = overlap > 0
            if np.any(mask):
                moved = True
                push = np.where(mask, (overlap / dist) * 0.35, 0.0)
                pos[start:end, 0] += np.sum(diff[:, :, 0] * push, axis=1)
                pos[start:end, 1] += np.sum(diff[:, :, 1] * push, axis=1)
        if not moved:
            break

    return pos


def name_community(member_nodes: List[Dict[str, Any]], idx: int) -> str:
    """Construit un nom lisible en français pour une communauté Louvain à partir de ses figures majeures et mouvements."""
    sorted_members = sorted(member_nodes, key=lambda x: (x["pagerank"], x["degree"]), reverse=True)
    top_names = [m["label"] for m in sorted_members[:3]]

    mov_counter: Counter[str] = Counter()
    for m in sorted_members[:40]:
        weight = max(1, int(math.sqrt(m["degree"])))
        for mov in m.get("movements", []):
            mov_low = mov.lower()
            if mov_low not in ("philosophie", "philosophy"):
                mov_counter[mov] += weight

    leaders = ", ".join(top_names[:2]) if len(top_names) >= 2 else (top_names[0] if top_names else f"Groupe {idx + 1}")
    if mov_counter:
        top_mov = mov_counter.most_common(1)[0][0]
        # Première lettre en majuscule
        top_mov = top_mov[0].upper() + top_mov[1:]
        return f"{top_mov} ({leaders})"
    return f"Tradition : {leaders}"


def export_gexf(dataset: Dict[str, Any], out_path: Path) -> None:
    """Exporte le graphe spatialisé et coloré au format GEXF 1.3 directement ouvrable dans Gephi."""
    ns_gexf = "http://gexf.net/1.3"
    ns_viz = "http://gexf.net/1.3/viz"
    ET.register_namespace("", ns_gexf)
    ET.register_namespace("viz", ns_viz)

    gexf = ET.Element(f"{{{ns_gexf}}}gexf", version="1.3")
    meta = ET.SubElement(gexf, f"{{{ns_gexf}}}meta")
    ET.SubElement(meta, f"{{{ns_gexf}}}creator").text = "Graphe des Philosophes (Wikidata / Python)"
    ET.SubElement(meta, f"{{{ns_gexf}}}description").text = dataset["meta"]["title"]

    graph_el = ET.SubElement(gexf, f"{{{ns_gexf}}}graph", defaultedgetype="directed", mode="static")

    attrs = ET.SubElement(graph_el, f"{{{ns_gexf}}}attributes", {"class": "node"})
    attr_defs = [
        ("0", "communaute", "string"),
        ("1", "epoque", "string"),
        ("2", "annee_naissance", "integer"),
        ("3", "degre_total", "integer"),
        ("4", "influences_exercees", "integer"),
        ("5", "pagerank", "float"),
        ("6", "wikipedia_fr", "string"),
    ]
    for aid, title, atype in attr_defs:
        ET.SubElement(attrs, f"{{{ns_gexf}}}attribute", id=aid, title=title, type=atype)

    nodes_el = ET.SubElement(graph_el, f"{{{ns_gexf}}}nodes")
    comm_lookup = {c["id"]: c for c in dataset["communities"]}

    for n in dataset["nodes"]:
        nel = ET.SubElement(nodes_el, f"{{{ns_gexf}}}node", id=n["id"], label=n["label"])
        attvalues = ET.SubElement(nel, f"{{{ns_gexf}}}attvalues")
        comm_name = comm_lookup.get(n["community"], {}).get("label", str(n["community"]))
        ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "0", "value": comm_name})
        ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "1", "value": n["era"]})
        if n["birth_year"] is not None:
            ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "2", "value": str(n["birth_year"])})
        ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "3", "value": str(n["degree"])})
        ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "4", "value": str(n["out_degree"])})
        ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "5", "value": f"{n['pagerank']:.6f}"})
        if n.get("wiki_url"):
            ET.SubElement(attvalues, f"{{{ns_gexf}}}attvalue", {"for": "6", "value": n["wiki_url"]})

        r, g, b = hex_to_rgb(n["color"])
        ET.SubElement(nel, f"{{{ns_viz}}}color", r=str(r), g=str(g), b=str(b))
        ET.SubElement(nel, f"{{{ns_viz}}}position", x=f"{n['x']:.2f}", y=f"{n['y']:.2f}", z="0.0")
        ET.SubElement(nel, f"{{{ns_viz}}}size", value=f"{n['size']:.2f}")

    edges_el = ET.SubElement(graph_el, f"{{{ns_gexf}}}edges")
    for idx, e in enumerate(dataset["edges"]):
        ET.SubElement(
            edges_el,
            f"{{{ns_gexf}}}edge",
            id=str(idx),
            source=e["source"],
            target=e["target"],
            weight="1.0",
        )

    tree = ET.ElementTree(gexf)
    ET.indent(tree, space="  ")
    tree.write(out_path, encoding="utf-8", xml_declaration=True)


def export_svg(dataset: Dict[str, Any], out_path: Path) -> None:
    """Génère un poster vectoriel SVG autonome (zoom infini, texte cherchable et calques Inkscape/Illustrator)."""
    W, H = 2400, 1600
    min_deg = dataset["meta"].get("default_min_degree", 3)
    vis_nodes = [n for n in dataset["nodes"] if n["degree"] >= min_deg]
    if not vis_nodes:
        vis_nodes = dataset["nodes"]
    vis_ids = {n["id"] for n in vis_nodes}
    node_lookup = {n["id"]: n for n in vis_nodes}

    xs = [n["x"] for n in vis_nodes]
    ys = [n["y"] for n in vis_nodes]
    min_x, max_x = min(xs, default=-400), max(xs, default=400)
    min_y, max_y = min(ys, default=-400), max(ys, default=400)
    cx, cy = (min_x + max_x) * 0.5, (min_y + max_y) * 0.5
    cam_scale = min((W - 140) / max(50.0, max_x - min_x), (H - 140) / max(50.0, max_y - min_y))
    scale_pow = (cam_scale ** 0.72) * 0.52

    def to_xy(wx: float, wy: float) -> Tuple[float, float]:
        return (wx - cx) * cam_scale + W * 0.5, (wy - cy) * cam_scale + H * 0.5

    edges_by_col: Dict[str, List[str]] = {}
    arrows_by_col: Dict[str, List[str]] = {}
    for e in dataset["edges"]:
        if e["source"] in vis_ids and e["target"] in vis_ids:
            u = node_lookup[e["source"]]
            v = node_lookup[e["target"]]
            x1, y1 = to_xy(u["x"], u["y"])
            x2, y2 = to_xy(v["x"], v["y"])
            dx, dy = x2 - x1, y2 - y1
            ctrl_x = (x1 + x2) * 0.5 - dy * 0.16
            ctrl_y = (y1 + y2) * 0.5 + dx * 0.16
            col = u["color"]
            edges_by_col.setdefault(col, []).append(
                f"M{x1:.1f},{y1:.1f}Q{ctrl_x:.1f},{ctrl_y:.1f} {x2:.1f},{y2:.1f}"
            )
            if dx * dx + dy * dy >= 350:
                ang = math.atan2(y2 - ctrl_y, x2 - ctrl_x)
                r_tgt = max(2.2, v["size"] * scale_pow)
                tx = x2 - math.cos(ang) * r_tgt
                ty = y2 - math.sin(ang) * r_tgt
                alen = 5.5
                ax1, ay1 = tx - alen * math.cos(ang - 0.42), ty - alen * math.sin(ang - 0.42)
                ax2, ay2 = tx - alen * math.cos(ang + 0.42), ty - alen * math.sin(ang + 0.42)
                arrows_by_col.setdefault(col, []).append(
                    f"M{tx:.1f},{ty:.1f}L{ax1:.1f},{ay1:.1f}L{ax2:.1f},{ay2:.1f}Z"
                )

    edge_tags = [
        f'<path d="{"".join(cmds)}" stroke="{col}" stroke-width="0.95" stroke-opacity="0.24" fill="none"/>'
        for col, cmds in edges_by_col.items()
    ]
    arrow_tags = [
        f'<path d="{"".join(cmds)}" fill="{col}" fill-opacity="0.40"/>'
        for col, cmds in arrows_by_col.items()
    ]

    node_tags = []
    for n in reversed(vis_nodes):
        sx, sy = to_xy(n["x"], n["y"])
        r = max(2.2, n["size"] * scale_pow)
        lbl = xml_escape(n["label"])
        node_tags.append(
            f'<circle cx="{sx:.1f}" cy="{sy:.1f}" r="{r:.2f}" fill="{n["color"]}" fill-opacity="0.93">'
            f'<title>{lbl} ({n["degree"]} liens)</title></circle>'
        )

    label_tags = []
    placed: List[Tuple[float, float, float, float]] = []
    for n in vis_nodes:
        if len(label_tags) >= 380:
            break
        sx, sy = to_xy(n["x"], n["y"])
        r = max(2.2, n["size"] * scale_pow)
        if r < 3.6:
            continue
        fsize = max(10.0, min(28.0, (6.8 + n["size"] * 0.72) * (cam_scale ** 0.45) * 0.78))
        ew = len(n["label"]) * fsize * 0.56 + 10.0
        eh = fsize * 1.18
        box = (sx - ew * 0.5, sy - eh * 0.5, sx + ew * 0.5, sy + eh * 0.5)
        if any(box[0] < b[2] and box[2] > b[0] and box[1] < b[3] and box[3] > b[1] for b in placed):
            continue
        placed.append(box)
        weight = "700" if n["size"] > 11 else "600"
        hw = max(2.6, fsize * 0.22)
        label_tags.append(
            f'<text x="{sx:.1f}" y="{sy:.1f}" font-size="{fsize:.1f}" font-weight="{weight}" stroke-width="{hw:.2f}">'
            f'{xml_escape(n["label"])}</text>'
        )

    title_txt = xml_escape(f"Influence des philosophes — {dataset['meta']['title']}")
    sub_txt = xml_escape(
        f"{len(vis_nodes)} philosophes affichés · {sum(len(v) for v in edges_by_col.values())} relations d'influence (seuil >= {min_deg}) · Source : Wikidata"
    )

    svg_content = "\n".join([
        '<?xml version="1.0" encoding="UTF-8"?>',
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 {W} {H}" width="{W}" height="{H}" font-family="Inter, Segoe UI, system-ui, sans-serif">',
        f'  <rect width="{W}" height="{H}" fill="#ffffff"/>',
        f'  <g id="edges">{"".join(edge_tags)}</g>',
        f'  <g id="arrows">{"".join(arrow_tags)}</g>',
        f'  <g id="nodes">{"".join(node_tags)}</g>',
        '  <g id="labels" text-anchor="middle" dominant-baseline="central" fill="#111827" stroke="#ffffff" stroke-opacity="0.88" stroke-linejoin="round" style="paint-order: stroke fill;">',
        "    " + "\n    ".join(label_tags),
        "  </g>",
        f'  <g id="legend" transform="translate(32, {H - 134})">',
        '    <rect width="980" height="102" rx="8" fill="#ffffff" fill-opacity="0.92" stroke="#d6d3c9" stroke-width="1.5"/>',
        f'    <text x="22" y="38" font-size="25" font-weight="700" fill="#111827">{title_txt}</text>',
        f'    <text x="22" y="74" font-size="16" font-weight="500" fill="#4b5563">{sub_txt}</text>',
        "  </g>",
        "</svg>",
    ])
    out_path.write_text(svg_content, encoding="utf-8")


def export_csvs(dataset: Dict[str, Any], prefix: str) -> None:
    """Exporte la liste d'arêtes (format Coppelia/Gephi) et la table des philosophes en CSV UTF-8."""
    id_to_label = {n["id"]: n["label"] for n in dataset["nodes"]}
    comm_lookup = {c["id"]: c["label"] for c in dataset["communities"]}

    edges_csv = EXPORTS_DIR / f"philosophes_{prefix}_edges.csv"
    with edges_csv.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow(["Source_ID", "Target_ID", "Philosophe_Source", "Philosophe_Influence", "Type_Relation", "Weight"])
        for e in dataset["edges"]:
            writer.writerow([
                e["source"],
                e["target"],
                id_to_label.get(e["source"], e["source"]),
                id_to_label.get(e["target"], e["target"]),
                e["type"],
                1,
            ])

    nodes_csv = EXPORTS_DIR / f"philosophes_{prefix}_nodes.csv"
    with nodes_csv.open("w", encoding="utf-8-sig", newline="") as f:
        writer = csv.writer(f)
        writer.writerow([
            "Id", "Label", "Annee_Naissance", "Annee_Deces", "Epoque",
            "Degre_Total", "Influences_Exercees", "Influences_Recues",
            "PageRank", "Communaute", "Pays", "Mouvements", "URL_Wikipedia",
        ])
        for n in dataset["nodes"]:
            writer.writerow([
                n["id"],
                n["label"],
                n["birth_year"] if n["birth_year"] is not None else "",
                n["death_year"] if n["death_year"] is not None else "",
                n["era"],
                n["degree"],
                n["out_degree"],
                n["in_degree"],
                f"{n['pagerank']:.6f}",
                comm_lookup.get(n["community"], ""),
                " | ".join(n["countries"]),
                " | ".join(n["movements"]),
                n["wiki_url"] or "",
            ])


def build_variant(
    variant_id: str,
    title: str,
    subtitle: str,
    raw_nodes: Dict[str, Dict[str, Any]],
    raw_edges: List[Dict[str, str]],
    node_filter: Callable[[Dict[str, Any]], bool],
    default_min_degree: int = 3,
    iterations: int = 220,
) -> Dict[str, Any]:
    """Construit, analyse et spatialise une variante complète du graphe."""
    print(f"\n--- Construction de la variante [{variant_id}] : {title} ---")
    t0 = time.time()

    allowed_ids = {qid for qid, n in raw_nodes.items() if node_filter(n)}
    filtered_edges = [
        e for e in raw_edges
        if e["source"] in allowed_ids and e["target"] in allowed_ids and e["source"] != e["target"]
    ]

    G = nx.DiGraph()
    for e in filtered_edges:
        G.add_edge(e["source"], e["target"], type=e["type"])

    # On conserve uniquement les nœuds ayant au moins 1 lien dans cette variante
    connected_ids = [nid for nid in G.nodes() if G.degree(nid) > 0]
    G = G.subgraph(connected_ids).copy()

    print(f"  Nœuds connectés : {G.number_of_nodes()} | Liens d'influence : {G.number_of_edges()}")

    # Calcul des métriques de centralité
    pagerank_map = compute_influence_pagerank(G, alpha=0.85) if G.number_of_nodes() > 0 else {}
    in_deg = dict(G.in_degree())
    out_deg = dict(G.out_degree())
    tot_deg = dict(G.degree())

    # Détection de communautés (Louvain) sur la projection non orientée
    G_undir = G.to_undirected()
    if G_undir.number_of_nodes() > 0:
        raw_comms = nx.community.louvain_communities(G_undir, seed=42, resolution=1.05)
    else:
        raw_comms = []

    # Trier les communautés par importance cumulée (somme des degrés)
    raw_comms_sorted = sorted(
        raw_comms,
        key=lambda cset: sum(tot_deg.get(nid, 0) for nid in cset),
        reverse=True,
    )

    # Regrouper les micro-communautés (< 8 membres ou au-delà des 13 principales) dans « Autres courants »
    node_to_comm: Dict[str, int] = {}
    MAJOR_LIMIT = len(PALETTE) - 1
    for idx, cset in enumerate(raw_comms_sorted):
        if idx < MAJOR_LIMIT and len(cset) >= 6:
            cid = idx
        else:
            cid = MAJOR_LIMIT
        for nid in cset:
            node_to_comm[nid] = cid

    ordered_nids = sorted(G.nodes(), key=lambda q: tot_deg[q], reverse=True)
    nid_to_idx = {nid: i for i, nid in enumerate(ordered_nids)}
    edges_idx = [(nid_to_idx[u], nid_to_idx[v]) for u, v in G.edges()]
    degrees_arr = np.array([tot_deg[nid] for nid in ordered_nids], dtype=np.float32)
    comm_arr = np.array([node_to_comm[nid] for nid in ordered_nids], dtype=np.int32)

    print(f"  Spatialisation ForceAtlas2 ({iterations} itérations)...")
    coords = force_atlas2_layout(
        ordered_nids,
        edges_idx,
        degrees_arr,
        comm_arr,
        iterations=iterations,
        seed=42,
    )

    max_deg = max(tot_deg.values()) if tot_deg else 1
    max_pr = max(pagerank_map.values()) if pagerank_map else 1.0

    nodes_out: List[Dict[str, Any]] = []
    comm_members: Dict[int, List[Dict[str, Any]]] = {}

    for i, nid in enumerate(ordered_nids):
        rn = raw_nodes[nid]
        deg = tot_deg[nid]
        odeg = out_deg[nid]
        ideg = in_deg[nid]
        pr = pagerank_map.get(nid, 0.0)
        cid = node_to_comm[nid]
        color = PALETTE[min(cid, len(PALETTE) - 1)]

        # Taille visuelle de base inspirée de Gephi (échelle racine carrée pour éviter qu'Aristote masque tout)
        size_deg = round(2.4 + 21.0 * math.sqrt(deg / max_deg), 2)
        size_out = round(2.4 + 21.0 * math.sqrt(odeg / max(1, max(out_deg.values()))), 2)
        size_pr = round(2.4 + 21.0 * math.sqrt(pr / max_pr), 2)

        wiki_url = rn.get("wiki_fr") or rn.get("wiki_en") or f"https://www.wikidata.org/wiki/{nid}"

        node_entry = {
            "id": nid,
            "label": rn["label"],
            "has_fr_wiki": rn["has_fr_wiki"],
            "is_francophone": rn["is_francophone"],
            "description": rn["description"],
            "birth_year": rn["birth_year"],
            "death_year": rn["death_year"],
            "era": compute_era_label(rn["birth_year"], rn["death_year"]),
            "countries": rn["countries"][:3],
            "movements": rn["movements"][:4],
            "languages": rn["languages"][:3],
            "image": rn["image"],
            "wiki_url": wiki_url,
            "sitelinks": rn["sitelinks"],
            "degree": deg,
            "out_degree": odeg,
            "in_degree": ideg,
            "pagerank": round(pr, 7),
            "community": cid,
            "color": color,
            "x": round(float(coords[i, 0]), 2),
            "y": round(float(coords[i, 1]), 2),
            "size": size_deg,
            "size_out": size_out,
            "size_pr": size_pr,
        }
        nodes_out.append(node_entry)
        comm_members.setdefault(cid, []).append(node_entry)

    communities_out: List[Dict[str, Any]] = []
    for cid in sorted(comm_members.keys()):
        members = comm_members[cid]
        if cid == MAJOR_LIMIT:
            clabel = "Autres courants & écoles périphériques"
        else:
            clabel = name_community(members, cid)
        communities_out.append({
            "id": cid,
            "label": clabel,
            "color": PALETTE[min(cid, len(PALETTE) - 1)],
            "count": len(members),
        })

    edges_out = [
        {"source": u, "target": v, "type": G.edges[u, v].get("type", "influence")}
        for u, v in G.edges()
    ]

    dataset = {
        "meta": {
            "id": variant_id,
            "title": title,
            "subtitle": subtitle,
            "node_count": len(nodes_out),
            "edge_count": len(edges_out),
            "default_min_degree": default_min_degree,
            "generated_at": time.strftime("%Y-%m-%d %H:%M"),
        },
        "communities": communities_out,
        "nodes": nodes_out,
        "edges": edges_out,
    }

    # Sauvegarde JSON + wrapper JS (pour compatibilité locale file:// sans serveur ET GitHub Pages)
    json_path = DATA_DIR / f"graph_{variant_id}.json"
    with json_path.open("w", encoding="utf-8") as f:
        json.dump(dataset, f, ensure_ascii=False, separators=(",", ":"))

    js_path = DATA_DIR / f"graph_{variant_id}.js"
    with js_path.open("w", encoding="utf-8") as f:
        f.write("window.PHILO_DATASETS = window.PHILO_DATASETS || {};\n")
        f.write(f"window.PHILO_DATASETS[{json.dumps(variant_id)}] = ")
        json.dump(dataset, f, ensure_ascii=False, separators=(",", ":"))
        f.write(";\n")

    # Exports SVG, Gephi (.gexf) et CSV
    export_svg(dataset, EXPORTS_DIR / f"philosophes_{variant_id}.svg")
    export_gexf(dataset, EXPORTS_DIR / f"philosophes_{variant_id}.gexf")
    export_csvs(dataset, variant_id)

    top5 = ", ".join(f"{n['label']} ({n['degree']})" for n in nodes_out[:6])
    print(f"  Figures les plus connectées : {top5}")
    print(f"  Terminé en {time.time() - t0:.1f}s -> {json_path.name}, GEXF et CSV générés.")
    return dataset


def main() -> int:
    if not RAW_FILE.exists():
        print(f"Erreur : fichier brut introuvable ({RAW_FILE}). Lancez d'abord scripts/fetch_wikidata.py.")
        return 1

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    EXPORTS_DIR.mkdir(parents=True, exist_ok=True)

    with RAW_FILE.open("r", encoding="utf-8") as f:
        raw = json.load(f)

    raw_nodes: Dict[str, Dict[str, Any]] = raw["nodes"]
    raw_edges: List[Dict[str, str]] = raw["edges"]

    # 1. Version Française (référencés sur Wikipédia en français — corpus encyclopédique francophone)
    build_variant(
        variant_id="fr",
        title="Version Française (Wikipédia FR)",
        subtitle="Tous les philosophes disposant d'un article sur Wikipédia en français et leurs filiations intellectuelles",
        raw_nodes=raw_nodes,
        raw_edges=raw_edges,
        node_filter=lambda n: bool(n.get("has_fr_wiki")),
        default_min_degree=3,
        iterations=230,
    )

    # 2. Version Toutes langues confondues (intégralité mondiale Wikidata)
    build_variant(
        variant_id="all",
        title="Toutes langues confondues (Wikidata mondial)",
        subtitle="L'ensemble des philosophes connectés à travers toutes les éditions linguistiques de Wikipédia",
        raw_nodes=raw_nodes,
        raw_edges=raw_edges,
        node_filter=lambda n: True,
        default_min_degree=4,
        iterations=210,
    )

    # 3. Focus Sphère Francophone (philosophes de langue française / France)
    build_variant(
        variant_id="francophone",
        title="Sphère Francophone (Langue française)",
        subtitle="Réseau d'influence interne aux philosophes d'expression française",
        raw_nodes=raw_nodes,
        raw_edges=raw_edges,
        node_filter=lambda n: bool(n.get("is_francophone")),
        default_min_degree=1,
        iterations=240,
    )

    print("\nTous les graphes et exports (JSON, JS, GEXF Gephi, CSV) sont prêts !")
    return 0


if __name__ == "__main__":
    sys.exit(main())
