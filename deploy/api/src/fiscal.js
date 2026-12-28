"use strict";
// Perfis tributários (grupos de tributação) e a classificação automática dos
// produtos pelo NCM e pelo nome. Cada perfil vira um grupo de tributação no
// eGestor (cadastrado lá pelo contador) e é ligado aqui pelo código do grupo.
//
// As regras de ICMS-ST seguem a FAQ de Bebidas da Receita Estadual do RS
// (01/07/2026). CSOSN e CST de PIS/COFINS são propostas para uma varejista do
// Simples Nacional: a palavra final é do contador (campo "a_confirmar").
const { pool } = require("./db");

class ErroFiscal extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

const FAQ_RS = "FAQ Bebidas – Receita Estadual RS (01/07/2026)";
const PERFIS_PADRAO = [
  { codigo: "A", nome: "Cerveja e chope (com ST)", cfop: "5405", csosn: "500", cst_pis: "04", cst_cofins: "04", tem_st: true, exige_cest: true,
    observacao: "Bebida fria com ICMS-ST. Inclui cerveja sem álcool (2202.91). PIS/COFINS monofásico (Lei 13.097/2015).",
    fonte: `${FAQ_RS}, itens 1.3 e 3.1`, a_confirmar: "CST 04 de PIS/COFINS; campos de ST retido na NFC-e." },
  { codigo: "B", nome: "Refrigerante, energético e isotônico (com ST)", cfop: "5405", csosn: "500", cst_pis: "04", cst_cofins: "04", tem_st: true, exige_cest: true,
    observacao: "Bebida fria com ICMS-ST (inclui água saborizada 2202 e espumante sem álcool). Chá pronto e suco vão no perfil D.",
    fonte: `${FAQ_RS}, itens 1.3, 3.4, 4.3 e 4.9`, a_confirmar: "CST 04 de PIS/COFINS; campos de ST retido na NFC-e." },
  { codigo: "C", nome: "Água mineral e gelo (sem ST)", cfop: "5102", csosn: "102", cst_pis: "04", cst_cofins: "04", tem_st: false, exige_cest: false,
    observacao: "Águas NCM 2201 saíram da ST em 01/10/2022.", fonte: `${FAQ_RS}, itens 2.1 e 4.4`,
    a_confirmar: "PIS/COFINS monofásico para 2201 (inclusive gelo); NCM do gelo saborizado." },
  { codigo: "D", nome: "Chá pronto, suco e bebida alimentícia (sem ST)", cfop: "5102", csosn: "102", cst_pis: "49", cst_cofins: "49", tem_st: false, exige_cest: false,
    observacao: "Bebidas enquadradas em produtos alimentícios saíram da ST em 01/10/2022.", fonte: `${FAQ_RS}, itens 2.3, 3.2 e 3.3`,
    a_confirmar: "CST de PIS/COFINS (chá pronto 2202 pode ser monofásico; suco 2009 não)." },
  { codigo: "E", nome: "Vinho e espumante (sem ST)", cfop: "5102", csosn: "102", cst_pis: "49", cst_cofins: "49", tem_st: false, exige_cest: false,
    observacao: "Vinhos e espumantes saíram da ST em 01/08/2019. Espumante sem álcool vai no perfil B.", fonte: `${FAQ_RS}, itens 4.8 e 4.9`,
    a_confirmar: "CST 49 ou 99 de PIS/COFINS." },
  { codigo: "F", nome: "Destilados e demais bebidas quentes (com ST)", cfop: "5405", csosn: "500", cst_pis: "49", cst_cofins: "49", tem_st: true, exige_cest: true,
    observacao: "Bebida quente = alcoólica, exceto cerveja e chope (vermute 2205, cooler/ice 2206, destilados 2208).", fonte: `${FAQ_RS}, itens 1.5, 2.2 e 4.5`,
    a_confirmar: "CST 49 ou 99 de PIS/COFINS; campos de ST retido na NFC-e." },
  { codigo: "G", nome: "Cigarros (com ST)", cfop: "5405", csosn: "500", cst_pis: "05", cst_cofins: "05", tem_st: true, exige_cest: true,
    observacao: "Fora da FAQ de bebidas.", fonte: "—", a_confirmar: "Se há ICMS-ST no RS, CST 05 de PIS/COFINS e CEST." },
  { codigo: "H", nome: "Demais mercadorias (sem ST)", cfop: "5102", csosn: "102", cst_pis: "49", cst_cofins: "49", tem_st: false, exige_cest: false,
    observacao: "Alimentos, doces, salgados, carvão, acessórios e tabacaria (seda, piteira).", fonte: "—",
    a_confirmar: "Se algum item ainda tem ICMS-ST no RS; CST 49 ou 99 de PIS/COFINS." },
  { codigo: "X", nome: "Não é mercadoria (não entra na NFC-e)", cfop: "", csosn: "", cst_pis: "", cst_cofins: "", tem_st: false, exige_cest: false, mercadoria: false,
    observacao: "Tele-entrega vai no frete da venda; aluguel de freezer é serviço.", fonte: "—", a_confirmar: "Como lançar aluguel de freezer." },
];

const CSOSNS = ["101", "102", "103", "201", "202", "203", "300", "400", "500", "900"];

// ------------------------------------------------------------ classificação

const sem = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toUpperCase();
const RE = {
  servico: /TELE ?ENTREGA|DELIVERY ENTREGA|ALUGUEL|\bTAXA\b|\bFRETE\b/,
  agua: /\bAGUA\b/,
  aguaNao: /SABORIZ|AROMATIZ|TONICA|COCO|H2O/,
  cigarro: /CIGARRO|MARLBORO|DUNHILL|LUCKY|\bLUCK\b|CARLTON|\bKENT\b|GUDANG|DJARUM|AMERICAN SPIRIT|ROTHMANS|\bCAMEL\b|WINSTON|\bHILLS\b|L&M|PALL MALL|CHESTERFIELD|SAMPOERNA/,
  tabacaria: /PAPELITO|\bSEDA\b|PITEIRA|BEM BOLADO|\bPAPEL\b|FILTRO/,
  refri: /REFRIGERANTE|\bH2OH?\b|\bCOCA\b|FANTA|SPRITE|GUARAN|PEPSI|SCHWEPPES|\bSODA\b|TONICA|SUKITA|SODINHA|\bKUAT\b|PRATINHA/,
  energetico: /RED BULL|MONSTER|\bBALY\b|\bTNT\b|FUSION|ENERG|GATORADE|POWERADE|ISOTON/,
  alimenticia: /\bCHA\b|ICE TEA|KOMBUCHA|\bMATE\b|SUCO|DEL ?VAL|NECTAR|\bLEITE\b|ACHOCOL|TODDYNHO|\bCOCO\b/,
  semAlcool: /SEM ALCOOL|ZERO ALCOOL|0,0%|0.0%/,
  kit: /\bKIT\b|\bCOMBO\b/,
};
const GRUPO_SPHERA = { CERVEJAS: "A", "REFRI/AGUA": "B", DESTILADOS: "F", VINHOS: "E", CIGARROS: "G", GELO: "C" };
// Pistas para produtos sem NCM (categoria do site ou nome), na ordem de prioridade
const POR_NOME = [
  [/WHISK|JACK DANIEL|BUCHANAN|PASSPORT|VODKA|SMIRNOFF|\bGIN\b|DESTILAD|CACHAC|FERNET|CONHAQUE|LICOR|\bRUM\b|TEQUILA|JAGER|MAROMBA|APEROL|CAMPARI|VERMUTE|MARTINI|SKOL BEATS|KEEP COOLER|\bKIT (CALOURO|VETERANO)\b/, "F"],
  [/REFRIGERANTE|ENERGETIC|ISOTONIC|H2OH|SPRITE|COCA|FANTA|GUARANA|PEPSI|RED BULL|MONSTER|\bBALY\b/, "B"],
  [/CERVEJ|CHOP|LONG NECK|LATAO|LITRAO/, "A"],
  [/VINHO|ESPUMANTE|PROSECCO|CHAMPAGNE/, "E"],
  [/SUCO|DEL ?VALLE|\bCHA\b|ICE TEA/, "D"],
  [/\bAGUA\b|\bGELO\b/, "C"],
  [/CIGARRO|TABACO/, "G"],
];
const NCM_ERRADO = ["1606", "1935", "3000", "3304", "9717", "1707"];

// Devolve { codigo, motivo, alertas } para um produto (nome, NCM e grupo do Sphera)
function classificar({ nome, ncm, grupo, categoria }) {
  const n = sem(nome);
  const d = String(ncm || "").replace(/\D/g, "");
  const alertas = [];
  const r = (codigo, motivo) => ({ codigo, motivo, alertas });
  if (RE.servico.test(n)) return r("X", "Nome indica serviço/taxa");
  if (d.length !== 8) alertas.push({ nivel: "erro", campo: "ncm", texto: d ? "NCM incompleto ou inválido" : "Sem NCM" });
  if (RE.kit.test(n)) alertas.push({ nivel: "atencao", campo: "ncm", texto: "Kit/combo: vários produtos com um NCM só (confirmar com o contador)" });
  if (NCM_ERRADO.some((x) => d.startsWith(x))) alertas.push({ nivel: "erro", campo: "ncm", texto: "O NCM não corresponde a este produto" });
  if (d === "22001000") alertas.push({ nivel: "erro", campo: "ncm", texto: "NCM inexistente (água mineral é 2201.10.00)" });

  if (RE.tabacaria.test(n) && d.startsWith("22")) {
    alertas.push({ nivel: "erro", campo: "ncm", texto: "Tabacaria com NCM de bebida" });
    return r("H", "Nome indica tabacaria");
  }
  const refri = RE.refri.test(n), energ = RE.energetico.test(n);
  if ((refri || energ) && d.startsWith("2201")) {
    alertas.push({ nivel: "erro", campo: "ncm", texto: "Refrigerante/energético com NCM de água (2201): a nota sairia sem a ST" });
    return r("B", "Nome indica refrigerante/energético");
  }
  if ((refri || energ) && d.startsWith("2106")) {
    alertas.push({ nivel: "erro", campo: "ncm", texto: "Refrigerante com NCM de preparação (2106)" });
    return r("B", "Nome indica refrigerante");
  }
  const agua = RE.agua.test(n) && !RE.aguaNao.test(n);
  if (agua && d.startsWith("2203")) alertas.push({ nivel: "erro", campo: "ncm", texto: "Água com NCM de cerveja (2203)" });
  if (agua && (d.startsWith("2203") || d.startsWith("2200") || d.length !== 8)) return r("C", "Nome indica água");
  const cigarro = RE.cigarro.test(n) && !RE.tabacaria.test(n);
  if (cigarro && !d.startsWith("2402")) {
    alertas.push({ nivel: "erro", campo: "ncm", texto: "Parece cigarro, mas o NCM não é 2402" });
    return r("G", "Nome indica cigarro");
  }

  if (d.startsWith("2402")) return r("G", "NCM 2402 (cigarros)");
  if (d.startsWith("2203")) return r("A", "NCM 2203 (cerveja e chope)");
  if (d.startsWith("220291")) return r("A", "NCM 2202.91 (cerveja sem álcool)");
  if (d.startsWith("2201")) return r("C", "NCM 2201 (água e gelo)");
  if (d.startsWith("2202")) {
    if (!energ && RE.alimenticia.test(n)) return r("D", "NCM 2202 + nome de chá/suco/bebida alimentícia");
    return r("B", "NCM 2202 (refrigerante, energético, isotônico)");
  }
  if (d.startsWith("2009")) return r("D", "NCM 2009 (suco)");
  if (d.startsWith("2204")) return RE.semAlcool.test(n) ? r("B", "Espumante sem álcool") : r("E", "NCM 2204 (vinho e espumante)");
  if (/^220[568]/.test(d)) return r("F", `NCM ${d.slice(0, 4)} (bebida quente)`);
  if (d.length !== 8) {
    // Sem NCM: deduz pelo grupo do Sphera, pela categoria do site ou pelo nome
    const deduzido = (codigo, motivo) => {
      alertas.push({ nivel: "atencao", campo: "ncm", texto: `Perfil deduzido sem NCM (${motivo}): confira ao corrigir o NCM` });
      return r(codigo, motivo);
    };
    for (const [re, codigo] of POR_NOME) if (re.test(n)) return deduzido(codigo, "pelo nome");
    const cat = sem(categoria);
    for (const [re, codigo] of POR_NOME) if (cat && re.test(cat)) return deduzido(codigo, `categoria ${categoria}`);
    if (GRUPO_SPHERA[grupo]) return deduzido(GRUPO_SPHERA[grupo], `grupo ${grupo} no Sphera`);
  }
  return r("H", d.length === 8 ? `NCM ${d.slice(0, 4)} (demais mercadorias)` : "Sem NCM: demais mercadorias");
}

// ------------------------------------------------------------- perfis

async function semear() {
  for (const [i, p] of PERFIS_PADRAO.entries()) {
    await pool.query(
      `INSERT INTO perfis_tributarios (codigo, nome, cfop, csosn, cst_pis, cst_cofins, tem_st, exige_cest, mercadoria, observacao, fonte, a_confirmar, ordem)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) ON CONFLICT (codigo) DO NOTHING`,
      [p.codigo, p.nome, p.cfop, p.csosn, p.cst_pis, p.cst_cofins, p.tem_st, p.exige_cest, p.mercadoria !== false, p.observacao, p.fonte, p.a_confirmar, i]);
  }
  await reclassificar(false);
}

async function listarPerfis() {
  const { rows } = await pool.query(
    `SELECT t.*, g.descricao AS egestor_descricao,
            count(p.id)::int AS produtos, count(p.id) FILTER (WHERE p.perfil_manual)::int AS manuais
     FROM perfis_tributarios t
     LEFT JOIN produtos p ON p.perfil_id = t.id
     LEFT JOIN egestor_grupos_trib g ON g.codigo = t.egestor_grupo
     GROUP BY t.id, g.descricao ORDER BY t.ordem, t.codigo`);
  const { rows: sem } = await pool.query("SELECT count(*)::int AS n FROM produtos WHERE perfil_id IS NULL");
  const { rows: grupos } = await pool.query("SELECT codigo, descricao FROM egestor_grupos_trib ORDER BY codigo");
  return { perfis: rows, semPerfil: sem[0].n, gruposEgestor: grupos, csosns: CSOSNS };
}

function campoTexto(v, re, erro) {
  const s = String(v ?? "").trim();
  if (s && !re.test(s)) throw new ErroFiscal(erro);
  return s;
}

async function salvarPerfil(id, b) {
  const { rows: atual } = await pool.query("SELECT * FROM perfis_tributarios WHERE id = $1", [id]);
  if (!atual[0]) throw new ErroFiscal("Perfil não encontrado.", 404);
  const c = {};
  const tem = (k) => b[k] !== undefined;
  if (tem("nome")) {
    c.nome = String(b.nome || "").trim().replace(/\s+/g, " ");
    if (!c.nome || c.nome.length > 80) throw new ErroFiscal("Informe o nome do perfil (até 80 letras).");
  }
  if (tem("cfop")) c.cfop = campoTexto(b.cfop, /^[1-7]\d{3}$/, "CFOP deve ter 4 dígitos (ex.: 5102, 5405).");
  if (tem("csosn")) {
    c.csosn = String(b.csosn ?? "").trim();
    if (c.csosn && !CSOSNS.includes(c.csosn)) throw new ErroFiscal("CSOSN inválido (use 101, 102, 103, 201, 202, 203, 300, 400, 500 ou 900).");
  }
  if (tem("cst_pis")) c.cst_pis = campoTexto(b.cst_pis, /^\d{2}$/, "CST de PIS deve ter 2 dígitos.");
  if (tem("cst_cofins")) c.cst_cofins = campoTexto(b.cst_cofins, /^\d{2}$/, "CST de COFINS deve ter 2 dígitos.");
  for (const k of ["tem_st", "exige_cest", "mercadoria"]) if (tem(k)) c[k] = Boolean(b[k]);
  if (tem("observacao")) c.observacao = String(b.observacao || "").trim().slice(0, 500);
  if (tem("a_confirmar")) c.a_confirmar = String(b.a_confirmar || "").trim().slice(0, 500);
  if (tem("egestor_grupo")) {
    const s = String(b.egestor_grupo ?? "").trim();
    if (s && !/^\d{1,9}$/.test(s)) throw new ErroFiscal("Código do grupo do eGestor inválido.");
    c.egestor_grupo = s ? Number(s) : null;
  }
  const chaves = Object.keys(c);
  if (!chaves.length) throw new ErroFiscal("Nada para alterar.");
  await pool.query(
    `UPDATE perfis_tributarios SET ${chaves.map((k, i) => `${k} = $${i + 2}`).join(", ")}, atualizado_em = now() WHERE id = $1`,
    [id, ...chaves.map((k) => c[k])]);
  if (c.egestor_grupo !== undefined) await sincronizarGrupos();
  return listarPerfis();
}

// Aplica as regras em todos os produtos que não tiveram o perfil escolhido à mão.
// mostrar = true devolve quantos mudaram de perfil.
async function reclassificar(mostrar = true) {
  const { rows: perfis } = await pool.query("SELECT id, codigo FROM perfis_tributarios");
  const idDe = new Map(perfis.map((p) => [p.codigo, p.id]));
  const { rows } = await pool.query(
    `SELECT p.id, p.nome, p.descricao, p.ncm, p.perfil_id, p.perfil_motivo, s.grupo, c.nome AS categoria
     FROM produtos p LEFT JOIN sphera_produtos s ON s.codigo = p.sphera_codigo LEFT JOIN categorias c ON c.id = p.categoria_id
     WHERE NOT p.perfil_manual`);
  let mudaram = 0;
  for (const p of rows) {
    const c = classificar({ nome: `${p.nome} ${p.descricao || ""}`, ncm: p.ncm, grupo: p.grupo, categoria: p.categoria });
    const novo = idDe.get(c.codigo) || null;
    if (novo === p.perfil_id && c.motivo === p.perfil_motivo) continue;
    if (novo !== p.perfil_id) mudaram++;
    await pool.query("UPDATE produtos SET perfil_id = $2, perfil_motivo = $3 WHERE id = $1", [p.id, novo, c.motivo]);
  }
  const grupos = await sincronizarGrupos();
  return mostrar ? { avaliados: rows.length, mudaram, grupos } : undefined;
}

// O grupo de tributação do eGestor de cada produto segue o do seu perfil
async function sincronizarGrupos(cliente = pool) {
  const { rowCount } = await cliente.query(
    `UPDATE produtos p SET grupo_tributos = t.egestor_grupo, atualizado_em = now() FROM perfis_tributarios t
     WHERE p.perfil_id = t.id AND t.egestor_grupo IS NOT NULL AND p.grupo_tributos IS DISTINCT FROM t.egestor_grupo`);
  return rowCount;
}

// Escolha manual do perfil de um produto (null = volta para a regra automática)
async function definirPerfil(produtoId, perfilId) {
  const { rows } = await pool.query("SELECT id FROM produtos WHERE id = $1", [produtoId]);
  if (!rows[0]) throw new ErroFiscal("Produto não encontrado.", 404);
  if (perfilId == null) {
    await pool.query("UPDATE produtos SET perfil_manual = FALSE WHERE id = $1", [produtoId]);
    await classificarProduto(produtoId);
  } else {
    const { rows: t } = await pool.query("SELECT id FROM perfis_tributarios WHERE id = $1", [perfilId]);
    if (!t[0]) throw new ErroFiscal("Perfil tributário não encontrado.");
    await pool.query("UPDATE produtos SET perfil_id = $2, perfil_manual = TRUE, perfil_motivo = 'Escolhido à mão' WHERE id = $1", [produtoId, perfilId]);
  }
  await sincronizarGrupos();
}

// Depois de salvar um produto: reaplica a regra (se o perfil não foi escolhido à mão)
async function classificarProduto(id, cliente = pool) {
  const { rows } = await cliente.query(
    `SELECT p.nome, p.descricao, p.ncm, p.perfil_manual, s.grupo, c.nome AS categoria FROM produtos p
     LEFT JOIN sphera_produtos s ON s.codigo = p.sphera_codigo LEFT JOIN categorias c ON c.id = p.categoria_id WHERE p.id = $1`, [id]);
  if (!rows[0] || rows[0].perfil_manual) return;
  const c = classificar({ nome: `${rows[0].nome} ${rows[0].descricao || ""}`, ncm: rows[0].ncm, grupo: rows[0].grupo, categoria: rows[0].categoria });
  await cliente.query(
    "UPDATE produtos SET perfil_id = (SELECT id FROM perfis_tributarios WHERE codigo = $2), perfil_motivo = $3 WHERE id = $1",
    [id, c.codigo, c.motivo]);
  await sincronizarGrupos(cliente);
}

// Avisos fiscais do produto com base no perfil e na conferência nome × NCM
function alertasFiscais(p) {
  const a = classificar({ nome: `${p.nome} ${p.descricao || ""}`, ncm: p.ncm, grupo: p.sphera_grupo, categoria: p.categoria }).alertas.slice();
  if (!p.perfil_id) a.push({ nivel: "erro", campo: "perfil_id", texto: "Sem perfil tributário" });
  else {
    if (p.perfil_exige_cest && !p.cest) a.push({ nivel: "erro", campo: "cest", texto: `Perfil ${p.perfil_codigo} tem ICMS-ST: falta o CEST` });
    if (p.perfil_mercadoria === false) a.push({ nivel: "info", campo: "perfil_id", texto: "Não é mercadoria: não entra na NFC-e" });
    else if (p.perfil_egestor_grupo == null) a.push({ nivel: "info", campo: "perfil_id", texto: `Perfil ${p.perfil_codigo} ainda sem grupo de tributação no eGestor` });
  }
  return a;
}

module.exports = { ErroFiscal, PERFIS_PADRAO, classificar, semear, listarPerfis, salvarPerfil, reclassificar, classificarProduto, definirPerfil, sincronizarGrupos, alertasFiscais };
