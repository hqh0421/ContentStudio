FROM node:22-alpine

# 北京时间东八区：tzdata 供 SQLite 'localtime' 使用，TZ 供 Node Date 使用
RUN apk add --no-cache tzdata

WORKDIR /app
ENV NODE_ENV=production \
    NODE_NO_WARNINGS=1 \
    PORT=8787 \
    DATA_DIR=/data \
    TZ=Asia/Shanghai \
    APP_VERSION=0.4.13

COPY app/package.json app/package-lock.json ./
RUN npm ci --omit=dev

COPY app/server.js ./
COPY app/lib ./lib
COPY app/scripts ./scripts
COPY app/public ./public
COPY app/config ./config

RUN mkdir -p /data/media

EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:8787/api/health || exit 1

CMD ["node", "server.js"]
