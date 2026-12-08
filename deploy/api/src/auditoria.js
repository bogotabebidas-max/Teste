"use strict";
// Auditoria do cadastro do eGestor: confere os dados fiscais de cada produto
// e cruza com o catálogo da loja. As regras apontam o que VERIFICAR; a decisão
// final sobre tributação é do contador.
const { pool } = require("./db");

// NCMs de bebidas em que é comum haver ICMS-ST (e portanto CEST obrigatório).
const NCM_BEBIDAS = ["2201", "2202", "2203", "2204", "2205", "2206", "2208"];
// NCMs com PIS/COFINS monofásico comum em bebidas frias (Lei 13.097/2015).
const NCM_MONOFASICO = ["2201", "2202", "2203", "21069010"];

function gtinValido(codigo) {
  if (!/^\d+$/.test(codigo) || ![8, 12, 13, 14].includes(codigo.length)) return false;
  const digitos = codigo.split("").map(Number);
  const verificador = digitos.pop();
  const soma = digitos.reverse().reduce((s, d, i) => s + d * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (soma % 10)) % 10 === verificador;
}

const normal = (s) => String(s || "")
  .normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase()
  .replace(/(\d),(\d)/g, "$1.$2").replace(/[^a-z0-9.]+/g, " ").trim();
const palavras = (s) => new Set(normal(s).split(" ").filter((p) => p.length > 1 || /\d/.test(p)));
function semelhanca(a, b) {
  const A = palavras(a), B = palavras(b);
  if (!A.size || !B.size) return 0;
  let comuns = 0;
  for (const p of A) if (B.has(p)) comuns++;
  return comuns / (A.size + B.size - comuns);
}

function alertasDo(p, grupos, eansRepetidos) {
  const a = [];
  const ncm = String(p.ncm || "").replace(/\D/g, "");
  const cest = String(p.codigoCEST || "").replace(/\D/g, "");
  const ean = String(p.refEanGtin || "").trim();
  if (!ncm) a.push({ nivel: "erro", texto: "Sem NCM" });
  else if (ncm.length !== 8) a.push({ nivel: "erro", texto: `NCM com ${ncm.length} dígitos (deve ter 8)` });
  if (ncm && NCM_BEBIDAS.some((n) => ncm.startsWith(n)) && !cest) a.push({ nivel: "atencao", texto: "Bebida sem CEST: verificar se tem ICMS-ST" });
  if (cest && cest.length !== 7) a.push({ nivel: "erro", texto: "CEST deve ter 7 dígitos" });
  if (!ean || /^sem ?gtin$/i.test(ean)) a.push({ nivel: "atencao", texto: "Sem código de barras (EAN)" });
  else if (!gtinValido(ean)) a.push({ nivel: "erro", texto: "Código de barras inválido" });
  else if (eansRepetidos.has(ean)) a.push({ nivel: "erro", texto: "Código de barras repetido em outro produto" });
  if (!p.codigoGrupoTributos) a.push({ nivel: "erro", texto: "Sem grupo tributário (CFOP/CSOSN)" });
  else if (!grupos.has(p.codigoGrupoTributos)) a.push({ nivel: "atencao", texto: "Grupo tributário não encontrado" });
  if (p.origemFiscal === undefined || p.origemFiscal === null || p.origemFiscal === "") a.push({ nivel: "atencao", texto: "Sem origem fiscal" });
  if (!Number(p.precoVenda)) a.push({ nivel: "atencao", texto: "Sem preço de venda" });
  if (ncm && NCM_MONOFASICO.some((n) => ncm.startsWith(n))) a.push({ nivel: "info", texto: "Possível PIS/COFINS monofásico: conferir com o contador" });
  return a;
}

async function gerar() {
  const { rows: eg } = await pool.query("SELECT codigo, dados FROM egestor_produtos ORDER BY dados->>'descricao'");
  const { rows: gr } = await pool.query("SELECT codigo, descricao FROM egestor_grupos_trib");
  const { rows: site } = await pool.query(
    `SELECT p.id, p.nome, p.descricao, p.preco, c.nome AS categoria FROM produtos p
     LEFT JOIN categorias c ON c.id = p.categoria_id`);
  const grupos = new Map(gr.map((g) => [g.codigo, g.descricao]));

  const contagemEan = new Map();
  for (const { dados } of eg) {
    const e = String(dados.refEanGtin || "").trim();
    if (e) contagemEan.set(e, (contagemEan.get(e) || 0) + 1);
  }
  const eansRepetidos = new Set([...contagemEan].filter(([, n]) => n > 1).map(([e]) => e));

  // Cruza cada produto do site com o produto mais parecido do eGestor
  const usados = new Set();
  const parSite = new Map(); // codigo eGestor -> produto do site
  const candidatos = [];
  for (const s of site) {
    for (const { codigo, dados } of eg) {
      const nota = Math.max(semelhanca(`${s.nome} ${s.descricao}`, dados.descricao), semelhanca(s.nome, dados.descricao));
      if (nota >= 0.6) candidatos.push({ nota, s, codigo });
    }
  }
  candidatos.sort((a, b) => b.nota - a.nota);
  const siteUsado = new Set();
  for (const c of candidatos) {
    if (usados.has(c.codigo) || siteUsado.has(c.s.id)) continue;
    usados.add(c.codigo); siteUsado.add(c.s.id);
    parSite.set(c.codigo, { ...c.s, semelhanca: Math.round(c.nota * 100) });
  }

  const itens = eg.map(({ codigo, dados: p }) => {
    const noSite = parSite.get(codigo) || null;
    const alertas = alertasDo(p, grupos, eansRepetidos);
    if (noSite && Number(p.precoVenda) && Math.abs(Number(p.precoVenda) - noSite.preco) >= 0.01) {
      alertas.push({ nivel: "atencao", texto: `Preço diferente do site (site: R$ ${noSite.preco.toFixed(2).replace(".", ",")})` });
    }
    return {
      codigo,
      descricao: p.descricao,
      codigoProprio: p.codigoProprio || "",
      ean: p.refEanGtin || "",
      ncm: p.ncm || "",
      cest: p.codigoCEST || "",
      origem: p.origemFiscal ?? "",
      unidade: p.unidadeTributada || "",
      grupo: p.codigoGrupoTributos ? `${p.codigoGrupoTributos} – ${grupos.get(p.codigoGrupoTributos) || "?"}` : "",
      precoCusto: Number(p.precoCusto) || 0,
      precoVenda: Number(p.precoVenda) || 0,
      estoque: p.controlarEstoque ? Number(p.estoque) : null,
      noSite,
      alertas,
    };
  });

  const soNoSite = site.filter((s) => !siteUsado.has(s.id)).map((s) => ({ id: s.id, nome: s.nome, descricao: s.descricao, categoria: s.categoria, preco: s.preco }));
  const conta = (nivel) => itens.filter((i) => i.alertas.some((a) => a.nivel === nivel)).length;
  return {
    resumo: {
      produtosEgestor: itens.length,
      produtosSite: site.length,
      encontradosNoSite: parSite.size,
      soNoEgestor: itens.length - parSite.size,
      soNoSite: soNoSite.length,
      comErro: conta("erro"),
      comAtencao: conta("atencao"),
      semAlerta: itens.filter((i) => !i.alertas.some((a) => a.nivel !== "info")).length,
      gruposTributarios: gr.map((g) => `${g.codigo} – ${g.descricao}`),
    },
    itens,
    soNoSite,
  };
}

module.exports = { gerar, gtinValido };
