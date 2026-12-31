# ==============================================================================
# Étape optionnelle : générateur Python (pour régénérer les données Wikidata)
# Utilisation : docker compose --profile generate run --rm generator
# ==============================================================================
FROM python:3.13-slim AS generator

WORKDIR /app
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

COPY scripts/ ./scripts/
COPY generate.py ./

CMD ["python", "-u", "generate.py"]

# ==============================================================================
# Image finale par défaut : serveur Web statique ultra-léger Nginx (~45 Mo)
# Utilisation : docker build -t graphe-philosophes . && docker run -p 8000:80 graphe-philosophes
# ==============================================================================
FROM nginx:1.27-alpine AS web

COPY docker/nginx.conf /etc/nginx/conf.d/default.conf

COPY index.html /usr/share/nginx/html/index.html
COPY assets/ /usr/share/nginx/html/assets/
COPY data/ /usr/share/nginx/html/data/
COPY exports/ /usr/share/nginx/html/exports/

EXPOSE 80

HEALTHCHECK --interval=30s --timeout=3s --start-period=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1/ || exit 1
