FROM node:24-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY index.html model.mjs ./
COPY public ./public
COPY src ./src
RUN npm run build

FROM node:24-alpine
WORKDIR /app
ENV PORT=8080 PUBLIC_BIND=1 DATA_DIR=/data PRIVATE_DIR=/private REQUIRE_AUTH=1
RUN mkdir /data && chown node:node /data
COPY --from=build /app/dist ./dist
COPY server.mjs catalog.mjs feishu.mjs model.mjs seed.mjs ./
COPY examples/tasks.jsonl ./examples/tasks.jsonl
USER node
EXPOSE 8080
CMD ["node", "server.mjs"]
