# Build context: repository root (ChromVIS/)
# Usage:
#   Development : docker compose up
#   Production  : docker compose -f docker-compose.prod.yml up

# ── Base: install deps into a clean layer ────────────────────────────────────
FROM python:3.11-slim AS base

# pyBigWig links against libcurl at runtime
RUN apt-get update && apt-get install -y --no-install-recommends \
        build-essential \
        gcc \
        g++ \
        make \
        libcurl4 \
        libcurl4-openssl-dev \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /chromvis

COPY Backend/requirements.txt ./Backend/requirements.txt
RUN pip install --no-cache-dir -r Backend/requirements.txt

COPY Backend/ ./Backend/

# ── Development: hot-reload via uvicorn --reload ──────────────────────────────
FROM base AS dev

WORKDIR /chromvis/Backend
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--reload", "--host", "0.0.0.0", "--port", "8000"]

# ── Production: multiple workers, no reload ───────────────────────────────────
FROM base AS prod

WORKDIR /chromvis/Backend
EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000", "--workers", "4"]
