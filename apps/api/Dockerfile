FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm install --workspaces --include-workspace-root

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api

RUN npm run build -w @askmydocs/shared && npm run build -w @askmydocs/api

RUN mkdir -p /data/files

EXPOSE 4000
CMD ["sh", "-c", "npm run db:migrate:prod -w @askmydocs/api && npm run start -w @askmydocs/api"]
