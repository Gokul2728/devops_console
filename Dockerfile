FROM node:24-bookworm-slim
WORKDIR /app
RUN chown node:node /app
COPY --chown=node:node package.json package-lock.json ./
USER node
RUN npm ci --omit=dev --ignore-scripts
COPY --chown=node:node team ./team
COPY --chown=node:node server ./server
COPY --chown=node:node public ./public
ENV NODE_ENV=production OPSDECK_HOST=0.0.0.0 OPSDECK_PORT=8000
EXPOSE 8000
CMD ["node","team/start.mjs"]
