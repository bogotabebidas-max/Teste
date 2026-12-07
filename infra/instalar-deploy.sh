#!/usr/bin/env bash
# Instala o deploy automático no VPS. Rodar uma vez, como root.
# O servidor passa a buscar atualizações no GitHub a cada minuto.
set -euo pipefail

REPO_URL="${REPO_URL:-https://github.com/bogotabebidas-max/Teste.git}"
BRANCH="${BRANCH:-infra/setup-servidor}"
RAW="https://raw.githubusercontent.com/bogotabebidas-max/Teste/${BRANCH}/infra/atualizar.sh"

cat > /etc/bogota-deploy.env <<ENV
REPO_URL=${REPO_URL}
BRANCH=${BRANCH}
ENV
chmod 640 /etc/bogota-deploy.env
chgrp deploy /etc/bogota-deploy.env

curl -fsSL "$RAW" -o /usr/local/bin/bogota-atualizar
chmod 755 /usr/local/bin/bogota-atualizar

cat > /etc/systemd/system/bogota-deploy.service <<'UNIT'
[Unit]
Description=Bogota - atualiza o sistema a partir do GitHub
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=oneshot
User=deploy
ExecStart=/usr/local/bin/bogota-atualizar
UNIT

cat > /etc/systemd/system/bogota-deploy.timer <<'UNIT'
[Unit]
Description=Bogota - verifica atualizacoes a cada minuto

[Timer]
OnBootSec=30s
OnUnitActiveSec=60s

[Install]
WantedBy=timers.target
UNIT

systemctl daemon-reload
systemctl enable --now bogota-deploy.timer
systemctl start bogota-deploy.service

echo
echo "Pronto! Status:"
docker ps --format 'table {{.Names}}\t{{.Status}}\t{{.Ports}}'
echo
echo "Abra no navegador: http://$(hostname -I | awk '{print $1}')"
