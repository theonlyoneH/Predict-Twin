# Backend API (build context: repository root, it needs db/migrations next to backend/)
FROM node:22-alpine
WORKDIR /app/backend
COPY backend/package.json backend/package-lock.json ./
# tsx (a dev dependency) runs the TypeScript sources directly, as in development
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY backend/ ./
COPY db/migrations /app/db/migrations
ENV NODE_ENV=production PORT=4000 TWIN_DIR=/data/twins
RUN mkdir -p /data/twins /app/pki && chown -R node:node /data /app
USER node
EXPOSE 4000
HEALTHCHECK --interval=10s --timeout=3s --retries=12 CMD wget -qO- http://127.0.0.1:4000/api/auth/me >/dev/null || exit 1
CMD ["npx", "tsx", "src/index.ts"]
