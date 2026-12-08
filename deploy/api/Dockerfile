# Build context: pasta deploy/ (para copiar o catálogo inicial do site)
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY api/package.json api/package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY api/src ./src
COPY site/dados/produtos.json ./seed/produtos.json
USER node
EXPOSE 3000
CMD ["node", "src/server.js"]
