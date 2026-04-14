# Build context: Frontend/
# Usage:
#   Development : docker compose up  (mounts src/ for HMR)
#   Production  : docker compose -f docker-compose.prod.yml up  (Nginx static build)

# ── Base: install node dependencies ──────────────────────────────────────────
FROM node:20-alpine AS base

WORKDIR /app
COPY package*.json ./
RUN npm ci

# ── Development: Vite dev server with HMR ────────────────────────────────────
FROM base AS dev

COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev", "--", "--host", "0.0.0.0"]

# ── Build: compile static assets ─────────────────────────────────────────────
FROM base AS build

# VITE_API_URL="" means relative URLs are used, allowing Nginx to proxy /api/*
ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}

COPY . .
RUN npm run build

# ── Production: serve via Nginx ───────────────────────────────────────────────
FROM nginx:alpine AS prod

COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
