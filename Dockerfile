FROM node:24-alpine

WORKDIR /app

# No npm dependencies are required — Kittytime only uses Node.js built-ins.
COPY package.json ./
COPY server.mjs ./
COPY src ./src
COPY public ./public
COPY data/languages.json ./data/languages.json
COPY scripts ./scripts

RUN mkdir -p /data && chown node:node /data
USER node

ENV NODE_ENV=production \
    PORT=3000 \
    HOST=0.0.0.0 \
    DATA_DIR=/data

VOLUME ["/data"]
EXPOSE 3000

CMD ["node", "server.mjs"]
