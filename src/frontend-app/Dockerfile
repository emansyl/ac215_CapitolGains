# React (Vite) client + Express back end. Build stage compiles the client; runtime stage has prod deps only.
FROM node:22-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY index.html vite.config.mjs ./
COPY client client
COPY shared shared
COPY public public
RUN npm run build

FROM node:22-slim
ENV NODE_ENV=production
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --no-audit --no-fund && npm cache clean --force
COPY server.js .
COPY server server
COPY shared shared
COPY openapi.yaml .
COPY --from=build /app/dist dist
EXPOSE 3000
CMD ["node", "server.js"]
