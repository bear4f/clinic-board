FROM node:24-alpine
RUN apk add --no-cache tzdata
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
ARG APP_VERSION=dev
ENV NODE_ENV=production APP_VERSION=${APP_VERSION} DATA_DIR=/data PORT=8080 TZ=Asia/Shanghai
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s CMD wget -qO- http://127.0.0.1:8080/healthz >/dev/null || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "server/server.js"]
