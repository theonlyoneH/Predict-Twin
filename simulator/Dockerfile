# Motor simulator (default) and PCB/laser device emulator (command: npx tsx src/devices.ts)
FROM node:22-alpine
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund && npm cache clean --force
COPY . .
RUN chown -R node:node /app
USER node
EXPOSE 4840 4843
CMD ["npx", "tsx", "src/server.ts"]
