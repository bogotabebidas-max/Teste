#!/usr/bin/env bash
# Preparação inicial do VPS (Ubuntu 24.04) da Bogotá Bebidas.
# Rodar uma vez, como root, no terminal do navegador do hPanel.
# Pode ser executado de novo sem problemas (idempotente).
#
# O que faz:
#   1. Fuso horário America/Sao_Paulo e atualização do sistema
#   2. Atualizações de segurança automáticas
#   3. Firewall (UFW): libera só SSH (22), HTTP (80) e HTTPS (443)
#   4. Fail2ban: bloqueia IPs que tentam adivinhar senha no SSH
#   5. Docker + Docker Compose (onde o sistema vai rodar)
#   6. Usuário "deploy" e pasta /opt/bogota para os deploys automáticos
#   7. Chave SSH do deploy automático (GitHub Actions)
#
# Não altera a senha do root nem desliga o login por senha.

set -euo pipefail

DEPLOY_USER="deploy"
APP_DIR="/opt/bogota"
KEY_FILE="/home/${DEPLOY_USER}/.ssh/github_actions"

log() { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }

if [ "$(id -u)" -ne 0 ]; then
  echo "Rode como root." >&2
  exit 1
fi

export DEBIAN_FRONTEND=noninteractive
export NEEDRESTART_MODE=a

log "1/7 Fuso horário e atualização do sistema"
timedatectl set-timezone America/Sao_Paulo
apt-get update -y
apt-get -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade -y
apt-get install -y ca-certificates curl gnupg ufw fail2ban unattended-upgrades git

log "2/7 Atualizações de segurança automáticas"
cat > /etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
EOF

log "3/7 Firewall"
ufw default deny incoming
ufw default allow outgoing
ufw allow 22/tcp
ufw allow 80/tcp
ufw allow 443/tcp
ufw --force enable

log "4/7 Fail2ban"
cat > /etc/fail2ban/jail.local <<'EOF'
[sshd]
enabled  = true
maxretry = 5
findtime = 10m
bantime  = 1h
EOF
systemctl enable --now fail2ban
systemctl restart fail2ban

log "5/7 Docker"
if ! command -v docker >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  . /etc/os-release
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" \
    > /etc/apt/sources.list.d/docker.list
  apt-get update -y
  apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
systemctl enable --now docker
# Logs do Docker com tamanho limitado, para não encher o disco
if [ ! -f /etc/docker/daemon.json ]; then
  cat > /etc/docker/daemon.json <<'EOF'
{ "log-driver": "json-file", "log-opts": { "max-size": "10m", "max-file": "3" } }
EOF
  systemctl restart docker
fi

log "6/7 Usuário de deploy e pasta da aplicação"
if ! id "${DEPLOY_USER}" >/dev/null 2>&1; then
  adduser --disabled-password --gecos "" "${DEPLOY_USER}"
fi
usermod -aG docker "${DEPLOY_USER}"
mkdir -p "${APP_DIR}"
chown -R "${DEPLOY_USER}:${DEPLOY_USER}" "${APP_DIR}"

log "7/7 Chave SSH do deploy automático"
install -d -m 700 -o "${DEPLOY_USER}" -g "${DEPLOY_USER}" "/home/${DEPLOY_USER}/.ssh"
if [ ! -f "${KEY_FILE}" ]; then
  sudo -u "${DEPLOY_USER}" ssh-keygen -t ed25519 -N "" -C "github-actions-deploy" -f "${KEY_FILE}" >/dev/null
fi
AUTH="/home/${DEPLOY_USER}/.ssh/authorized_keys"
touch "${AUTH}"
grep -qxF "$(cat "${KEY_FILE}.pub")" "${AUTH}" || cat "${KEY_FILE}.pub" >> "${AUTH}"
chown "${DEPLOY_USER}:${DEPLOY_USER}" "${AUTH}"
chmod 600 "${AUTH}"

log "Pronto!"
echo "Docker:   $(docker --version)"
echo "Compose:  $(docker compose version)"
echo "Firewall: $(ufw status | head -1)"
echo
echo "Para ver a chave privada do deploy (vai para o GitHub, NUNCA para o chat):"
echo "  cat ${KEY_FILE}"
