# Build context: repository root
#   Development : docker compose up
#   Production  : docker compose -f docker-compose.prod.yml up

# ── Base: dependencies and source ────────────────────────────────────────────
FROM python:3.11-slim AS base

# pyBigWig compiles against libcurl
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        libcurl4-openssl-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /chromvis
COPY Backend/requirements.txt ./Backend/requirements.txt
RUN pip install --no-cache-dir -r Backend/requirements.txt
COPY Backend/ ./Backend/

WORKDIR /chromvis/Backend
EXPOSE 8000

# ── Development: hot reload ──────────────────────────────────────────────────
FROM base AS dev
CMD ["uvicorn", "app.main:app", "--reload", "--host", "0.0.0.0", "--port", "8000"]

# ── Production: multiple workers ─────────────────────────────────────────────
FROM base AS prod
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "4"]
