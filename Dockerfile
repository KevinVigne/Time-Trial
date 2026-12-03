# Image de développement commune au client et au serveur (monorepo à workspaces npm).
# Le code est monté en volume par docker-compose ; l'image n'apporte que les dépendances.
FROM node:22-alpine
WORKDIR /app

# Manifestes d'abord : la couche des dépendances n'est reconstruite que s'ils changent.
COPY package.json package-lock.json ./
COPY shared/package.json shared/
COPY client/package.json client/
COPY server/package.json server/
RUN npm ci

COPY . .
