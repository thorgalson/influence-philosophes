/**
 * Moteur de visualisation interactive du Graphe des Philosophes
 * - Rendu HTML5 Canvas haute densité (Retina / HiDPI) inspiré de Gephi & Coppelia (Simon Raper)
 * - Courbes quadratiques orientées + flèches directionnelles + étiquettes sans chevauchement
 * - Bascule instantanée entre Version Française (Wikipédia FR), Toutes langues confondues et Sphère Francophone
 * - Surbrillance bicolore des filiations (maîtres en amont / postérité en aval) + résumés Wikipédia en direct
 * - Export Poster PNG Haute Définition (3840 × 2400) avec légende intégrée
 */
(function () {
  "use strict";

  const state = {
    datasetId: "fr",
    datasets: window.PHILO_DATASETS || {},
    currentData: null,
    nodeMap: new Map(),
    inNeighbors: new Map(),
    outNeighbors: new Map(),
    visibleNodes: [],
    visibleNodeSet: new Set(),
    visibleEdges: [],
    edgesByColor: new Map(),

    // Filtres
    minDegree: 3,
    sizeMetric: "degree", // "degree" | "out_degree" | "pagerank"
    eraFilter: "ALL",
    selectedCommunity: null,
    curvedEdges: true,
    showArrows: true,
    highlightFrancophone: false,
    theme: "light",

    // Sélection & survol
    selectedNodeId: null,
    hoveredNodeId: null,

    // Caméra (coordonnées graphe -> écran)
    camX: 0,
    camY: 0,
    camScale: 1,
    wheelTargetScale: null,
    wheelAnchorWorldX: 0,
    wheelAnchorWorldY: 0,
    wheelAnchorScreenX: 0,
    wheelAnchorScreenY: 0,
    wheelAnimActive: false,
    isDragging: false,
    isInteracting: false,
    interactTimer: null,
    dragStartX: 0,
    dragStartY: 0,
    pointerMoved: false,
    needsRender: false,
    hasFittedOnce: false,
  };

  // Références DOM
  const canvas = document.getElementById("graph-canvas");
  const ctx = canvas.getContext("2d");
  const stage = document.getElementById("canvas-stage");
  const loadingOverlay = document.getElementById("loading-overlay");
  const tooltip = document.getElementById("hover-tooltip");

  const searchInput = document.getElementById("search-input");
  const searchClear = document.getElementById("search-clear");
  const searchDropdown = document.getElementById("search-results");
  const minDegreeSlider = document.getElementById("min-degree");
  const minDegreeVal = document.getElementById("min-degree-val");
  const sizeMetricSelect = document.getElementById("size-metric");
  const eraFilterSelect = document.getElementById("era-filter");
  const chkCurved = document.getElementById("chk-curved");
  const chkArrows = document.getElementById("chk-arrows");
  const chkOnlyFranco = document.getElementById("chk-only-franco");
  const commListEl = document.getElementById("community-list");
  const btnResetComm = document.getElementById("btn-reset-comm");

  const rightPanel = document.getElementById("right-panel");

  function formatYear(y) {
    if (y === null || y === undefined || y === "") return "?";
    return y < 0 ? `${Math.abs(y)} av. J.-C.` : `${y}`;
  }

  function formatLifespan(n) {
    if (n.birth_year === null && n.death_year === null) return "Dates non renseignées";
    if (n.birth_year !== null && n.death_year !== null) {
      return `${formatYear(n.birth_year)} – ${formatYear(n.death_year)}`;
    }
    if (n.birth_year !== null) return `Né(e) en ${formatYear(n.birth_year)}`;
    return `Mort(e) en ${formatYear(n.death_year)}`;
  }

  function getNodeRadius(n) {
    if (state.sizeMetric === "out_degree") return n.size_out || n.size;
    if (state.sizeMetric === "pagerank") return n.size_pr || n.size;
    return n.size;
  }

  function getNodeScore(n) {
    if (state.sizeMetric === "out_degree") return n.out_degree;
    if (state.sizeMetric === "pagerank") return n.pagerank;
    return n.degree;
  }

  async function ensureDatasetLoaded(id) {
    if (state.datasets[id]) return state.datasets[id];
    const resp = await fetch(`data/graph_${id}.json`);
    if (!resp.ok) throw new Error(`Impossible de charger data/graph_${id}.json`);
    const data = await resp.json();
    state.datasets[id] = data;
    return data;
  }

  function updateBadges() {
    ["fr", "all", "francophone"].forEach((id) => {
      const badge = document.getElementById(`count-${id}`);
      if (badge && state.datasets[id]) {
        badge.textContent = state.datasets[id].meta.node_count.toLocaleString("fr-FR");
      }
    });
  }

  async function loadVariant(id) {
    loadingOverlay.hidden = false;
    try {
      const data = await ensureDatasetLoaded(id);
      state.datasetId = id;
      state.currentData = data;
      state.selectedCommunity = null;
      btnResetComm.hidden = true;

      // Indexation rapide des nœuds et voisinages
      state.nodeMap.clear();
      state.inNeighbors.clear();
      state.outNeighbors.clear();

      for (const n of data.nodes) {
        state.nodeMap.set(n.id, n);
        state.inNeighbors.set(n.id, []);
        state.outNeighbors.set(n.id, []);
      }
      for (const e of data.edges) {
        if (state.outNeighbors.has(e.source) && state.inNeighbors.has(e.target)) {
          state.outNeighbors.get(e.source).push(e.target);
          state.inNeighbors.get(e.target).push(e.source);
        }
      }

      // Réglage du seuil par défaut adapté au corpus
      const defDeg = data.meta.default_min_degree || 3;
      state.minDegree = defDeg;
      minDegreeSlider.value = String(defDeg);
      minDegreeVal.textContent = String(defDeg);

      document.getElementById("dataset-subtitle").textContent = data.meta.subtitle;

      // Mise à jour des liens de téléchargement SVG / Gephi / CSV
      const dlSvg = document.getElementById("dl-svg");
      if (dlSvg) dlSvg.href = `exports/philosophes_${id}.svg`;
      document.getElementById("dl-gexf").href = `exports/philosophes_${id}.gexf`;
      document.getElementById("dl-csv").href = `exports/philosophes_${id}_edges.csv`;
      document.getElementById("dl-nodes-csv").href = `exports/philosophes_${id}_nodes.csv`;

      document.querySelectorAll(".ds-btn").forEach((btn) => {
        btn.classList.toggle("active", btn.dataset.dataset === id);
      });

      // Si le philosophe précédemment sélectionné existe aussi dans ce corpus, on le garde
      if (state.selectedNodeId && !state.nodeMap.has(state.selectedNodeId)) {
        closeInspector();
      } else if (state.selectedNodeId) {
        openInspector(state.selectedNodeId, false);
      }

      renderCommunityLegend();
      applyFilters();
      fitCameraToGraph();
      updateBadges();
    } catch (err) {
      console.error(err);
      document.getElementById("loading-msg").textContent =
        "Erreur de chargement des données. Exécutez d'abord scripts/fetch_wikidata.py puis scripts/build_graphs.py.";
      return;
    }
    loadingOverlay.hidden = true;
  }

  function renderCommunityLegend() {
    commListEl.innerHTML = "";
    if (!state.currentData) return;

    for (const c of state.currentData.communities) {
      const li = document.createElement("li");
      li.className = "comm-item";
      if (state.selectedCommunity !== null) {
        if (state.selectedCommunity === c.id) li.classList.add("selected");
        else li.classList.add("dimmed");
      }
      li.innerHTML = `
        <span class="comm-swatch" style="background:${c.color}"></span>
        <span class="comm-name" title="${c.label}">${c.label}</span>
        <span class="comm-count">${c.count}</span>
      `;
      li.addEventListener("click", () => {
        state.selectedCommunity = state.selectedCommunity === c.id ? null : c.id;
        btnResetComm.hidden = state.selectedCommunity === null;
        renderCommunityLegend();
        applyFilters();
      });
      commListEl.appendChild(li);
    }
  }

  function applyFilters() {
    if (!state.currentData) return;
    const minDeg = state.minDegree;
    const era = state.eraFilter;
    const comm = state.selectedCommunity;
    const selId = state.selectedNodeId;

    // Toujours garder visible le philosophe sélectionné et ses voisins directs s'il y en a un
    const pinned = new Set();
    if (selId && state.nodeMap.has(selId)) {
      pinned.add(selId);
    }

    const visNodes = [];
    const visSet = new Set();

    for (const n of state.currentData.nodes) {
      const passDeg = n.degree >= minDeg;
      const passEra = era === "ALL" || n.era === era;
      const passComm = comm === null || n.community === comm;

      if ((passDeg && passEra && passComm) || pinned.has(n.id)) {
        visNodes.push(n);
        visSet.add(n.id);
      }
    }

    // Trier par importance décroissante pour que les grands philosophes aient priorité d'étiquette
    visNodes.sort((a, b) => getNodeScore(b) - getNodeScore(a));

    const visEdges = [];
    const byColor = new Map();

    for (const e of state.currentData.edges) {
      if (visSet.has(e.source) && visSet.has(e.target)) {
        const srcNode = state.nodeMap.get(e.source);
        const tgtNode = state.nodeMap.get(e.target);
        const edgeObj = { src: srcNode, tgt: tgtNode, type: e.type };
        visEdges.push(edgeObj);
        const col = srcNode.color;
        if (!byColor.has(col)) byColor.set(col, []);
        byColor.get(col).push(edgeObj);
      }
    }

    state.visibleNodes = visNodes;
    state.visibleNodeSet = visSet;
    state.visibleEdges = visEdges;
    state.edgesByColor = byColor;

    document.getElementById("visible-nodes").textContent = visNodes.length.toLocaleString("fr-FR");
    document.getElementById("visible-edges").textContent = visEdges.length.toLocaleString("fr-FR");

    requestRender();
  }

  function getDpr() {
    return Math.min(window.devicePixelRatio || 1, 2);
  }

  function resizeCanvas() {
    const rect = stage.getBoundingClientRect();
    if (rect.width < 10 || rect.height < 10) return;
    const dpr = getDpr();
    const targetW = Math.min(8192, Math.max(1, Math.floor(rect.width * dpr)));
    const targetH = Math.min(8192, Math.max(1, Math.floor(rect.height * dpr)));
    if (canvas.width !== targetW || canvas.height !== targetH) {
      canvas.width = targetW;
      canvas.height = targetH;
      if (!state.hasFittedOnce && state.currentData) {
        fitCameraToGraph();
      }
      requestRender();
    }
  }

  function fitCameraToGraph() {
    const nodes = state.visibleNodes.length ? state.visibleNodes : (state.currentData ? state.currentData.nodes : []);
    if (!nodes.length) return;

    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const n of nodes) {
      if (n.x < minX) minX = n.x;
      if (n.x > maxX) maxX = n.x;
      if (n.y < minY) minY = n.y;
      if (n.y > maxY) maxY = n.y;
    }

    const rect = stage.getBoundingClientRect();
    const viewW = rect.width > 120 ? rect.width : Math.max(400, window.innerWidth - 310);
    const viewH = rect.height > 120 ? rect.height : Math.max(400, window.innerHeight - 62);
    const graphW = Math.max(50, maxX - minX);
    const graphH = Math.max(50, maxY - minY);
    const pad = 80;

    state.camX = (minX + maxX) / 2;
    state.camY = (minY + maxY) / 2;
    const computedScale = Math.min(
      Math.max(120, viewW - pad) / graphW,
      Math.max(120, viewH - pad) / graphH
    );
    state.camScale = Number.isFinite(computedScale) && computedScale > 0.05 ? computedScale : 0.75;
    state.wheelTargetScale = state.camScale;
    state.wheelAnimActive = false;
    if (rect.width > 120 && rect.height > 120) {
      state.hasFittedOnce = true;
    }
    requestRender();
  }

  function worldToScreen(wx, wy, viewW, viewH) {
    return [
      (wx - state.camX) * state.camScale + viewW * 0.5,
      (wy - state.camY) * state.camScale + viewH * 0.5,
    ];
  }

  function screenToWorld(sx, sy) {
    const rect = stage.getBoundingClientRect();
    return [
      (sx - rect.width * 0.5) / state.camScale + state.camX,
      (sy - rect.height * 0.5) / state.camScale + state.camY,
    ];
  }

  function animateCameraTo(wx, wy, targetScale) {
    const startX = state.camX;
    const startY = state.camY;
    const startScale = state.camScale;
    const endScale = Math.max(startScale, targetScale);
    const duration = 420;
    const t0 = performance.now();

    function step(now) {
      const p = Math.min(1, (now - t0) / duration);
      const ease = 1 - Math.pow(1 - p, 3);
      state.camX = startX + (wx - startX) * ease;
      state.camY = startY + (wy - startY) * ease;
      state.camScale = startScale + (endScale - startScale) * ease;
      state.wheelTargetScale = state.camScale;
      requestRender();
      if (p < 1) requestAnimationFrame(step);
    }
    requestAnimationFrame(step);
  }

  function markInteracting() {
    state.isInteracting = true;
    if (state.interactTimer) clearTimeout(state.interactTimer);
    state.interactTimer = setTimeout(() => {
      state.isInteracting = false;
      requestRender();
    }, 100);
  }

  function requestRender() {
    if (!state.needsRender) {
      state.needsRender = true;
      requestAnimationFrame(renderFrame);
    }
  }

  function drawEdgePath(context, x1, y1, x2, y2, curved) {
    context.moveTo(x1, y1);
    if (!curved) {
      context.lineTo(x2, y2);
      return null;
    }
    const dx = x2 - x1;
    const dy = y2 - y1;
    const mx = (x1 + x2) * 0.5 - dy * 0.16;
    const my = (y1 + y2) * 0.5 + dx * 0.16;
    context.quadraticCurveTo(mx, my, x2, y2);
    return [mx, my];
  }

  function drawArrowhead(context, fromX, fromY, toX, toY, radiusPx, arrowLen) {
    const angle = Math.atan2(toY - fromY, toX - fromX);
    const tipX = toX - Math.cos(angle) * radiusPx;
    const tipY = toY - Math.sin(angle) * radiusPx;
    context.moveTo(tipX, tipY);
    context.lineTo(
      tipX - arrowLen * Math.cos(angle - 0.42),
      tipY - arrowLen * Math.sin(angle - 0.42)
    );
    context.lineTo(
      tipX - arrowLen * Math.cos(angle + 0.42),
      tipY - arrowLen * Math.sin(angle + 0.42)
    );
    context.closePath();
  }

  function renderGraphOnContext(context, viewW, viewH, scaleFactor, isExport) {
    const isDark = state.theme === "dark";
    const bgColor = isDark ? "#090d16" : "#ffffff";
    context.fillStyle = bgColor;
    context.fillRect(0, 0, viewW, viewH);

    if (!state.currentData) return;

    const focusId = state.selectedNodeId || state.hoveredNodeId;
    const upstreamSet = new Set();
    const downstreamSet = new Set();
    if (focusId) {
      for (const u of state.inNeighbors.get(focusId) || []) upstreamSet.add(u);
      for (const v of state.outNeighbors.get(focusId) || []) downstreamSet.add(v);
    }

    const camScale = Math.max(0.05, state.camScale * scaleFactor);
    const curved = state.curvedEdges && (!state.isInteracting || isExport);
    const drawArrows = state.showArrows && (!state.isInteracting || isExport);

    // Boîte englobante écran pour le frustum culling
    const margin = 120 * scaleFactor;

    // 1. Dessin des arêtes groupées par couleur (très rapide sur Canvas 2D)
    if (!focusId) {
      context.globalAlpha = isDark ? 0.24 : 0.22;
      context.lineWidth = Math.max(0.55 * scaleFactor, Math.min(1.6 * scaleFactor, camScale * 0.32));

      for (const [col, edges] of state.edgesByColor.entries()) {
        context.strokeStyle = col;
        context.beginPath();
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          const x1 = (e.src.x - state.camX) * camScale + viewW * 0.5;
          const y1 = (e.src.y - state.camY) * camScale + viewH * 0.5;
          const x2 = (e.tgt.x - state.camX) * camScale + viewW * 0.5;
          const y2 = (e.tgt.y - state.camY) * camScale + viewH * 0.5;

          if (
            (x1 < -margin && x2 < -margin) ||
            (x1 > viewW + margin && x2 > viewW + margin) ||
            (y1 < -margin && y2 < -margin) ||
            (y1 > viewH + margin && y2 > viewH + margin)
          ) {
            continue;
          }
          drawEdgePath(context, x1, y1, x2, y2, curved);
        }
        context.stroke();

        // Flèches directionnelles quand le niveau de zoom le permet
        if (drawArrows && (camScale > 1.05 || isExport)) {
          context.fillStyle = col;
          context.globalAlpha = isDark ? 0.42 : 0.38;
          context.beginPath();
          const arrowLen = Math.max(3.5 * scaleFactor, Math.min(7.5 * scaleFactor, camScale * 1.4));
          for (let i = 0; i < edges.length; i++) {
            const e = edges[i];
            const x1 = (e.src.x - state.camX) * camScale + viewW * 0.5;
            const y1 = (e.src.y - state.camY) * camScale + viewH * 0.5;
            const x2 = (e.tgt.x - state.camX) * camScale + viewW * 0.5;
            const y2 = (e.tgt.y - state.camY) * camScale + viewH * 0.5;
            if (x2 < -40 || x2 > viewW + 40 || y2 < -40 || y2 > viewH + 40) continue;

            const dx = x2 - x1;
            const dy = y2 - y1;
            if (dx * dx + dy * dy < 360 * scaleFactor * scaleFactor) continue;
            const ctrlX = curved ? (x1 + x2) * 0.5 - dy * 0.16 : x1;
            const ctrlY = curved ? (y1 + y2) * 0.5 + dx * 0.16 : y1;
            const rTgt = Math.max(2 * scaleFactor, getNodeRadius(e.tgt) * Math.pow(camScale, 0.72) * 0.52);
            drawArrowhead(context, ctrlX, ctrlY, x2, y2, rTgt, arrowLen);
          }
          context.fill();
          context.globalAlpha = isDark ? 0.24 : 0.22;
        }
      }
    } else {
      // Mode focus : arêtes de fond estompées + arêtes d'influence amont/aval mises en lumière
      context.globalAlpha = isDark ? 0.045 : 0.05;
      context.strokeStyle = isDark ? "#64748b" : "#94a3b8";
      context.lineWidth = 0.6 * scaleFactor;
      context.beginPath();
      const activeEdges = [];

      for (let i = 0; i < state.visibleEdges.length; i++) {
        const e = state.visibleEdges[i];
        if (e.src.id === focusId || e.tgt.id === focusId) {
          activeEdges.push(e);
          continue;
        }
        const x1 = (e.src.x - state.camX) * camScale + viewW * 0.5;
        const y1 = (e.src.y - state.camY) * camScale + viewH * 0.5;
        const x2 = (e.tgt.x - state.camX) * camScale + viewW * 0.5;
        const y2 = (e.tgt.y - state.camY) * camScale + viewH * 0.5;
        context.moveTo(x1, y1);
        context.lineTo(x2, y2);
      }
      context.stroke();

      // Dessin des liens actifs du philosophe sélectionné
      const upColor = isDark ? "#fbbf24" : "#d97706";   // Maîtres (amont)
      const downColor = isDark ? "#34d399" : "#059669"; // Disciples (aval)

      context.globalAlpha = 0.88;
      context.lineWidth = 1.9 * scaleFactor;

      for (const e of activeEdges) {
        const isUpstream = e.tgt.id === focusId;
        const col = isUpstream ? upColor : downColor;
        const x1 = (e.src.x - state.camX) * camScale + viewW * 0.5;
        const y1 = (e.src.y - state.camY) * camScale + viewH * 0.5;
        const x2 = (e.tgt.x - state.camX) * camScale + viewW * 0.5;
        const y2 = (e.tgt.y - state.camY) * camScale + viewH * 0.5;

        context.strokeStyle = col;
        context.beginPath();
        const ctrl = drawEdgePath(context, x1, y1, x2, y2, true);
        context.stroke();

        if (state.showArrows) {
          const rTgt = Math.max(3 * scaleFactor, getNodeRadius(e.tgt) * Math.pow(camScale, 0.72) * 0.52);
          context.fillStyle = col;
          context.beginPath();
          drawArrowhead(
            context,
            ctrl ? ctrl[0] : x1,
            ctrl ? ctrl[1] : y1,
            x2,
            y2,
            rTgt,
            7.5 * scaleFactor
          );
          context.fill();
        }
      }
    }

    // 2. Dessin des nœuds (du plus petit au plus grand pour que les figures centrales soient au premier plan)
    context.globalAlpha = 1.0;
    const nodes = state.visibleNodes;
    const scalePow = Math.pow(camScale, 0.72) * 0.52;

    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const sx = (n.x - state.camX) * camScale + viewW * 0.5;
      const sy = (n.y - state.camY) * camScale + viewH * 0.5;
      if (sx < -60 || sx > viewW + 60 || sy < -60 || sy > viewH + 60) continue;

      const r = Math.max(1.8 * scaleFactor, getNodeRadius(n) * scalePow);
      const isFocused = focusId === n.id;
      const isNeighbor = focusId && (upstreamSet.has(n.id) || downstreamSet.has(n.id));

      if (focusId && !isFocused && !isNeighbor) {
        context.globalAlpha = isDark ? 0.12 : 0.14;
      } else if (state.highlightFrancophone && !n.is_francophone) {
        context.globalAlpha = 0.16;
      } else {
        context.globalAlpha = 0.93;
      }

      context.beginPath();
      context.arc(sx, sy, r, 0, Math.PI * 2);
      context.fillStyle = n.color;
      context.fill();

      // Anneau distinctif pour la sélection, les voisins ou les francophones surlignés
      if (isFocused || isNeighbor || (state.highlightFrancophone && n.is_francophone)) {
        context.lineWidth = (isFocused ? 2.8 : 1.7) * scaleFactor;
        if (isFocused) {
          context.strokeStyle = isDark ? "#ffffff" : "#111827";
        } else if (upstreamSet.has(n.id)) {
          context.strokeStyle = isDark ? "#fbbf24" : "#d97706";
        } else if (downstreamSet.has(n.id)) {
          context.strokeStyle = isDark ? "#34d399" : "#059669";
        } else {
          context.strokeStyle = isDark ? "#60a5fa" : "#1d4ed8";
        }
        context.stroke();
      }
    }

    // 3. Dessin intelligent des étiquettes (style Gephi/Coppelia : taille proportionnelle + anti-collision)
    context.globalAlpha = 1.0;
    context.textAlign = "center";
    context.textBaseline = "middle";

    const placedBoxes = [];
    const maxLabels = isExport ? 420 : 210;
    let drawnLabels = 0;

    for (let i = 0; i < nodes.length; i++) {
      if (drawnLabels >= maxLabels) break;
      const n = nodes[i];
      const isFocused = focusId === n.id;
      const isNeighbor = focusId && (upstreamSet.has(n.id) || downstreamSet.has(n.id));

      if (focusId && !isFocused && !isNeighbor) continue;
      if (state.highlightFrancophone && !n.is_francophone && !isFocused) continue;

      const sx = (n.x - state.camX) * camScale + viewW * 0.5;
      const sy = (n.y - state.camY) * camScale + viewH * 0.5;
      if (sx < 20 || sx > viewW - 20 || sy < 15 || sy > viewH - 15) continue;

      const r = Math.max(1.8 * scaleFactor, getNodeRadius(n) * scalePow);
      // Seuil dynamique : plus on zoome, plus les philosophes secondaires révèlent leur nom
      if (!isFocused && !isNeighbor && r < 4.3 * scaleFactor && camScale < 2.3 * scaleFactor) {
        continue;
      }

      const fontSize = Math.max(
        9.5 * scaleFactor,
        Math.min(27 * scaleFactor, (6.8 + getNodeRadius(n) * 0.72) * Math.pow(camScale, 0.45) * 0.78)
      );

      // Estimation rapide de la boîte de texte avant measureText
      const estW = n.label.length * fontSize * 0.56 + 8 * scaleFactor;
      const estH = fontSize * 1.18;
      const boxLeft = sx - estW * 0.5;
      const boxRight = sx + estW * 0.5;
      const boxTop = sy - estH * 0.5;
      const boxBottom = sy + estH * 0.5;

      let collides = false;
      if (!isFocused) {
        for (let b = 0; b < placedBoxes.length; b++) {
          const pb = placedBoxes[b];
          if (boxLeft < pb[2] && boxRight > pb[0] && boxTop < pb[3] && boxBottom > pb[1]) {
            collides = true;
            break;
          }
        }
      }
      if (collides) continue;

      placedBoxes.push([boxLeft, boxTop, boxRight, boxBottom]);
      drawnLabels++;

      const weight = isFocused || getNodeRadius(n) > 11 ? "700" : "600";
      context.font = `${weight} ${fontSize.toFixed(1)}px "Inter", "Segoe UI", sans-serif`;

      // Halo de lisibilité autour des lettres (comme dans Gephi / cartographie)
      context.lineJoin = "round";
      context.lineWidth = Math.max(2.4 * scaleFactor, fontSize * 0.22);
      context.strokeStyle = isDark ? "rgba(9, 13, 22, 0.88)" : "rgba(255, 255, 255, 0.88)";
      context.strokeText(n.label, sx, sy);

      context.fillStyle = isDark ? "#f8fafc" : "#111827";
      context.fillText(n.label, sx, sy);
    }
  }

  function renderFrame() {
    state.needsRender = false;
    const dpr = getDpr();
    renderGraphOnContext(ctx, canvas.width, canvas.height, dpr, false);
  }

  // Détection du philosophe sous le curseur
  function pickNodeAtScreen(sx, sy) {
    const rect = stage.getBoundingClientRect();
    const camScale = state.camScale;
    const scalePow = Math.pow(camScale, 0.72) * 0.52;

    for (let i = 0; i < state.visibleNodes.length; i++) {
      const n = state.visibleNodes[i];
      const nx = (n.x - state.camX) * camScale + rect.width * 0.5;
      const ny = (n.y - state.camY) * camScale + rect.height * 0.5;
      const r = Math.max(5, getNodeRadius(n) * scalePow + 3);
      const dx = sx - nx;
      const dy = sy - ny;
      if (dx * dx + dy * dy <= r * r) {
        return n;
      }
    }
    return null;
  }

  // Ouverture de la fiche latérale + requête résumé Wikipédia FR en direct
  async function openInspector(nodeId, centerCamera = false) {
    const n = state.nodeMap.get(nodeId);
    if (!n) return;

    state.selectedNodeId = nodeId;
    rightPanel.hidden = false;

    document.getElementById("insp-era").textContent = n.era;
    document.getElementById("insp-name").textContent = n.label;
    document.getElementById("insp-dates").textContent = formatLifespan(n);
    document.getElementById("insp-desc").textContent = n.description || "Philosophe référencé sur Wikidata.";

    document.getElementById("insp-out").textContent = n.out_degree;
    document.getElementById("insp-in").textContent = n.in_degree;
    document.getElementById("insp-deg").textContent = n.degree;

    const wikiLink = document.getElementById("insp-wiki-link");
    wikiLink.href = n.wiki_url;
    wikiLink.textContent = n.has_fr_wiki ? "Article Wikipédia FR ↗" : "Fiche encyclopédique ↗";

    document.getElementById("insp-wd-link").href = `https://www.wikidata.org/wiki/${n.id}`;

    // Portrait
    const portraitWrap = document.getElementById("insp-portrait-wrap");
    const portraitImg = document.getElementById("insp-portrait");
    if (n.image) {
      // Utiliser une vignette Wikimedia 320px rapide à charger
      const imgUrl = n.image.includes("Special:FilePath")
        ? `${n.image}?width=320`
        : n.image;
      portraitImg.src = imgUrl;
      portraitWrap.hidden = false;
      portraitImg.onerror = () => { portraitWrap.hidden = true; };
    } else {
      portraitWrap.hidden = true;
    }

    // Tags pays / courants / langues
    const tagsEl = document.getElementById("insp-tags");
    tagsEl.innerHTML = "";
    [...(n.movements || []), ...(n.countries || []), ...(n.languages || [])].slice(0, 8).forEach((t) => {
      const span = document.createElement("span");
      span.className = "meta-pill";
      span.textContent = t;
      tagsEl.appendChild(span);
    });

    // Listes amont (maîtres) et aval (influencés)
    const upIds = (state.inNeighbors.get(nodeId) || [])
      .map((id) => state.nodeMap.get(id))
      .filter(Boolean)
      .sort((a, b) => b.degree - a.degree);

    const downIds = (state.outNeighbors.get(nodeId) || [])
      .map((id) => state.nodeMap.get(id))
      .filter(Boolean)
      .sort((a, b) => b.degree - a.degree);

    document.getElementById("count-upstream").textContent = upIds.length;
    document.getElementById("count-downstream").textContent = downIds.length;

    const fillList = (ulId, arr) => {
      const ul = document.getElementById(ulId);
      ul.innerHTML = "";
      if (!arr.length) {
        const empty = document.createElement("li");
        empty.style.cursor = "default";
        empty.style.color = "var(--text-muted)";
        empty.textContent = "Aucun lien répertorié dans ce corpus";
        ul.appendChild(empty);
        return;
      }
      arr.forEach((item) => {
        const li = document.createElement("li");
        li.innerHTML = `<span>${item.label}</span><span class="comm-count">${formatYear(item.birth_year)}</span>`;
        li.addEventListener("click", () => {
          openInspector(item.id, true);
        });
        ul.appendChild(li);
      });
    };

    fillList("list-upstream", upIds);
    fillList("list-downstream", downIds);

    applyFilters();
    if (centerCamera) {
      animateCameraTo(n.x, n.y, 2.2);
    }

    // Récupération asynchrone de l'extrait Wikipédia FR (si disponible en ligne)
    const extractEl = document.getElementById("insp-extract");
    extractEl.hidden = true;
    if (n.wiki_url && n.wiki_url.includes("wikipedia.org/wiki/")) {
      try {
        const urlObj = new URL(n.wiki_url);
        const titleSlug = urlObj.pathname.split("/wiki/")[1];
        const apiRest = `${urlObj.origin}/api/rest_v1/page/summary/${titleSlug}`;
        const r = await fetch(apiRest);
        if (r.ok && state.selectedNodeId === nodeId) {
          const summary = await r.json();
          if (summary.extract) {
            extractEl.textContent = summary.extract;
            extractEl.hidden = false;
          }
        }
      } catch (_) {
        // Hors-ligne : on conserve simplement la description Wikidata locale
      }
    }
  }

  function closeInspector() {
    state.selectedNodeId = null;
    rightPanel.hidden = true;
    applyFilters();
  }

  // Export Poster PNG Haute Définition (3840 × 2400) avec cartouche de titre et légende
  function exportHighResPNG() {
    if (!state.currentData) return;
    const expCanvas = document.createElement("canvas");
    const W = 3840;
    const H = 2400;
    expCanvas.width = W;
    expCanvas.height = H;
    const ectx = expCanvas.getContext("2d", { alpha: false });

    const rect = stage.getBoundingClientRect();
    const scaleFactor = Math.min(W / Math.max(1, rect.width), H / Math.max(1, rect.height));

    renderGraphOnContext(ectx, W, H, scaleFactor, true);

    const titleText = `Influence des philosophes — ${state.currentData.meta.title}`;
    const subText = `${state.visibleNodes.length} philosophes affichés · ${state.visibleEdges.length} relations d'influence (seuil ≥ ${state.minDegree}) · Source : Wikidata`;

    ectx.font = '700 40px "Inter", "Segoe UI", sans-serif';
    const w1 = ectx.measureText(titleText).width;
    ectx.font = '500 25px "Inter", "Segoe UI", sans-serif';
    const w2 = ectx.measureText(subText).width;
    const boxW = Math.ceil(Math.max(w1, w2) + 84);

    // Cartouche éditorial en bas à gauche dimensionné dynamiquement
    const isDark = state.theme === "dark";
    ectx.fillStyle = isDark ? "rgba(9, 13, 22, 0.88)" : "rgba(255, 255, 255, 0.9)";
    ectx.fillRect(48, H - 206, boxW, 158);
    ectx.strokeStyle = isDark ? "#27324b" : "#d6d3c9";
    ectx.lineWidth = 2;
    ectx.strokeRect(48, H - 206, boxW, 158);

    ectx.textAlign = "left";
    ectx.textBaseline = "top";
    ectx.fillStyle = isDark ? "#f8fafc" : "#111827";
    ectx.font = '700 40px "Inter", "Segoe UI", sans-serif';
    ectx.fillText(titleText, 78, H - 182);

    ectx.fillStyle = isDark ? "#94a3b8" : "#4b5563";
    ectx.font = '500 25px "Inter", "Segoe UI", sans-serif';
    ectx.fillText(subText, 78, H - 118);

    const link = document.createElement("a");
    link.download = `graphe-philosophes-${state.datasetId}.png`;
    link.href = expCanvas.toDataURL("image/png");
    link.click();
  }

  function escapeXml(str) {
    return String(str || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&apos;");
  }

  // Export vectoriel SVG autonome (calques séparés : arêtes, flèches, nœuds, étiquettes cherchables et cartouche)
  function exportVectorSVG() {
    if (!state.currentData) return;

    const W = 2400;
    const H = 1600;
    const rect = stage.getBoundingClientRect();
    const scaleFactor = Math.min(W / Math.max(1, rect.width), H / Math.max(1, rect.height));
    const camScale = Math.max(0.05, state.camScale * scaleFactor);
    const scalePow = Math.pow(camScale, 0.72) * 0.52;

    const isDark = state.theme === "dark";
    const bgColor = isDark ? "#090d16" : "#ffffff";
    const textFill = isDark ? "#f8fafc" : "#111827";
    const textHalo = isDark ? "#090d16" : "#ffffff";
    const curved = state.curvedEdges;

    const focusId = state.selectedNodeId;
    const upstreamSet = new Set();
    const downstreamSet = new Set();
    if (focusId) {
      for (const u of state.inNeighbors.get(focusId) || []) upstreamSet.add(u);
      for (const v of state.outNeighbors.get(focusId) || []) downstreamSet.add(v);
    }

    const toXY = (wx, wy) => [
      (wx - state.camX) * camScale + W * 0.5,
      (wy - state.camY) * camScale + H * 0.5,
    ];

    const arrowPathCmd = (fromX, fromY, toX, toY, rTgt, arrowLen) => {
      const angle = Math.atan2(toY - fromY, toX - fromX);
      const tipX = toX - Math.cos(angle) * rTgt;
      const tipY = toY - Math.sin(angle) * rTgt;
      const ax1 = tipX - arrowLen * Math.cos(angle - 0.42);
      const ay1 = tipY - arrowLen * Math.sin(angle - 0.42);
      const ax2 = tipX - arrowLen * Math.cos(angle + 0.42);
      const ay2 = tipY - arrowLen * Math.sin(angle + 0.42);
      return `M${tipX.toFixed(1)},${tipY.toFixed(1)}L${ax1.toFixed(1)},${ay1.toFixed(1)}L${ax2.toFixed(1)},${ay2.toFixed(1)}Z`;
    };

    const edgeEls = [];
    const arrowEls = [];
    const margin = 150;

    if (!focusId) {
      const lineW = Math.max(0.6 * scaleFactor, Math.min(1.6 * scaleFactor, camScale * 0.32)).toFixed(2);
      const edgeOpacity = isDark ? "0.26" : "0.24";
      const arrowOpacity = isDark ? "0.45" : "0.40";
      const arrowLen = Math.max(3.8 * scaleFactor, Math.min(7.5 * scaleFactor, camScale * 1.4));

      for (const [col, edges] of state.edgesByColor.entries()) {
        const dParts = [];
        const aParts = [];
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          const [x1, y1] = toXY(e.src.x, e.src.y);
          const [x2, y2] = toXY(e.tgt.x, e.tgt.y);
          if (
            (x1 < -margin && x2 < -margin) ||
            (x1 > W + margin && x2 > W + margin) ||
            (y1 < -margin && y2 < -margin) ||
            (y1 > H + margin && y2 > H + margin)
          ) continue;

          const dx = x2 - x1;
          const dy = y2 - y1;
          let ctrlX = x1;
          let ctrlY = y1;
          if (curved) {
            ctrlX = (x1 + x2) * 0.5 - dy * 0.16;
            ctrlY = (y1 + y2) * 0.5 + dx * 0.16;
            dParts.push(`M${x1.toFixed(1)},${y1.toFixed(1)}Q${ctrlX.toFixed(1)},${ctrlY.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`);
          } else {
            dParts.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`);
          }

          if (state.showArrows && dx * dx + dy * dy >= 300 * scaleFactor * scaleFactor) {
            const rTgt = Math.max(2 * scaleFactor, getNodeRadius(e.tgt) * scalePow);
            aParts.push(arrowPathCmd(ctrlX, ctrlY, x2, y2, rTgt, arrowLen));
          }
        }
        if (dParts.length) {
          edgeEls.push(`<path d="${dParts.join("")}" stroke="${col}" stroke-width="${lineW}" stroke-opacity="${edgeOpacity}" fill="none"/>`);
        }
        if (aParts.length) {
          arrowEls.push(`<path d="${aParts.join("")}" fill="${col}" fill-opacity="${arrowOpacity}"/>`);
        }
      }
    } else {
      const bgParts = [];
      const activeEdges = [];
      for (const e of state.visibleEdges) {
        if (e.src.id === focusId || e.tgt.id === focusId) {
          activeEdges.push(e);
          continue;
        }
        const [x1, y1] = toXY(e.src.x, e.src.y);
        const [x2, y2] = toXY(e.tgt.x, e.tgt.y);
        bgParts.push(`M${x1.toFixed(1)},${y1.toFixed(1)}L${x2.toFixed(1)},${y2.toFixed(1)}`);
      }
      if (bgParts.length) {
        edgeEls.push(`<path d="${bgParts.join("")}" stroke="${isDark ? "#64748b" : "#94a3b8"}" stroke-width="${(0.6 * scaleFactor).toFixed(2)}" stroke-opacity="0.06" fill="none"/>`);
      }

      const upColor = isDark ? "#fbbf24" : "#d97706";
      const downColor = isDark ? "#34d399" : "#059669";
      for (const e of activeEdges) {
        const isUpstream = e.tgt.id === focusId;
        const col = isUpstream ? upColor : downColor;
        const [x1, y1] = toXY(e.src.x, e.src.y);
        const [x2, y2] = toXY(e.tgt.x, e.tgt.y);
        const dx = x2 - x1;
        const dy = y2 - y1;
        const ctrlX = (x1 + x2) * 0.5 - dy * 0.16;
        const ctrlY = (y1 + y2) * 0.5 + dx * 0.16;
        edgeEls.push(
          `<path d="M${x1.toFixed(1)},${y1.toFixed(1)}Q${ctrlX.toFixed(1)},${ctrlY.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" stroke="${col}" stroke-width="${(1.9 * scaleFactor).toFixed(2)}" stroke-opacity="0.88" fill="none"/>`
        );
        if (state.showArrows) {
          const rTgt = Math.max(3 * scaleFactor, getNodeRadius(e.tgt) * scalePow);
          arrowEls.push(`<path d="${arrowPathCmd(ctrlX, ctrlY, x2, y2, rTgt, 7.5 * scaleFactor)}" fill="${col}" fill-opacity="0.9"/>`);
        }
      }
    }

    // Nœuds vectoriels
    const nodeEls = [];
    const nodes = state.visibleNodes;
    for (let i = nodes.length - 1; i >= 0; i--) {
      const n = nodes[i];
      const [sx, sy] = toXY(n.x, n.y);
      if (sx < -60 || sx > W + 60 || sy < -60 || sy > H + 60) continue;

      const r = Math.max(1.8 * scaleFactor, getNodeRadius(n) * scalePow);
      const isFocused = focusId === n.id;
      const isNeighbor = focusId && (upstreamSet.has(n.id) || downstreamSet.has(n.id));

      let opacity = "0.93";
      if (focusId && !isFocused && !isNeighbor) opacity = "0.14";
      else if (state.highlightFrancophone && !n.is_francophone) opacity = "0.16";

      let strokeAttr = "";
      if (isFocused || isNeighbor || (state.highlightFrancophone && n.is_francophone)) {
        const sw = ((isFocused ? 2.8 : 1.7) * scaleFactor).toFixed(2);
        const sc = isFocused
          ? (isDark ? "#ffffff" : "#111827")
          : upstreamSet.has(n.id)
            ? (isDark ? "#fbbf24" : "#d97706")
            : downstreamSet.has(n.id)
              ? (isDark ? "#34d399" : "#059669")
              : (isDark ? "#60a5fa" : "#1d4ed8");
        strokeAttr = ` stroke="${sc}" stroke-width="${sw}"`;
      }
      nodeEls.push(
        `<circle cx="${sx.toFixed(1)}" cy="${sy.toFixed(1)}" r="${r.toFixed(2)}" fill="${n.color}" fill-opacity="${opacity}"${strokeAttr}><title>${escapeXml(n.label)} (${n.degree} liens)</title></circle>`
      );
    }

    // Étiquettes vectorielles (texte réel cherchable Ctrl+F et éditable dans Inkscape / Illustrator)
    const labelEls = [];
    const placedBoxes = [];
    let drawnLabels = 0;
    const maxLabels = 450;

    for (let i = 0; i < nodes.length; i++) {
      if (drawnLabels >= maxLabels) break;
      const n = nodes[i];
      const isFocused = focusId === n.id;
      const isNeighbor = focusId && (upstreamSet.has(n.id) || downstreamSet.has(n.id));

      if (focusId && !isFocused && !isNeighbor) continue;
      if (state.highlightFrancophone && !n.is_francophone && !isFocused) continue;

      const [sx, sy] = toXY(n.x, n.y);
      if (sx < 24 || sx > W - 24 || sy < 18 || sy > H - 18) continue;

      const r = Math.max(1.8 * scaleFactor, getNodeRadius(n) * scalePow);
      if (!isFocused && !isNeighbor && r < 3.6 * scaleFactor && camScale < 2.0 * scaleFactor) continue;

      const fontSize = Math.max(
        9.5 * scaleFactor,
        Math.min(26 * scaleFactor, (6.8 + getNodeRadius(n) * 0.72) * Math.pow(camScale, 0.45) * 0.78)
      );

      const estW = n.label.length * fontSize * 0.56 + 8 * scaleFactor;
      const estH = fontSize * 1.18;
      const box = [sx - estW * 0.5, sy - estH * 0.5, sx + estW * 0.5, sy + estH * 0.5];

      let collides = false;
      if (!isFocused) {
        for (let b = 0; b < placedBoxes.length; b++) {
          const pb = placedBoxes[b];
          if (box[0] < pb[2] && box[2] > pb[0] && box[1] < pb[3] && box[3] > pb[1]) {
            collides = true;
            break;
          }
        }
      }
      if (collides) continue;

      placedBoxes.push(box);
      drawnLabels++;

      const weight = isFocused || getNodeRadius(n) > 11 ? "700" : "600";
      const haloW = Math.max(2.4 * scaleFactor, fontSize * 0.22).toFixed(2);
      labelEls.push(
        `<text x="${sx.toFixed(1)}" y="${sy.toFixed(1)}" font-size="${fontSize.toFixed(1)}" font-weight="${weight}" stroke-width="${haloW}">${escapeXml(n.label)}</text>`
      );
    }

    const titleText = `Influence des philosophes — ${state.currentData.meta.title}`;
    const subText = `${state.visibleNodes.length} philosophes affichés · ${state.visibleEdges.length} relations d'influence (seuil ≥ ${state.minDegree}) · Source : Wikidata`;
    const boxW = Math.max(760, Math.ceil(Math.max(titleText.length * 14.5, subText.length * 9.5) + 64));

    const svgParts = [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" font-family="Inter, Segoe UI, system-ui, sans-serif">`,
      `  <rect width="${W}" height="${H}" fill="${bgColor}"/>`,
      `  <g id="edges">${edgeEls.join("")}</g>`,
      `  <g id="arrows">${arrowEls.join("")}</g>`,
      `  <g id="nodes">${nodeEls.join("")}</g>`,
      `  <g id="labels" text-anchor="middle" dominant-baseline="central" fill="${textFill}" stroke="${textHalo}" stroke-opacity="0.88" stroke-linejoin="round" style="paint-order: stroke fill;">`,
      `    ${labelEls.join("\n    ")}`,
      `  </g>`,
      `  <g id="legend" transform="translate(32, ${H - 134})">`,
      `    <rect width="${boxW}" height="102" rx="8" fill="${bgColor}" fill-opacity="0.9" stroke="${isDark ? "#27324b" : "#d6d3c9"}" stroke-width="1.5"/>`,
      `    <text x="22" y="38" font-size="25" font-weight="700" fill="${textFill}">${escapeXml(titleText)}</text>`,
      `    <text x="22" y="74" font-size="16" font-weight="500" fill="${isDark ? "#94a3b8" : "#4b5563"}">${escapeXml(subText)}</text>`,
      `  </g>`,
      `</svg>`,
    ];

    const blob = new Blob([svgParts.join("\n")], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.download = `influence-philosophes-${state.datasetId}.svg`;
    link.href = url;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  // Événements souris / molette sur le Canvas
  canvas.addEventListener("mousedown", (ev) => {
    state.wheelAnimActive = false;
    state.wheelTargetScale = state.camScale;
    state.isDragging = true;
    state.pointerMoved = false;
    state.dragStartX = ev.clientX;
    state.dragStartY = ev.clientY;
  });

  window.addEventListener("mousemove", (ev) => {
    const rect = stage.getBoundingClientRect();
    const sx = ev.clientX - rect.left;
    const sy = ev.clientY - rect.top;

    if (state.isDragging) {
      const dx = ev.clientX - state.dragStartX;
      const dy = ev.clientY - state.dragStartY;
      if (Math.abs(dx) > 3 || Math.abs(dy) > 3) state.pointerMoved = true;
      state.camX -= dx / state.camScale;
      state.camY -= dy / state.camScale;
      state.dragStartX = ev.clientX;
      state.dragStartY = ev.clientY;
      markInteracting();
      requestRender();
      return;
    }

    if (sx < 0 || sy < 0 || sx > rect.width || sy > rect.height) {
      tooltip.hidden = true;
      return;
    }

    const hit = pickNodeAtScreen(sx, sy);
    const hitId = hit ? hit.id : null;
    if (hitId !== state.hoveredNodeId) {
      state.hoveredNodeId = hitId;
      canvas.style.cursor = hit ? "pointer" : "grab";
      requestRender();
    }

    if (hit) {
      tooltip.hidden = false;
      tooltip.style.left = `${Math.min(rect.width - 250, sx + 14)}px`;
      tooltip.style.top = `${Math.min(rect.height - 90, sy + 14)}px`;
      tooltip.innerHTML = `
        <strong>${hit.label}</strong><br/>
        <span style="color:var(--text-muted)">${formatLifespan(hit)}</span><br/>
        <span>A influencé : <b>${hit.out_degree}</b> · Influencé par : <b>${hit.in_degree}</b></span>
      `;
    } else {
      tooltip.hidden = true;
    }
  });

  window.addEventListener("mouseup", (ev) => {
    if (!state.isDragging) return;
    state.isDragging = false;
    if (!state.pointerMoved) {
      const rect = stage.getBoundingClientRect();
      const sx = ev.clientX - rect.left;
      const sy = ev.clientY - rect.top;
      if (sx >= 0 && sy >= 0 && sx <= rect.width && sy <= rect.height) {
        const hit = pickNodeAtScreen(sx, sy);
        if (hit) openInspector(hit.id, false);
        else closeInspector();
      }
    }
  });

  function stepSmoothWheelZoom() {
    if (!state.wheelAnimActive || state.wheelTargetScale === null) return;
    const rect = stage.getBoundingClientRect();
    const diff = state.wheelTargetScale - state.camScale;

    if (Math.abs(diff) < 0.0008) {
      state.camScale = state.wheelTargetScale;
      state.wheelAnimActive = false;
    } else {
      state.camScale += diff * 0.25;
    }

    // Maintient le point survolé parfaitement fixe sous le curseur pendant l'interpolation
    state.camX = state.wheelAnchorWorldX - (state.wheelAnchorScreenX - rect.width * 0.5) / state.camScale;
    state.camY = state.wheelAnchorWorldY - (state.wheelAnchorScreenY - rect.height * 0.5) / state.camScale;

    markInteracting();
    requestRender();

    if (state.wheelAnimActive) {
      requestAnimationFrame(stepSmoothWheelZoom);
    }
  }

  function triggerSmoothZoomFactor(factor, sx, sy) {
    const rect = stage.getBoundingClientRect();
    const px = sx !== undefined ? sx : rect.width * 0.5;
    const py = sy !== undefined ? sy : rect.height * 0.5;

    const [wx, wy] = screenToWorld(px, py);
    state.wheelAnchorScreenX = px;
    state.wheelAnchorScreenY = py;
    state.wheelAnchorWorldX = wx;
    state.wheelAnchorWorldY = wy;

    const baseScale = state.wheelAnimActive && state.wheelTargetScale !== null
      ? state.wheelTargetScale
      : state.camScale;
    state.wheelTargetScale = Math.max(0.15, Math.min(24, baseScale * factor));

    if (!state.wheelAnimActive) {
      state.wheelAnimActive = true;
      requestAnimationFrame(stepSmoothWheelZoom);
    }
  }

  canvas.addEventListener(
    "wheel",
    (ev) => {
      ev.preventDefault();
      const rect = stage.getBoundingClientRect();
      const sx = ev.clientX - rect.left;
      const sy = ev.clientY - rect.top;

      // Normalisation selon le périphérique (pixels pavé tactile vs lignes molette souris)
      let delta = ev.deltaY;
      if (ev.deltaMode === 1) delta *= 32;
      else if (ev.deltaMode === 2) delta *= 240;

      // Plafonnement par événement et sensibilité douce (~6,5 % par cran de molette standard)
      const clampedDelta = Math.max(-130, Math.min(130, delta));
      const factor = Math.exp(-clampedDelta * 0.00062);

      triggerSmoothZoomFactor(factor, sx, sy);
    },
    { passive: false }
  );

  // Contrôles de l'interface
  document.querySelectorAll(".ds-btn").forEach((btn) => {
    btn.addEventListener("click", () => loadVariant(btn.dataset.dataset));
  });

  minDegreeSlider.addEventListener("input", () => {
    state.minDegree = parseInt(minDegreeSlider.value, 10);
    minDegreeVal.textContent = String(state.minDegree);
    applyFilters();
  });

  sizeMetricSelect.addEventListener("change", () => {
    state.sizeMetric = sizeMetricSelect.value;
    applyFilters();
  });

  eraFilterSelect.addEventListener("change", () => {
    state.eraFilter = eraFilterSelect.value;
    applyFilters();
  });

  chkCurved.addEventListener("change", () => {
    state.curvedEdges = chkCurved.checked;
    requestRender();
  });

  chkArrows.addEventListener("change", () => {
    state.showArrows = chkArrows.checked;
    requestRender();
  });

  chkOnlyFranco.addEventListener("change", () => {
    state.highlightFrancophone = chkOnlyFranco.checked;
    requestRender();
  });

  btnResetComm.addEventListener("click", () => {
    state.selectedCommunity = null;
    btnResetComm.hidden = true;
    renderCommunityLegend();
    applyFilters();
  });

  document.getElementById("btn-close-inspector").addEventListener("click", closeInspector);
  document.getElementById("btn-zoom-in").addEventListener("click", () => {
    triggerSmoothZoomFactor(1.2);
  });
  document.getElementById("btn-zoom-out").addEventListener("click", () => {
    triggerSmoothZoomFactor(1 / 1.2);
  });
  document.getElementById("btn-zoom-reset").addEventListener("click", fitCameraToGraph);

  document.getElementById("btn-theme").addEventListener("click", () => {
    state.theme = state.theme === "light" ? "dark" : "light";
    document.documentElement.setAttribute("data-theme", state.theme);
    document.getElementById("theme-label").textContent =
      state.theme === "light" ? "Thème sombre" : "Thème clair (Coppelia)";
    requestRender();
  });

  document.getElementById("btn-export-png").addEventListener("click", exportHighResPNG);
  document.getElementById("btn-export-svg").addEventListener("click", exportVectorSVG);

  // Recherche avec autocomplétion (insensible aux accents)
  function normalizeStr(s) {
    return (s || "")
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
  }

  searchInput.addEventListener("input", () => {
    const q = normalizeStr(searchInput.value.trim());
    searchClear.hidden = !q;
    if (!q || !state.currentData) {
      searchDropdown.hidden = true;
      return;
    }

    const matches = state.currentData.nodes
      .filter((n) => normalizeStr(n.label).includes(q))
      .sort((a, b) => {
        const aStarts = normalizeStr(a.label).startsWith(q) ? 1 : 0;
        const bStarts = normalizeStr(b.label).startsWith(q) ? 1 : 0;
        if (aStarts !== bStarts) return bStarts - aStarts;
        return b.degree - a.degree;
      })
      .slice(0, 12);

    searchDropdown.innerHTML = "";
    if (!matches.length) {
      const li = document.createElement("li");
      li.textContent = "Aucun philosophe trouvé dans ce corpus";
      li.style.color = "var(--text-muted)";
      searchDropdown.appendChild(li);
    } else {
      matches.forEach((m) => {
        const li = document.createElement("li");
        li.innerHTML = `
          <span><strong>${m.label}</strong></span>
          <span class="s-meta">${formatYear(m.birth_year)} · ${m.degree} liens</span>
        `;
        li.addEventListener("click", () => {
          searchInput.value = m.label;
          searchDropdown.hidden = true;
          openInspector(m.id, true);
        });
        searchDropdown.appendChild(li);
      });
    }
    searchDropdown.hidden = false;
  });

  searchClear.addEventListener("click", () => {
    searchInput.value = "";
    searchClear.hidden = true;
    searchDropdown.hidden = true;
  });

  document.addEventListener("click", (ev) => {
    if (!ev.target.closest(".search-box")) {
      searchDropdown.hidden = true;
    }
  });

  window.addEventListener("resize", resizeCanvas);
  if (typeof ResizeObserver !== "undefined") {
    new ResizeObserver(() => resizeCanvas()).observe(stage);
  }

  // Démarrage
  function boot() {
    resizeCanvas();
    updateBadges();
    loadVariant("fr");
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
  window.addEventListener("load", () => {
    resizeCanvas();
    fitCameraToGraph();
  });
})();
