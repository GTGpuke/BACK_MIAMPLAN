# syntax=docker/dockerfile:1

# ---------- Étape 1 : build (TypeScript) ----------
FROM node:26-slim AS build
WORKDIR /app

# Aucun outil de compilation : bcrypt livre ses binaires précompilés (glibc et musl), et npm bloque
# les scripts d'installation (allowScripts du package.json). Rien ne se compile ici.

# Dépendances installées en premier (couche de cache séparée du code source).
COPY package.json package-lock.json ./
RUN npm ci

# Code source puis build (tsc vers dist/), enfin les seules dépendances de prod.
COPY . .
RUN npm run build
RUN npm prune --omit=dev

# ---------- Étape 2 : runtime (image minimale, exécutée en non-root) ----------
FROM node:26-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production

# Uniquement ce qui sert à l'exécution.
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json

# Le dossier des journaux doit exister dans l'image, au nom de l'utilisateur non-root « node » :
# Docker recopie son propriétaire dans le volume à la première utilisation. Créé seulement au
# montage, il appartiendrait à root et le conteneur ne pourrait rien y écrire.
RUN mkdir -p /app/logs && chown -R node:node /app/logs
USER node

EXPOSE 3000

# Surveillance interne (le port suit la variable PORT, 3000 par défaut).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "dist/server.js"]
