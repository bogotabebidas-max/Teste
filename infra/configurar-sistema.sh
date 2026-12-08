#!/usr/bin/env bash
# Prepara o VPS para a versão com banco de dados. Rodar uma vez, como root:
#   bash <(curl -fsSL URL_DESTE_ARQUIVO)
# - cria /etc/bogota/app.env com a senha do banco (aleatória) e a senha
#   do administrador da central (você escolhe);
# - atualiza o script de deploy automático;
# - passa o servidor a seguir a branch do sistema.
set -euo pipefail

BRANCH="${BRANCH:-sistema/v1}"
RAW="https://raw.githubusercontent.com/bogotabebidas-max/Teste/${BRANCH}/infra/atualizar.sh"
ENV_APP=/etc/bogota/app.env

[ "$(id -u)" -eq 0 ] || { echo "Rode como root." >&2; exit 1; }

if [ -f "$ENV_APP" ]; then
  echo "Senhas já configuradas em $ENV_APP (mantidas)."
else
  echo
  echo "Crie a senha do administrador da central (usuário: admin)."
  echo "Mínimo de 10 caracteres. Ela não aparece enquanto você digita."
  while true; do
    read -rsp "Senha: " S1; echo
    read -rsp "Repita a senha: " S2; echo
    if [ "${#S1}" -lt 10 ]; then echo "Muito curta. Tente de novo."; continue; fi
    if [ "$S1" != "$S2" ]; then echo "As senhas não conferem. Tente de novo."; continue; fi
    break
  done
  DB_SENHA=$(openssl rand -hex 24)
  install -d -m 750 -o root -g deploy /etc/bogota
  umask 027
  cat > "$ENV_APP" <<ENV
POSTGRES_PASSWORD=${DB_SENHA}
PGPASSWORD=${DB_SENHA}
ADMIN_LOGIN=admin
ADMIN_SENHA=${S1}
ENV
  chgrp deploy "$ENV_APP"
  chmod 640 "$ENV_APP"
  unset S1 S2 DB_SENHA
  echo "Senhas salvas em $ENV_APP."
fi

curl -fsSL "$RAW" -o /usr/local/bin/bogota-atualizar
chmod 755 /usr/local/bin/bogota-atualizar
sed -i "s#^BRANCH=.*#BRANCH=${BRANCH}#" /etc/bogota-deploy.env
rm -f /opt/bogota/.implantado

echo
echo "Montando o sistema (banco de dados + API). Pode levar uns 3 minutos..."
systemctl start bogota-deploy.service || { echo; echo "Algo falhou. Veja os detalhes com:"; echo "  journalctl -u bogota-deploy -n 50"; exit 1; }
echo
docker ps --format 'table {{.Names}}\t{{.Status}}'
echo
echo "Pronto! Central: http://$(hostname -I | awk '{print $1}')/painel/  (usuário: admin)"
