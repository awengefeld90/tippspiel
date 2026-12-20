FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/awengefeld90/tippspiel
WORKDIR /app
COPY app.mjs server.mjs ./
COPY public ./public
ARG APP_VERSION=""
ENV PORT=3000 DATA_DIR=/data TZ=Europe/Berlin APP_VERSION=$APP_VERSION
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.mjs"]
