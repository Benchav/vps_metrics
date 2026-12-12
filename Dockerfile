FROM node:24-alpine

WORKDIR /app

# Copy root package and workspace config (including package-lock.json)
COPY package*.json ./

# Copy package.jsons for workspaces
COPY backend/package.json ./backend/
COPY frontend/package.json ./frontend/
COPY packages/shared/package.json ./packages/shared/

# Install dependencies deterministically
RUN npm ci

# Copy source code
COPY . .

# Build backend (TypeScript)
RUN npm run build -w backend

# Build frontend (React/Vite)
RUN npm run build -w frontend

# Production runtime only after builds (keeps devDependencies available for Vite/tsc)
ENV NODE_ENV=production

# Expose required port
EXPOSE 3012

# Docker/Coolify manage process restarts natively; no PM2 needed.
CMD ["node", "backend/dist/index.js"]
