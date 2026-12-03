# Build context: Frontend/
#   Development : docker compose up (source mounted for HMR)
#   Production  : docker compose -f docker-compose.prod.yml up (static build served by Nginx)

# ── Base: dependencies ───────────────────────────────────────────────────────
FROM node:20-alpine AS base
WORKDIR /app
COPY package*.json ./
RUN npm ci

# ── Development: Vite dev server ─────────────────────────────────────────────
FROM base AS dev
COPY . .
EXPOSE 5173
CMD ["npm", "run", "dev"]

# ── Build: static assets ─────────────────────────────────────────────────────
FROM base AS build
# Empty means API URLs under the base path (/sail/api), which Nginx proxies to the backend
ARG VITE_API_URL=""
ENV VITE_API_URL=${VITE_API_URL}
COPY . .
RUN npm run build

# ── Production: Nginx ────────────────────────────────────────────────────────
FROM nginx:alpine AS prod
COPY --from=build /app/dist /usr/share/nginx/html
COPY nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
