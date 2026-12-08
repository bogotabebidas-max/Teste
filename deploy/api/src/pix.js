"use strict";
// Pix online no checkout.
// Modo "manual": gera o "Pix copia e cola" (BR Code do Banco Central) com a
// chave da loja, o valor e o nº do pedido; a loja confere no app do banco e
// confirma na central. Depois entra o modo "sicredi" (cobrança pela API do
// banco, com confirmação automática) usando a mesma interface: gerar().
const { pool } = require("./db");

const PADRAO = { ativo: false, modo: "manual", chave: "", nome: "", cidade: "SANTA MARIA" };
const MODOS = ["manual"]; // "sicredi" entra quando o banco liberar a API

class ErroPix extends Error { constructor(m) { super(m); this.status = 400; } }

async function config() {
  const { rows } = await pool.query("SELECT valor FROM configuracoes WHERE chave = 'pix'");
  return { ...PADRAO, ...(rows[0] ? rows[0].valor : {}) };
}

// ------------------------------------------------------------ validação
function cpfValido(d) {
  if (!/^\d{11}$/.test(d) || /^(\d)\1{10}$/.test(d)) return false;
  for (const n of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < n; i++) soma += Number(d[i]) * (n + 1 - i);
    if (((soma * 10) % 11) % 10 !== Number(d[n])) return false;
  }
  return true;
}

function tipoChave(chave) {
  const c = String(chave || "").trim();
  // 11 dígitos sem "+" nem parênteses: CPF se os dígitos verificadores batem
  if (/^[\d.\-]+$/.test(c) && cpfValido(c.replace(/\D/g, ""))) return { tipo: "CPF", valor: c.replace(/\D/g, "") };
  if (/^[\d./\-]+$/.test(c) && c.replace(/\D/g, "").length === 14) return { tipo: "CNPJ", valor: c.replace(/\D/g, "") };
  if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(c)) return { tipo: "E-mail", valor: c.toLowerCase() };
  if (/^\+?[\d\s()\-]+$/.test(c)) {
    let d = c.replace(/\D/g, "");
    if (d.length === 10 || d.length === 11) d = "55" + d;
    if (d.length === 12 || d.length === 13) return { tipo: "Celular", valor: "+" + d };
  }
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(c)) return { tipo: "Aleatória", valor: c.toLowerCase() };
  return null;
}

// O BR Code aceita só letras sem acento, números e alguns símbolos
const limpar = (s, max) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "")
  .replace(/[^A-Za-z0-9 .,\-]/g, "").replace(/\s+/g, " ").trim().toUpperCase().slice(0, max);

async function salvarConfig(b) {
  const atual = await config();
  const novo = { ...atual };
  if (b.chave !== undefined) {
    if (String(b.chave).trim() === "") novo.chave = "";
    else {
      const t = tipoChave(b.chave);
      if (!t) throw new ErroPix("Chave Pix inválida. Use CNPJ, CPF, e-mail, celular ou chave aleatória.");
      novo.chave = t.valor;
    }
  }
  if (b.nome !== undefined) novo.nome = limpar(b.nome, 25);
  if (b.cidade !== undefined) novo.cidade = limpar(b.cidade, 15);
  if (b.modo !== undefined) {
    if (!MODOS.includes(b.modo)) throw new ErroPix("Modo de Pix indisponível.");
    novo.modo = b.modo;
  }
  if (b.ativo !== undefined) novo.ativo = Boolean(b.ativo);
  if (novo.ativo && (!novo.chave || !novo.nome || !novo.cidade)) {
    throw new ErroPix("Para ligar o Pix online, preencha a chave, o nome de quem recebe e a cidade.");
  }
  await pool.query(
    `INSERT INTO configuracoes (chave, valor, atualizado_em) VALUES ('pix', $1, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`, [novo]);
  return novo;
}

// ------------------------------------------------------------- BR Code
const campo = (id, valor) => id + String(valor.length).padStart(2, "0") + valor;

function crc16(texto) {
  let crc = 0xffff;
  for (const byte of Buffer.from(texto, "utf8")) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, "0");
}

// "Pix copia e cola" estático com valor e identificador (txid)
function brCode({ chave, nome, cidade, valor, txid, descricao }) {
  const conta = campo("00", "br.gov.bcb.pix") + campo("01", chave) + (descricao ? campo("02", limpar(descricao, 40)) : "");
  const corpo = campo("00", "01")
    + campo("26", conta)
    + campo("52", "0000")
    + campo("53", "986")
    + campo("54", Number(valor).toFixed(2))
    + campo("58", "BR")
    + campo("59", limpar(nome, 25))
    + campo("60", limpar(cidade, 15))
    + campo("62", campo("05", String(txid).replace(/[^A-Za-z0-9]/g, "").slice(0, 25) || "***"))
    + "6304";
  return corpo + crc16(corpo);
}

// Gera a cobrança de um pedido. Retorna { txid, copiaECola, modo }.
async function gerar(cfg, pedido) {
  if (cfg.modo === "manual") {
    const txid = `BOGOTA${pedido.numero}`;
    return { modo: "manual", txid, copiaECola: brCode({ ...cfg, valor: pedido.total, txid, descricao: `Pedido ${pedido.numero}` }) };
  }
  throw new Error("Modo de Pix não implementado: " + cfg.modo);
}

// Para a central: o que mostrar (sem nada sensível; a chave Pix é pública)
function descrever(cfg) {
  const t = cfg.chave ? tipoChave(cfg.chave) : null;
  return { ...cfg, tipoChave: t ? t.tipo : "" };
}

module.exports = { config, salvarConfig, gerar, descrever, brCode, crc16, tipoChave, ErroPix };
