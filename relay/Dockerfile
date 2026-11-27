# Build from the repository root:
#   docker build -f relay/Dockerfile -t l2w-relay .
#   docker run -p 8080:8080 -e ALLOWED_ORIGINS=https://your-site.netlify.app l2w-relay
#
# The relay has no npm dependencies; it shares src/data/ with the web app.

FROM node:22-alpine
WORKDIR /app
# --chown: the relay runs as the unprivileged "node" user, so it must be able
# to read its files whatever permissions they had on the machine that built it.
COPY --chown=node:node src/data ./src/data
COPY --chown=node:node src/util ./src/util
COPY --chown=node:node relay ./relay
RUN printf '{"type":"module"}\n' > package.json
ENV NODE_ENV=production PORT=8080
EXPOSE 8080
USER node
HEALTHCHECK --interval=30s --timeout=5s CMD wget -qO- http://127.0.0.1:8080/live >/dev/null || exit 1
CMD ["node", "relay/server.mjs"]
