#!/bin/sh
set -e

# Volume novo do Easypanel pode chegar com dono root: acerta e passa a rodar como o usuário "node"
if [ "$(id -u)" = "0" ]; then
  mkdir -p "$DATA_DIR"
  chown -R node:node "$DATA_DIR"
  exec su-exec node "$@"
fi

exec "$@"
