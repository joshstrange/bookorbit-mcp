FROM node:24-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM node:24-slim AS runtime
ARG VCS_REF=unknown
LABEL org.opencontainers.image.source="https://github.com/joshstrange/bookorbit-mcp" \
      org.opencontainers.image.revision="${VCS_REF}"
WORKDIR /app
ENV NODE_ENV=production MCP_HTTP_HOST=0.0.0.0 MCP_HTTP_PORT=8000 CACHE_DIR=/cache
COPY package.json package-lock.json ./
# The app files stay root-owned and world-readable; only the cache is
# writable, so the image runs as any non-root uid (e.g. user: "99:100").
# Optional dependencies stay: pdf.js needs @napi-rs/canvas's DOMMatrix to
# load in Node (and for Type3 font glyphs). Text extraction loads only
# pdfjs-dist/legacy/build/pdf.mjs, its worker, cmaps/ and standard_fonts/,
# so the modern build, viewer, image decoders, scripting sandbox, types and
# source maps are removed.
RUN npm ci --omit=dev && npm cache clean --force \
 && cd node_modules/pdfjs-dist \
 && rm -rf build web image_decoders types legacy/build/pdf.sandbox.* \
 && find . -name '*.map' -delete && cd /app \
 && mkdir -p /cache && chmod 1777 /cache
COPY --from=build /app/dist ./dist
USER node
EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.MCP_HTTP_PORT||8000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/http.js"]
