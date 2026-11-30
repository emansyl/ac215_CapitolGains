# Static front end + Express back end that searches pgvector.
FROM node:22-slim
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY server.js .
COPY server server
COPY public public
EXPOSE 3000
CMD ["node", "server.js"]
