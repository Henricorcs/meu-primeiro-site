# Minhas Finanças: servidor Node (sem dependências externas) + banco SQLite.
# No Easypanel: serviço App, build por Dockerfile, domínio apontando para a porta 3000
# e um volume montado em /data (onde fica o banco). Sem o volume, os dados somem a cada deploy.
FROM node:24-alpine

# su-exec: o contêiner começa como root só para acertar a dona da pasta /data e depois roda como "node"
RUN apk add --no-cache su-exec

WORKDIR /app
COPY package.json server.js docker-entrypoint.sh ./
COPY public ./public
RUN chmod +x docker-entrypoint.sh && mkdir -p /data && chown node:node /data

ENV NODE_ENV=production \
    PORT=3000 \
    DATA_DIR=/data \
    TRUST_PROXY=1

EXPOSE 3000
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/saude').then(r => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

ENTRYPOINT ["./docker-entrypoint.sh"]
CMD ["node", "--disable-warning=ExperimentalWarning", "server.js"]
