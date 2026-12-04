# Stage 1: Build pure-client PQC M3E frontend (runs on build host arch)
FROM --platform=$BUILDPLATFORM node:24-alpine AS frontend-builder
RUN corepack enable || npm install -g pnpm
WORKDIR /src/frontend
COPY frontend/package.json frontend/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY frontend/ ./
RUN pnpm build

# Stage 2: Cross-compile static zero-disk Go relay binary natively
FROM --platform=$BUILDPLATFORM golang:1.27-alpine AS go-builder
ARG TARGETOS=linux
ARG TARGETARCH=amd64
ARG VERSION=dev
RUN apk add --no-cache ca-certificates && mkdir -p /data && chown 65534:65534 /data
WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download
COPY cmd/ ./cmd/
COPY internal/ ./internal/
COPY web/embed.go ./web/embed.go
COPY --from=frontend-builder /src/web/dist ./web/dist
RUN CGO_ENABLED=0 GOOS=$TARGETOS GOARCH=$TARGETARCH \
    go build -trimpath -ldflags="-s -w -X main.version=${VERSION}" \
    -o /star-message ./cmd/star-message

# Stage 3: Minimal scratch runtime (non-root, CA certs included for OIDC HTTPS)
FROM scratch
COPY --from=go-builder /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/
COPY --from=go-builder --chown=65534:65534 /data /data
COPY --from=go-builder /star-message /star-message
WORKDIR /data
EXPOSE 8443
USER 65534:65534
ENTRYPOINT ["/star-message"]
CMD ["-config", "/data/config.json", "-addr", ":8443"]
