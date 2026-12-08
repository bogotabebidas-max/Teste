"use strict";
const crypto = require("node:crypto");
const { promisify } = require("node:util");

const scrypt = promisify(crypto.scrypt);
const DURACAO_SESSAO_MS = 12 * 60 * 60 * 1000; // 12 horas (um turno)

async function hashSenha(senha) {
  const sal = crypto.randomBytes(16);
  const chave = await scrypt(senha, sal, 64);
  return `scrypt$${sal.toString("hex")}$${chave.toString("hex")}`;
}

async function conferirSenha(senha, hash) {
  const [alg, salHex, chaveHex] = String(hash).split("$");
  if (alg !== "scrypt" || !salHex || !chaveHex) return false;
  const esperado = Buffer.from(chaveHex, "hex");
  const obtido = await scrypt(senha, Buffer.from(salHex, "hex"), esperado.length);
  return crypto.timingSafeEqual(esperado, obtido);
}

function novoToken() {
  return crypto.randomBytes(32).toString("base64url");
}

function lerCookies(req) {
  const saida = {};
  for (const parte of (req.headers.cookie || "").split(";")) {
    const i = parte.indexOf("=");
    if (i > 0) saida[parte.slice(0, i).trim()] = decodeURIComponent(parte.slice(i + 1).trim());
  }
  return saida;
}

function cookieSessao(token, maxAgeSeg) {
  const seguro = process.env.COOKIE_SEGURO === "1" ? "; Secure" : "";
  return `sessao=${token}; Path=/api; HttpOnly; SameSite=Strict; Max-Age=${maxAgeSeg}${seguro}`;
}

module.exports = { hashSenha, conferirSenha, novoToken, lerCookies, cookieSessao, DURACAO_SESSAO_MS };
