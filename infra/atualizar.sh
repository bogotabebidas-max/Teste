#!/usr/bin/env bash
# Roda no VPS a cada minuto (timer do systemd, usuário "deploy").
# Se houver commit novo na branch configurada, atualiza e sobe os serviços.
set -euo pipefail

source /etc/bogota-deploy.env   # REPO_URL, BRANCH
REPO_DIR=/opt/bogota/repo

if [ ! -d "$REPO_DIR/.git" ]; then
  git clone --depth 1 --branch "$BRANCH" "$REPO_URL" "$REPO_DIR"
  FORCE=1
fi

cd "$REPO_DIR"
git remote set-url origin "$REPO_URL"
git fetch --depth 1 origin "$BRANCH" -q
ATUAL=$(git rev-parse HEAD)
NOVO=$(git rev-parse FETCH_HEAD)

if [ "$ATUAL" != "$NOVO" ] || [ "${FORCE:-0}" = 1 ]; then
  echo "Atualizando $ATUAL -> $NOVO"
  git reset --hard -q FETCH_HEAD
  cd deploy
  docker compose -p bogota pull -q
  docker compose -p bogota up -d --remove-orphans
  docker compose -p bogota ps
fi
