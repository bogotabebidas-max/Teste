#!/usr/bin/env bash
# Troca a senha de um usuário da central (padrão: admin) e desbloqueia o login.
# Rode no servidor:  sudo bash /opt/bogota/repo/infra/trocar-senha.sh [usuario]
# A senha é digitada aqui (não aparece na tela) e vai direto para o banco,
# já embaralhada (scrypt). As sessões abertas desse usuário são encerradas.
set -euo pipefail

USUARIO=$(echo "${1:-admin}" | tr '[:upper:]' '[:lower:]')
cd /opt/bogota/repo/deploy

while true; do
  read -rsp "Nova senha para \"$USUARIO\": " S1; echo
  read -rsp "Repita a senha: " S2; echo
  if [ "${#S1}" -lt 8 ]; then echo "Use pelo menos 8 caracteres."; continue; fi
  if [ "$S1" != "$S2" ]; then echo "As senhas não conferem. Tente de novo."; continue; fi
  break
done

printf '%s' "$S1" | docker compose -p bogota exec -T -e USUARIO="$USUARIO" api node -e '
const { pool } = require("/app/src/db");
const { hashSenha } = require("/app/src/auth");
(async () => {
  let senha = "";
  for await (const parte of process.stdin) senha += parte;
  const { rows } = await pool.query(
    "UPDATE usuarios SET senha_hash = $2, ativo = TRUE WHERE login = $1 RETURNING id", [process.env.USUARIO, await hashSenha(senha)]);
  if (!rows[0]) {
    const { rows: todos } = await pool.query("SELECT login FROM usuarios ORDER BY login");
    console.log("Usuário não encontrado. Usuários existentes: " + todos.map((u) => u.login).join(", "));
    process.exitCode = 1;
  } else {
    await pool.query("DELETE FROM sessoes WHERE usuario_id = $1", [rows[0].id]);
    console.log("Senha trocada. Entre na central com o usuário \"" + process.env.USUARIO + "\" e a nova senha.");
  }
  await pool.end();
})().catch((e) => { console.error("Erro: " + e.message); process.exit(1); });
'
unset S1 S2
# Libera o bloqueio de tentativas (fica na memória da API)
docker compose -p bogota restart api >/dev/null 2>&1 && echo "Bloqueio de tentativas liberado."
