"use strict";
// Relatórios da central (pedidos, produtos, clientes, eventos).
// Cada relatório devolve as colunas + linhas: a mesma definição serve para a
// tabela na tela e para a planilha (CSV que abre direto no Excel).
const { pool } = require("./db");
const { periodo } = require("./dashboard");

const FUSO = "America/Sao_Paulo";
const DATA = `(p.criado_em AT TIME ZONE '${FUSO}')::date`;
const FONE = "regexp_replace(p.cliente_fone, '\\D', '', 'g')";
const LIMITE = 5000;

const NOME_STATUS = { novo: "Novo", preparo: "Em preparo", saiu: "Saiu para entrega", entregue: "Entregue", cancelado: "Cancelado" };
const NOME_TIPO = { entrega: "Entrega", retirada: "Retirada" };
const NOME_ORC = { novo: "Novo", contato: "Em contato", enviado: "Orçamento enviado", fechado: "Fechado", perdido: "Perdido" };

// soPlanilha: a coluna vai só para o Excel (na tela ficaria larga demais)
const col = (chave, titulo, tipo = "texto", soPlanilha = false) => ({ chave, titulo, tipo, ...(soPlanilha && { soPlanilha }) });
const busca = (url) => String(url.searchParams.get("busca") || "").trim().slice(0, 80);
const digitos = (s) => s.replace(/\D/g, "");

// ------------------------------------------------------------------ pedidos
async function pedidos(url) {
  const per = periodo(url);
  const args = [per.de, per.ate];
  const cond = [`${DATA} BETWEEN $1 AND $2`];
  const status = url.searchParams.get("status") || "validos";
  if (status === "validos") cond.push("p.status <> 'cancelado'");
  else if (NOME_STATUS[status]) { args.push(status); cond.push(`p.status = $${args.length}`); }
  const b = busca(url);
  if (b) {
    args.push(`%${b}%`);
    const i = args.length;
    let c = `p.cliente_nome ILIKE $${i} OR p.bairro ILIKE $${i}`;
    if (digitos(b)) { args.push(`%${digitos(b)}%`); c += ` OR ${FONE} LIKE $${args.length} OR p.numero::text = $${args.length + 1}`; args.push(digitos(b)); }
    cond.push(`(${c})`);
  }
  const { rows } = await pool.query(
    `SELECT p.numero, p.criado_em, p.cliente_nome, p.cliente_fone, p.tipo, p.taxa_a_combinar, p.bairro, p.pagamento, p.status,
            p.subtotal, p.taxa_entrega, p.total,
            (SELECT COALESCE(sum(qtd), 0)::int FROM pedido_itens i WHERE i.pedido_id = p.id) AS itens,
            (SELECT string_agg(i.qtd || 'x ' || i.nome || CASE WHEN i.descricao <> '' THEN ' ' || i.descricao ELSE '' END, ', ' ORDER BY i.id)
               FROM pedido_itens i WHERE i.pedido_id = p.id) AS produtos
     FROM pedidos p WHERE ${cond.join(" AND ")}
     ORDER BY p.criado_em DESC LIMIT ${LIMITE + 1}`, args);
  const linhas = rows.slice(0, LIMITE).map((r) => ({
    numero: r.numero,
    data: r.criado_em,
    cliente: r.cliente_nome,
    telefone: r.cliente_fone,
    tipo: (NOME_TIPO[r.tipo] || r.tipo) + (r.taxa_a_combinar ? " (taxa a combinar)" : ""),
    bairro: r.bairro,
    pagamento: r.pagamento,
    status: NOME_STATUS[r.status] || r.status,
    itens: r.itens,
    produtos: r.produtos || "",
    subtotal: r.subtotal,
    taxa: r.taxa_entrega,
    total: r.total,
  }));
  const validos = linhas.filter((l) => l.status !== "Cancelado");
  const soma = (k) => validos.reduce((s, l) => s + Number(l[k]), 0);
  return {
    titulo: "Relatório de pedidos",
    periodo: per,
    cortado: rows.length > LIMITE,
    resumo: [
      { rotulo: "Pedidos", valor: validos.length, tipo: "int" },
      { rotulo: "Produtos", valor: soma("subtotal"), tipo: "brl" },
      { rotulo: "Taxas de entrega", valor: soma("taxa"), tipo: "brl" },
      { rotulo: "Total", valor: soma("total"), tipo: "brl" },
      ...(status === "todos" ? [{ rotulo: "Cancelados", valor: linhas.length - validos.length, tipo: "int" }] : []),
    ],
    colunas: [
      col("numero", "Nº"), col("data", "Data", "datahora"), col("cliente", "Cliente"), col("telefone", "Telefone"),
      col("tipo", "Tipo"), col("bairro", "Bairro"), col("pagamento", "Pagamento"), col("status", "Status"),
      col("itens", "Itens", "int", true), col("subtotal", "Produtos (R$)", "brl", true), col("taxa", "Entrega (R$)", "brl"),
      col("total", "Total (R$)", "brl"), col("produtos", "O que pediu", "longo", true),
    ],
    linhas,
  };
}

// ----------------------------------------------------------------- produtos
async function produtos(url) {
  const per = periodo(url);
  const args = [per.de, per.ate];
  let filtro = "";
  const b = busca(url);
  if (b) { args.push(`%${b}%`); filtro = `HAVING COALESCE(max(pr.nome), max(i.nome)) ILIKE $3 OR COALESCE(max(c.nome), '') ILIKE $3`; }
  const { rows } = await pool.query(
    `SELECT COALESCE(max(pr.nome), max(i.nome)) AS produto, COALESCE(max(pr.descricao), max(i.descricao)) AS descricao,
            COALESCE(max(c.nome), '') AS categoria, max(pr.codigo_origem) AS codigo,
            sum(i.qtd)::int AS qtd, count(DISTINCT p.id)::int AS pedidos, sum(i.qtd * i.preco) AS total
     FROM pedido_itens i JOIN pedidos p ON p.id = i.pedido_id
     LEFT JOIN produtos pr ON pr.id = i.produto_id
     LEFT JOIN categorias c ON c.id = pr.categoria_id
     WHERE ${DATA} BETWEEN $1 AND $2 AND p.status <> 'cancelado'
     GROUP BY COALESCE(i.produto_id::text, i.nome || '|' || i.descricao)
     ${filtro}
     ORDER BY total DESC, qtd DESC`, args);
  const totalGeral = rows.reduce((s, r) => s + Number(r.total), 0);
  const linhas = rows.map((r) => ({
    codigo: r.codigo || "",
    produto: r.produto,
    descricao: r.descricao,
    categoria: r.categoria,
    qtd: r.qtd,
    pedidos: r.pedidos,
    precoMedio: r.qtd ? Number(r.total) / r.qtd : 0,
    total: Number(r.total),
    participacao: totalGeral ? Number(r.total) / totalGeral : 0,
  }));
  return {
    titulo: "Relatório de produtos",
    periodo: per,
    resumo: [
      { rotulo: "Produtos diferentes", valor: linhas.length, tipo: "int" },
      { rotulo: "Unidades vendidas", valor: linhas.reduce((s, l) => s + l.qtd, 0), tipo: "int" },
      { rotulo: "Total em produtos", valor: totalGeral, tipo: "brl" },
    ],
    colunas: [
      col("codigo", "Cód. Delivery VIP", "texto", true), col("produto", "Produto"), col("descricao", "Descrição"), col("categoria", "Categoria"),
      col("qtd", "Quantidade", "int"), col("pedidos", "Pedidos", "int"), col("precoMedio", "Preço médio (R$)", "brl"),
      col("total", "Total (R$)", "brl"), col("participacao", "% do total", "pct"),
    ],
    linhas,
  };
}

// ----------------------------------------------------------------- clientes
async function clientes(url) {
  const per = periodo(url);
  const args = [per.de, per.ate];
  let filtro = "";
  const b = busca(url);
  if (b) {
    args.push(`%${b}%`);
    filtro = `WHERE x.nome ILIKE $3`;
    if (digitos(b)) { args.push(`%${digitos(b)}%`); filtro += ` OR x.fone LIKE $4`; }
  }
  const { rows } = await pool.query(
    `WITH historico AS (
       SELECT ${FONE} AS fone, min(p.criado_em) AS primeiro FROM pedidos p WHERE p.status <> 'cancelado' GROUP BY 1
     ), x AS (
       SELECT ${FONE} AS fone,
              (array_agg(p.cliente_nome ORDER BY p.criado_em DESC))[1] AS nome,
              (array_agg(p.cliente_fone ORDER BY p.criado_em DESC))[1] AS telefone,
              (array_agg(NULLIF(p.bairro, '') ORDER BY p.criado_em DESC) FILTER (WHERE p.bairro <> ''))[1] AS bairro,
              count(*)::int AS pedidos, sum(p.total) AS total, max(p.criado_em) AS ultimo,
              mode() WITHIN GROUP (ORDER BY p.pagamento) AS pagamento
       FROM pedidos p WHERE ${DATA} BETWEEN $1 AND $2 AND p.status <> 'cancelado'
       GROUP BY 1
     )
     SELECT x.*, h.primeiro FROM x JOIN historico h USING (fone) ${filtro}
     ORDER BY x.total DESC`, args);
  const inicio = Date.parse(per.de + "T00:00:00-03:00");
  const linhas = rows.map((r) => ({
    cliente: r.nome,
    telefone: r.telefone,
    bairro: r.bairro || "",
    pedidos: r.pedidos,
    total: Number(r.total),
    ticket: Number(r.total) / r.pedidos,
    pagamento: r.pagamento,
    primeiro: r.primeiro,
    ultimo: r.ultimo,
    novo: new Date(r.primeiro).getTime() >= inicio ? "Sim" : "Não",
  }));
  return {
    titulo: "Relatório de clientes",
    periodo: per,
    resumo: [
      { rotulo: "Clientes", valor: linhas.length, tipo: "int" },
      { rotulo: "Novos", valor: linhas.filter((l) => l.novo === "Sim").length, tipo: "int" },
      { rotulo: "Compraram mais de 1 vez", valor: linhas.filter((l) => l.pedidos > 1).length, tipo: "int" },
      { rotulo: "Total", valor: linhas.reduce((s, l) => s + l.total, 0), tipo: "brl" },
    ],
    colunas: [
      col("cliente", "Cliente"), col("telefone", "Telefone", "fone"), col("bairro", "Bairro"), col("pedidos", "Pedidos", "int"),
      col("total", "Total (R$)", "brl"), col("ticket", "Ticket médio (R$)", "brl"), col("pagamento", "Pagamento mais usado"),
      col("primeiro", "Primeiro pedido", "data"), col("ultimo", "Último pedido", "datahora"), col("novo", "Cliente novo"),
    ],
    linhas,
  };
}

// ------------------------------------------------------------------ eventos
async function eventos(url) {
  const per = periodo(url);
  const args = [per.de, per.ate];
  const cond = [`(o.criado_em AT TIME ZONE '${FUSO}')::date BETWEEN $1 AND $2`];
  const status = url.searchParams.get("status");
  if (NOME_ORC[status]) { args.push(status); cond.push(`o.status = $${args.length}`); }
  const b = busca(url);
  if (b) { args.push(`%${b}%`); cond.push(`(o.nome ILIKE $${args.length} OR o.local ILIKE $${args.length} OR o.tipo_evento ILIKE $${args.length})`); }
  const { rows } = await pool.query(
    `SELECT o.*, to_char(o.data_evento, 'YYYY-MM-DD') AS data_ev FROM orcamentos o
     WHERE ${cond.join(" AND ")} ORDER BY o.criado_em DESC LIMIT ${LIMITE}`, args);
  const linhas = rows.map((o) => ({
    numero: o.numero,
    recebido: o.criado_em,
    status: NOME_ORC[o.status] || o.status,
    cliente: o.nome,
    telefone: o.telefone,
    email: o.email,
    tipo: o.tipo_evento,
    dataEvento: o.data_ev,
    horario: o.horario,
    local: o.local,
    convidados: o.convidados,
    servicos: (o.servicos || []).join(", "),
    marcas: (o.marcas_chopp || []).join(", "),
    energia: o.energia,
    detalhes: o.detalhes,
    anotacoes: o.anotacoes,
  }));
  const conta = (s) => linhas.filter((l) => l.status === s).length;
  return {
    titulo: "Relatório de eventos",
    periodo: per,
    resumo: [
      { rotulo: "Pedidos de orçamento", valor: linhas.length, tipo: "int" },
      { rotulo: "Fechados", valor: conta("Fechado"), tipo: "int" },
      { rotulo: "Perdidos", valor: conta("Perdido"), tipo: "int" },
      { rotulo: "Convidados (total)", valor: linhas.reduce((s, l) => s + l.convidados, 0), tipo: "int" },
    ],
    colunas: [
      col("numero", "Nº"), col("recebido", "Recebido em", "datahora"), col("status", "Status"), col("cliente", "Cliente"),
      col("telefone", "Telefone", "fone"), col("email", "E-mail"), col("tipo", "Tipo de evento"), col("dataEvento", "Data do evento", "dia"),
      col("horario", "Horário"), col("local", "Local"), col("convidados", "Convidados", "int"), col("servicos", "Serviços", "longo"),
      col("marcas", "Marcas de chopp"), col("energia", "Tem energia"), col("detalhes", "Detalhes", "longo"), col("anotacoes", "Anotações", "longo"),
    ],
    linhas,
  };
}

const TIPOS = { pedidos, produtos, clientes, eventos };

// ---------------------------------------------------------------- planilha
const fmtData = (v, comHora) => {
  const d = new Date(v);
  const dia = d.toLocaleDateString("pt-BR", { timeZone: FUSO });
  return comHora ? `${dia} ${d.toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" })}` : dia;
};

function csv(rel) {
  const cel = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const valor = (v, tipo) => {
    if (v === null || v === undefined || v === "") return "";
    if (tipo === "brl") return Number(v).toFixed(2).replace(".", ",");
    if (tipo === "pct") return (Number(v) * 100).toFixed(1).replace(".", ",") + "%";
    if (tipo === "datahora") return fmtData(v, true);
    if (tipo === "data") return fmtData(v, false);
    if (tipo === "dia") { const [a, m, d] = String(v).split("-"); return `${d}/${m}/${a}`; }
    return v;
  };
  const linhas = [rel.colunas.map((c) => cel(c.titulo)).join(";")];
  for (const l of rel.linhas) linhas.push(rel.colunas.map((c) => cel(valor(l[c.chave], c.tipo))).join(";"));
  return "﻿" + linhas.join("\r\n");
}

async function gerar(tipo, url) {
  return Object.hasOwn(TIPOS, tipo) ? TIPOS[tipo](url) : null;
}

module.exports = { gerar, csv, TIPOS: Object.keys(TIPOS) };
