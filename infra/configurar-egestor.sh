#!/usr/bin/env bash
# Guarda o token pessoal da API do eGestor no servidor e testa a conexão.
# Rodar como root:  bash <(curl -fsSL URL_DESTE_ARQUIVO)
# O token fica só em /etc/bogota/app.env (nunca no GitHub).
set -euo pipefail

ENV_APP=/etc/bogota/app.env
[ "$(id -u)" -eq 0 ] || { echo "Rode como root." >&2; exit 1; }
[ -f "$ENV_APP" ] || { echo "Rode antes o configurar-sistema.sh." >&2; exit 1; }

echo "Cole o token pessoal da API do eGestor e aperte Enter."
echo "(Ele não aparece na tela enquanto você cola.)"
read -rsp "Token: " TOKEN; echo
TOKEN=$(printf '%s' "$TOKEN" | tr -d '[:space:]')
[ -n "$TOKEN" ] || { echo "Nenhum token informado." >&2; exit 1; }

echo "Testando com o eGestor..."
RESP=$(curl -sS -m 30 -X POST https://api.egestor.com.br/api/oauth/access_token \
  -H "Content-Type: application/json" \
  --data "$(printf '{"grant_type":"personal","personal_token":"%s"}' "$TOKEN")" || true)

if printf '%s' "$RESP" | grep -q '"access_token"'; then
  sed -i '/^EGESTOR_TOKEN=/d' "$ENV_APP"
  printf 'EGESTOR_TOKEN=%s\n' "$TOKEN" >> "$ENV_APP"
  echo "Conexão com o eGestor OK. Token salvo no servidor."
else
  MSG=$(printf '%s' "$RESP" | sed -n 's/.*"errMsg":"\([^"]*\)".*/\1/p')
  echo "O eGestor recusou o token: ${MSG:-sem resposta}"
  echo "Nada foi salvo. Confira o token e rode de novo."
  exit 1
fi
unset TOKEN RESP
