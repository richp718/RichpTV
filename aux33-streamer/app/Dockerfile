# Node.js from the official image, FFmpeg 6.1 from Ubuntu 24.04,
# plus Intel video-chip drivers so a Synology (or Intel server) can encode in hardware.
FROM node:22-bookworm-slim AS node

FROM ubuntu:24.04
RUN apt-get update \
 && DEBIAN_FRONTEND=noninteractive apt-get install -y --no-install-recommends ffmpeg fonts-dejavu-core ca-certificates tzdata \
    intel-media-va-driver i965-va-driver \
 && rm -rf /var/lib/apt/lists/*
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /app
COPY package.json Dockerfile ./
COPY src ./src
COPY public ./public
ENV NODE_ENV=production
EXPOSE 8080
CMD ["node", "src/launch.js"]
