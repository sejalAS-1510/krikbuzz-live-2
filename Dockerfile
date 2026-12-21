# Stage 1: Install workspace dependencies and build the React + Vite client
FROM node:24-bookworm-slim AS builder

WORKDIR /app

# Skip downloading MongoDB binaries for mongodb-memory-server during image builds
ENV MONGOMS_DISABLE_POSTINSTALL=1

# Copy root and workspace manifests before installing dependencies
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json

RUN npm ci --include=dev

# Copy required application source files (preserving workspace structure)
COPY client ./client
COPY server/src ./server/src

RUN npm run build && test -f client/dist/index.html

# Stage 2: Minimal production runtime image
FROM node:24-bookworm-slim AS production

WORKDIR /app

ENV NODE_ENV=production \
    PORT=8080

# Copy root and workspace manifests before installing production dependencies
COPY package.json package-lock.json ./
COPY client/package.json ./client/package.json
COPY server/package.json ./server/package.json

RUN npm ci --omit=dev && \
    node -e "import('bcrypt').then((m) => { if (typeof m.hash !== 'function') process.exit(1); })" && \
    test -x node_modules/.bin/cross-env

# Copy backend source and built frontend from the build stage
COPY --from=builder --chown=node:node /app/server/src ./server/src
COPY --from=builder --chown=node:node /app/client/dist ./client/dist

# Ensure non-root runtime user
USER node

EXPOSE 8080

CMD ["npm", "start"]
