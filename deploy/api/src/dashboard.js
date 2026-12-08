"use strict";
// Indicadores da central (aba Dashboard). Por enquanto lê só os pedidos do
// site; quando as vendas do eGestor/caixa entrarem, elas chegam pelo campo
// "canal" e aparecem aqui sem mudar a tela.
const { pool } = require("./db");

const FUSO = "America/Sao_Paulo";
const DIA = 86400000;

function hojeSP() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date());
}
const somarDias = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * DIA).toISOString().slice(0, 10);
const diasEntre = (a, b) => Math.round((Date.parse(b) - Date.parse(a)) / DIA) + 1;
const dataValida = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s || "") && !Number.isNaN(Date.parse(s));

// Período pedido pela tela: ?de=AAAA-MM-DD&ate=AAAA-MM-DD (padrão: últimos 30 dias)
function periodo(url) {
  const hoje = hojeSP();
  let ate = url.searchParams.get("ate");
  let de = url.searchParams.get("de");
  if (!dataValida(ate)) ate = hoje;
  if (!dataValida(de)) de = somarDias(ate, -29);
  if (de > ate) [de, ate] = [ate, de];
  if (diasEntre(de, ate) > 731) de = somarDias(ate, -730);
  const n = diasEntre(de, ate);
  return { de, ate, dias: n, anterior: { de: somarDias(de, -n), ate: somarDias(de, -1) } };
}

// Pedidos que contam como venda: tudo menos cancelado.
const DATA = `(p.criado_em AT TIME ZONE '${FUSO}')::date`;
const FONE = "regexp_replace(p.cliente_fone, '\\D', '', 'g')";

async function resumo(de, ate) {
  const { rows: [r] } = await pool.query(
    `SELECT count(*) FILTER (WHERE p.status <> 'cancelado')::int AS pedidos,
            count(*) FILTER (WHERE p.status = 'cancelado')::int AS cancelados,
            COALESCE(sum(p.total) FILTER (WHERE p.status <> 'cancelado'), 0) AS faturamento,
            COALESCE(sum(p.subtotal) FILTER (WHERE p.status <> 'cancelado'), 0) AS produtos,
            COALESCE(sum(p.taxa_entrega) FILTER (WHERE p.status <> 'cancelado'), 0) AS taxas,
            count(DISTINCT ${FONE}) FILTER (WHERE p.status <> 'cancelado')::int AS clientes
     FROM pedidos p WHERE ${DATA} BETWEEN $1 AND $2`, [de, ate]);
  // Cliente novo = primeiro pedido (não cancelado) da vida caiu dentro do período
  const { rows: [n] } = await pool.query(
    `SELECT count(*)::int AS novos FROM (
       SELECT ${FONE} AS fone, min(${DATA}) AS primeiro FROM pedidos p
       WHERE p.status <> 'cancelado' GROUP BY 1) x
     WHERE primeiro BETWEEN $1 AND $2`, [de, ate]);
  const faturamento = Number(r.faturamento);
  return {
    pedidos: r.pedidos,
    cancelados: r.cancelados,
    faturamento,
    produtos: Number(r.produtos),
    taxas: Number(r.taxas),
    ticket: r.pedidos ? faturamento / r.pedidos : 0,
    clientes: r.clientes,
    novosClientes: n.novos,
  };
}

async function gerar(url) {
  const per = periodo(url);
  const { de, ate } = per;
  const args = [de, ate];
  const vale = `${DATA} BETWEEN $1 AND $2 AND p.status <> 'cancelado'`;

  const [atual, anterior, porDia, porHora, porSemana, produtos, clientes, pagamentos, tipos, bairros, canais, orc, proximos] = await Promise.all([
    resumo(de, ate),
    resumo(per.anterior.de, per.anterior.ate),
    pool.query(
      `SELECT to_char(d, 'YYYY-MM-DD') AS dia, COALESCE(x.pedidos, 0)::int AS pedidos, COALESCE(x.valor, 0) AS valor
       FROM generate_series($1::date, $2::date, interval '1 day') d
       LEFT JOIN (SELECT ${DATA} AS dia, count(*) AS pedidos, sum(p.total) AS valor
                  FROM pedidos p WHERE ${vale} GROUP BY 1) x ON x.dia = d::date
       ORDER BY d`, args),
    pool.query(
      `SELECT h AS hora, COALESCE(x.pedidos, 0)::int AS pedidos, COALESCE(x.valor, 0) AS valor
       FROM generate_series(0, 23) h
       LEFT JOIN (SELECT extract(hour FROM p.criado_em AT TIME ZONE '${FUSO}')::int AS hora,
                         count(*) AS pedidos, sum(p.total) AS valor
                  FROM pedidos p WHERE ${vale} GROUP BY 1) x ON x.hora = h
       ORDER BY h`, args),
    pool.query(
      `SELECT d AS dia, COALESCE(x.pedidos, 0)::int AS pedidos, COALESCE(x.valor, 0) AS valor
       FROM generate_series(0, 6) d
       LEFT JOIN (SELECT extract(dow FROM p.criado_em AT TIME ZONE '${FUSO}')::int AS dia,
                         count(*) AS pedidos, sum(p.total) AS valor
                  FROM pedidos p WHERE ${vale} GROUP BY 1) x ON x.dia = d
       ORDER BY d`, args),
    pool.query(
      `SELECT COALESCE(pr.nome, i.nome) AS nome, COALESCE(pr.descricao, i.descricao) AS descricao,
              sum(i.qtd)::int AS qtd, sum(i.qtd * i.preco) AS valor, count(DISTINCT p.id)::int AS pedidos
       FROM pedido_itens i JOIN pedidos p ON p.id = i.pedido_id
       LEFT JOIN produtos pr ON pr.id = i.produto_id
       WHERE ${vale}
       GROUP BY COALESCE(i.produto_id::text, i.nome || '|' || i.descricao), 1, 2
       ORDER BY valor DESC, qtd DESC LIMIT 10`, args),
    pool.query(
      `SELECT (array_agg(p.cliente_nome ORDER BY p.criado_em DESC))[1] AS nome,
              (array_agg(p.cliente_fone ORDER BY p.criado_em DESC))[1] AS telefone,
              count(*)::int AS pedidos, sum(p.total) AS valor, max(p.criado_em) AS ultimo
       FROM pedidos p WHERE ${vale}
       GROUP BY ${FONE} ORDER BY valor DESC, pedidos DESC LIMIT 10`, args),
    pool.query(`SELECT p.pagamento AS nome, count(*)::int AS pedidos, sum(p.total) AS valor
                FROM pedidos p WHERE ${vale} GROUP BY 1 ORDER BY valor DESC`, args),
    pool.query(`SELECT p.tipo AS nome, count(*)::int AS pedidos, sum(p.total) AS valor
                FROM pedidos p WHERE ${vale} GROUP BY 1 ORDER BY valor DESC`, args),
    pool.query(`SELECT initcap(lower(NULLIF(trim(p.bairro), ''))) AS nome, count(*)::int AS pedidos, sum(p.total) AS valor,
                       sum(p.taxa_entrega) AS taxas
                FROM pedidos p WHERE ${vale} AND p.tipo = 'entrega'
                GROUP BY 1 ORDER BY pedidos DESC, valor DESC LIMIT 10`, args),
    pool.query(`SELECT p.canal AS nome, count(*)::int AS pedidos, sum(p.total) AS valor
                FROM pedidos p WHERE ${vale} GROUP BY 1 ORDER BY valor DESC`, args),
    pool.query(`SELECT status, count(*)::int AS n FROM orcamentos
                WHERE (criado_em AT TIME ZONE '${FUSO}')::date BETWEEN $1 AND $2 GROUP BY 1`, args),
    pool.query(`SELECT numero, nome, tipo_evento, to_char(data_evento, 'YYYY-MM-DD') AS data_evento, convidados, status
                FROM orcamentos WHERE data_evento >= $1 AND status IN ('novo','contato','enviado','fechado')
                ORDER BY data_evento, numero LIMIT 6`, [hojeSP()]),
  ]);

  const num = (rows) => rows.map((r) => ({ ...r, valor: Number(r.valor) }));
  const orcPorStatus = Object.fromEntries(orc.rows.map((r) => [r.status, r.n]));
  return {
    periodo: per,
    atualizadoEm: new Date().toISOString(),
    resumo: atual,
    anterior,
    porDia: num(porDia.rows),
    porHora: num(porHora.rows),
    porDiaSemana: num(porSemana.rows),
    produtos: num(produtos.rows),
    clientes: num(clientes.rows),
    pagamentos: num(pagamentos.rows),
    tipos: num(tipos.rows),
    bairros: num(bairros.rows).map((b) => ({ ...b, nome: b.nome || "(sem bairro)", taxas: Number(b.taxas) })),
    canais: num(canais.rows),
    orcamentos: {
      recebidos: Object.values(orcPorStatus).reduce((s, n) => s + n, 0),
      porStatus: orcPorStatus,
      proximos: proximos.rows,
    },
  };
}

module.exports = { gerar, periodo };
