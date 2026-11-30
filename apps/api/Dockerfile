# Imagen de la API. Se construye desde la raíz: docker build -f apps/api/Dockerfile .
FROM node:24-slim

# Prisma necesita OpenSSL para aplicar las migraciones.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable

WORKDIR /app
COPY . .

# shortcut: conserva devDependencies porque la CLI de Prisma aplica las migraciones; separar si pesa.
RUN pnpm install --frozen-lockfile --filter "api..." \
  && pnpm --filter "api^..." --if-present run build \
  && pnpm --filter api db:generate \
  && pnpm --filter api build

ENV NODE_ENV=production
WORKDIR /app/apps/api
USER node
EXPOSE 3000
CMD ["node", "--enable-source-maps", "dist/main"]
