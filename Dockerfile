FROM node:22-alpine
LABEL org.opencontainers.image.source=https://github.com/awengefeld90/tippspiel
WORKDIR /app
COPY server.js ./
COPY public ./public
ENV PORT=3000 DATA_DIR=/data TZ=Europe/Berlin
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s CMD wget -qO- http://127.0.0.1:3000/healthz || exit 1
CMD ["node", "server.js"]
