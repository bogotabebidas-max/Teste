"use strict";
// Áreas de entrega (taxa por bairro), pedido mínimo e o que fazer quando o
// bairro do cliente não está na lista.
const { pool } = require("./db");

const PADRAO = { pedidoMinimo: 0, foraDaArea: "combinar" }; // "combinar" | "recusar"
const FORA_DA_AREA = ["combinar", "recusar"];

async function config() {
  const { rows } = await pool.query("SELECT valor FROM configuracoes WHERE chave = 'entrega'");
  return { ...PADRAO, ...(rows[0] ? rows[0].valor : {}) };
}

async function salvarConfig(novo) {
  const atual = await config();
  const valor = { ...atual };
  if (novo.pedidoMinimo !== undefined) {
    const v = Number(novo.pedidoMinimo);
    if (!Number.isFinite(v) || v < 0 || v > 10000) throw Object.assign(new Error("Pedido mínimo inválido."), { status: 400 });
    valor.pedidoMinimo = Math.round(v * 100) / 100;
  }
  if (novo.foraDaArea !== undefined) {
    if (!FORA_DA_AREA.includes(novo.foraDaArea)) throw Object.assign(new Error("Opção inválida."), { status: 400 });
    valor.foraDaArea = novo.foraDaArea;
  }
  await pool.query(
    `INSERT INTO configuracoes (chave, valor, atualizado_em) VALUES ('entrega', $1, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`, [valor]);
  return valor;
}

async function areas(soAtivas) {
  const { rows } = await pool.query(
    `SELECT a.id, a.nome, a.taxa, a.tempo_min AS tempo, a.ativa,
            (SELECT count(*)::int FROM pedidos p WHERE p.area_id = a.id) AS pedidos
     FROM areas_entrega a ${soAtivas ? "WHERE a.ativa" : ""}
     ORDER BY a.nome COLLATE "C"`);
  // Ordena como gente (acentos e "N. Sra." no lugar certo)
  return rows.sort((a, b) => a.nome.localeCompare(b.nome, "pt-BR", { sensitivity: "base", numeric: true }));
}

// O que a loja precisa para o checkout
async function publico() {
  const [lista, cfg] = await Promise.all([areas(true), config()]);
  return {
    areas: lista.map(({ id, nome, taxa, tempo }) => ({ id, nome, taxa, tempo })),
    pedidoMinimo: cfg.pedidoMinimo,
    foraDaArea: cfg.foraDaArea,
  };
}

module.exports = { config, salvarConfig, areas, publico, FORA_DA_AREA };
