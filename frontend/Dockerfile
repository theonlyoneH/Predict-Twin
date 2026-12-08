# Build the React app, serve it with nginx, which also proxies /api and /ws to the backend (same origin: the session
# cookie and the WebSocket need no CORS).
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY . .
RUN npm run build

FROM nginx:1.27-alpine
RUN apk add --no-cache openssl && rm -f /etc/nginx/conf.d/default.conf
# templates are filled in with environment variables (HTTPS_PORT) into conf.d at start
COPY nginx.conf.template /etc/nginx/templates/default.conf.template
COPY --chmod=755 docker/10-tls-cert.sh /docker-entrypoint.d/10-tls-cert.sh
COPY --from=build /app/dist /usr/share/nginx/html
ENV HTTPS_PORT=443
EXPOSE 80 443
