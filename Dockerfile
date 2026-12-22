FROM node:24-bookworm-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates bubblewrap git openssh-client python3 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY server.js package.json ./
COPY lib/ ./lib/
COPY public/ ./public/
EXPOSE 8899
CMD ["node", "server.js"]
