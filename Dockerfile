# Notitiekluis: app + optioneel doorgeefluik, zonder afhankelijkheden.
FROM node:22-alpine
WORKDIR /srv
COPY app ./app
COPY server ./server
ENV PORT=8080
EXPOSE 8080
USER node
CMD ["node", "server/server.js"]
