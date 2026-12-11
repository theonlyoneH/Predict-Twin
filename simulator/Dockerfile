# Motor simulator (default) and PCB/laser/level device emulator (command: npx tsx src/devices.ts)
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY . .
# pki/ is a volume in docker-compose.app.yml: create it here so the volume is owned by node
RUN mkdir -p /app/pki && chown -R node:node /app
USER node
EXPOSE 4840 4843
CMD ["npx", "tsx", "src/server.ts"]
