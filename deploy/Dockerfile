FROM --platform=$BUILDPLATFORM node:24-alpine AS frontend
WORKDIR /ui
COPY ui/package*.json ./
COPY ui/bin/ ./bin/
COPY ui/patches/ ./patches/
RUN --mount=type=cache,target=/root/.npm npm ci --prefer-offline --no-audit --no-fund
COPY ui/ ./
RUN npm run build

FROM golang:1.26-alpine AS backend
RUN apk add --no-cache build-base git
WORKDIR /workspace
ARG GIT_SHA=1b46b977
ARG STUDIO_VERSION=0.62.0-studio.34
COPY . .
COPY --from=frontend /ui/build ./ui/build
RUN \
    --mount=type=cache,target=/root/.cache \
    --mount=type=cache,target=/go/pkg/mod \
    CGO_ENABLED=1 go build -trimpath -tags=netgo,sqlite_fts5 \
    -ldflags="-w -s -linkmode=external -X github.com/navidrome/navidrome/consts.gitSha=${GIT_SHA} -X github.com/navidrome/navidrome/consts.gitTag=${STUDIO_VERSION}" \
    -o /out/navidrome .

FROM deluan/navidrome@sha256:c4b5cb36a790b3eb63ca6a68bbe2fe149c2d7fa2e586f7a480e61db630e6664b
USER root
RUN apk add --no-cache nodejs
COPY --from=backend /out/navidrome /app/navidrome
COPY --from=frontend /ui/build /studio/ui/build
COPY deploy/server.mjs deploy/discovery.mjs deploy/discovery-providers.mjs deploy/discovery-spotify.mjs deploy/spotify-playback.mjs deploy/discovery-listenbrainz.mjs deploy/discovery-ranking.mjs deploy/discovery-history.mjs /studio/deploy/
ENV STUDIO_SUPERVISE=1 STUDIO_HOST=0.0.0.0 STUDIO_PORT=4533 STUDIO_UPSTREAM=http://127.0.0.1:4532
ENTRYPOINT ["node", "/studio/deploy/server.mjs"]
