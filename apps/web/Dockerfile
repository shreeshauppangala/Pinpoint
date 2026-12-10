FROM node:22-alpine AS base
WORKDIR /app

COPY package.json ./
COPY packages/shared/package.json packages/shared/package.json
COPY apps/api/package.json apps/api/package.json
COPY apps/web/package.json apps/web/package.json

RUN npm install --workspaces --include-workspace-root

COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web

ARG API_INTERNAL_URL=http://api:4000
ENV API_INTERNAL_URL=${API_INTERNAL_URL}

RUN npm run build -w @askmydocs/shared && npm run build -w @askmydocs/web

EXPOSE 3000
CMD ["npm", "run", "start", "-w", "@askmydocs/web"]
