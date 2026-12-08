#!/usr/bin/env bash
# Roda no VPS a cada minuto (timer do systemd, usuário "deploy").
# Se a branch configurada tiver commit novo, atualiza e sobe os serviços.
# Só marca o commit como implantado se tudo subir sem erro; se falhar,
# tenta de novo no minuto seguinte.
set -euo pipefail

source /etc/bogota-deploy.env   # REPO_URL, BRANCH
REPO_DIR=/opt/bogota/repo
MARCA=/opt/bogota/.implantado

if [ ! -d "$REPO_DIR/.git" ]; then
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$REPO_DIR"
fi

cd "$REPO_DIR"
git remote set-url origin "$REPO_URL"
git fetch --depth 1 origin "$BRANCH" -q
NOVO=$(git rev-parse FETCH_HEAD)
FEITO=$(cat "$MARCA" 2>/dev/null || true)

[ "$NOVO" = "$FEITO" ] && exit 0

echo "Implantando $NOVO (anterior: ${FEITO:-nenhum})"
git reset --hard -q FETCH_HEAD
cd deploy
docker compose -p bogota pull -q --ignore-buildable
docker compose -p bogota up -d --build --remove-orphans
docker compose -p bogota ps
echo "$NOVO" > "$MARCA"
