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

// ------------------------------------------------------- correção de NCM
// NCM esperado por tipo de produto (TIPI). "aceitos": começos de NCM que já
// estão certos para o tipo. A ordem importa: o primeiro tipo que casa vale.
const TIPOS_NCM = [
  { tipo: "Cigarro", re: /CIGARRO|MARLBORO|DUNHILL|LUCKY STRIKE|CARLTON|\bKENT\b|GUDANG|DJARUM|AMERICAN SPIRIT|ROTHMANS|\bCAMEL\b|WINSTON|\bHILLS\b|L&M|PALL MALL|CHESTERFIELD|SAMPOERNA/, ncm: "24022000", aceitos: ["240220"], exceto: /SEDA|BEM BOLADO|PITEIRA|PAPEL|ISQUEIRO|FILTRO|TABACO|FUMO/ },
  { tipo: "Cerveja sem álcool", re: /(CERVEJ|CORONA|HEINEKEN|STELLA|BUDWEISER|\bSOL\b|AMSTEL|BRAHMA|SKOL|ITAIPAVA|POLAR|ANTARCTICA (PILSEN|SUBZERO|ORIGINAL)).*(ZERO|SEM ALCOOL|0[,.]0)/, ncm: "22029100", aceitos: ["220291"], exceto: /GUARAN|TONICA|SODA/ },
  { tipo: "Bebida mista (cooler/ice)", re: /KEEP COOLER|SKOL BEATS|\bCOOLER\b/, ncm: "22060090", aceitos: ["2206"], semCerteza: true },
  { tipo: "Vermute", re: /VERMUTE|MARTINI|CINZANO/, ncm: "22051000", aceitos: ["2205"] },
  { tipo: "Whisky", re: /WHISK|JACK DANIEL|BUCHANAN|PASSPORT|BALLANTINE|BLACK LABEL|RED LABEL|CHIVAS|JOHNNIE|OLD PARR|WHITE HORSE|JAMESON|NATU NOBILIS|DRURY/, ncm: "22083020", aceitos: ["220830"] },
  { tipo: "Vodca", re: /VODKA|VODCA|SMIRNOFF|\bABSOLUT\b|ORLOFF|ASKOV|BELVEDERE|CIROC|KETEL/, ncm: "22086000", aceitos: ["220860"] },
  { tipo: "Gin", re: /\bGIN\b|\bGIM\b|TANQUERAY|BEEFEATER|BOMBAY|GORDON'?S/, ncm: "22085000", aceitos: ["220850"] },
  { tipo: "Rum e cachaça", re: /\bRUM\b|BACARDI|MONTILLA|CACHAC|PITU|YPIOCA|VELHO BARREIRO|SAGATIBA/, ncm: "22084000", aceitos: ["220840"] },
  { tipo: "Licor", re: /LICOR|AMARULA|BAILEYS|SHERIDAN|FIREBALL|JAGERMEISTER|JAGER/, ncm: "22087000", aceitos: ["220870", "220890"] },
  { tipo: "Outros destilados", re: /TEQUILA|FERNET|CAMPARI|APEROL|ABSINT|STEINHAEGER|CONHAQUE/, ncm: "22089000", aceitos: ["2208"], semCerteza: true },
  { tipo: "Espumante", re: /ESPUMANTE|PROSECCO|CHAMPAGNE|\bBRUT\b/, ncm: "22041090", aceitos: ["220410"] },
  { tipo: "Vinho", re: /VINHO|CABERNET|MERLOT|MALBEC|CARMEN[EÈ]RE|CHARDONNAY|SAUVIGNON|TANNAT|PINOT|RESERVADO|GATO NEGRO|CONCHA Y TORO|CATENA|LATITUD|JOTA ?PE|SANGUE DE BOI|CASA MOTTER|\bARBO\b|MONTE CARMO|CHALISE|CASILLERO|SANTA CAROLINA/, ncm: "22042100", aceitos: ["220421", "220422"], garrafao: true, exceto: /CHOPP|SPRITZER/ },
  { tipo: "Energético e isotônico", re: /RED BULL|MONSTER|\bTNT\b|\bBALY\b|FUSION|ENERG|GATORADE|POWERADE|ISOTON/, ncm: "22029900", aceitos: ["220299"] },
  { tipo: "Chá pronto", re: /\bCHA\b|ICE TEA|MATE LEAO|KOMBUCHA/, ncm: "22029900", aceitos: ["220299"] },
  { tipo: "Suco", re: /\bSUCO\b|DEL ?VALL?E|NECTAR/, ncm: "20098990", aceitos: ["2009", "2202"], semCerteza: true, exceto: /TANG\b|\d+ ?G\b|EM PO/ },
  { tipo: "Refrigerante", re: /REFRIGERANTE|\bH2OH?\b|\bCOCA\b|FANTA|SPRITE|GUARAN|PEPSI|SCHWEPPES|SUKITA|\bKUAT\b|TONICA|\bSODA\b|\bFRESC\b/, ncm: "22021000", aceitos: ["220210"] },
  { tipo: "Água saborizada", re: /AGUA.*(SABORIZ|AROMATIZ)/, ncm: "22021000", aceitos: ["220210"] },
  { tipo: "Água mineral", re: /\bAGUA\b/, ncm: "22011000", aceitos: ["220110"], exceto: /COCO|TONICA/ },
  { tipo: "Gelo", re: /^GELO\b.*\d+ ?KG|^GELO \d|GELO EM CUBO|SACO DE GELO/, ncm: "22019000", aceitos: ["220190"] },
  { tipo: "Cerveja e chope", re: /CERVEJ|CHOPP?\b|LONG NECK|HEINEKEN|BUDWEISER|STELLA|CORONA|AMSTEL|BRAHMA|\bSKOL\b|ANTARCTICA (PILSEN|SUBZERO|ORIGINAL)|ANTARCTIDA|SPATEN|ITAIPAVA|EISENBAHN|PATAGONIA|BADEN|BAVARIA|\bSOL\b|BUDWEISER|ORIGINAL 600|BOHEMIA|DEVASSA|IMPERIO|LOKAL|MICHELOB|HOEGAARDEN|LEFFE|GOOSE/, ncm: "22030000", aceitos: ["2203"] },
];
// Bebidas prontas misturadas, kits e acessórios: o NCM depende do produto, sem sugestão
const SEM_SUGESTAO = /COROTE|\bKIT\b|\bCOMBO\b|\+|MAROMBA|\bMIXED\b|\bICE\b(?! TEA)|APPLE TONIC|\bCOLA\b.*(JACK|WHISK)|(JACK|WHISK).*\bCOLA\b|\bCASCO\b|\bCOPO\b|\bTACA\b|ABRIDOR|\bBALDE\b/;

const formatarNcm = (d) => (d && d.length === 8 ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d || "—");

// Sugere o NCM pelo tipo do produto. Devolve null quando o NCM atual já serve
// ou quando não há como saber (kits, produtos sem tipo reconhecido).
function sugerirNcm({ nome, descricao, ncm, categoria }) {
  const n = sem(`${nome} ${descricao || ""}`);
  const d = String(ncm || "").replace(/\D/g, "");
  if (SEM_SUGESTAO.test(sem(nome))) return null;
  let tipos = TIPOS_NCM.filter((t) => t.re.test(n) && !(t.exceto && t.exceto.test(n)));
  if (!tipos.length && categoria) {
    const c = sem(categoria);
    tipos = TIPOS_NCM.filter((t) => t.re.test(c) && !(t.exceto && t.exceto.test(c)));
  }
  if (!tipos.length) return null;
  const t = tipos[0];
  if (d.length === 8 && t.aceitos.some((a) => d.startsWith(a))) {
    return null;
  }
  // Vinho de 750 ml com 2204.29 (código antigo): sugere 2204.21, com menos certeza
  // Vinho em garrafão (mais de 2 L) é 2204.22: o subitem fica para o contador
  if (t.garrafao && /\b([3-9]|[1-9]\d) ?L\b|GARRAFAO|\b[3-5] ?LITROS/.test(n)) {
    return { tipo: t.tipo, ncm: "", certeza: "media",
      motivo: `${d.length === 8 ? formatarNcm(d) + ": " : d ? "NCM incompleto: " : "Sem NCM: "}vinho acima de 2 L é 2204.22 (subitem a confirmar com o contador)` };
  }
  const alvo = t.ncm;
  const valido = d.length === 8;
  const mesmaFamilia = valido && d.slice(0, 4) === alvo.slice(0, 4);
  return {
    tipo: t.tipo,
    ncm: alvo,
    certeza: t.semCerteza || mesmaFamilia ? "media" : "alta",
    motivo: !valido
      ? (d ? `NCM incompleto (${d}); ${t.tipo.toLowerCase()} é ${formatarNcm(alvo)}` : `Sem NCM; ${t.tipo.toLowerCase()} é ${formatarNcm(alvo)}`)
      : mesmaFamilia
        ? `${formatarNcm(d)} é de outra subdivisão; ${t.tipo.toLowerCase()} costuma ser ${formatarNcm(alvo)}`
        : `${formatarNcm(d)} não é de ${t.tipo.toLowerCase()}; o correto é ${formatarNcm(alvo)}`,
  };
}

async function listarNcm() {
  const { rows } = await pool.query(
    `SELECT p.id, p.nome, p.descricao, p.ncm, p.imagem, c.nome AS categoria, t.codigo AS perfil_codigo
     FROM produtos p LEFT JOIN categorias c ON c.id = p.categoria_id LEFT JOIN perfis_tributarios t ON t.id = p.perfil_id
     ORDER BY p.nome`);
  const sugestoes = [];
  const semSugestao = [];
  for (const p of rows) {
    const d = String(p.ncm || "");
    const s = sugerirNcm(p);
    if (s) sugestoes.push({ id: p.id, nome: p.nome, categoria: p.categoria, ncm: p.ncm, perfil: p.perfil_codigo, imagem: p.imagem, ...s, sugerido: s.ncm, ncm: p.ncm });
    else {
      const al = classificar({ nome: `${p.nome} ${p.descricao || ""}`, ncm: p.ncm, categoria: p.categoria }).alertas.filter((a) => a.campo === "ncm" && a.nivel === "erro");
      if (d.length !== 8 || al.length) semSugestao.push({ id: p.id, nome: p.nome, categoria: p.categoria, ncm: p.ncm, perfil: p.perfil_codigo, imagem: p.imagem, motivo: al.map((a) => a.texto).join("; ") || "Sem NCM" });
    }
  }
  const { rows: hist } = await pool.query(
    `SELECT h.id, h.produto_id, p.nome, h.de, h.para, h.por, h.em, h.desfeito FROM ncm_correcoes h JOIN produtos p ON p.id = h.produto_id
     ORDER BY h.em DESC, h.id DESC LIMIT 200`);
  return { sugestoes, semSugestao, historico: hist };
}

// itens: [{ id, ncm }] — grava o NCM, guarda o histórico e reaplica o perfil
async function corrigirNcm(itens, login) {
  if (!Array.isArray(itens) || !itens.length) throw new ErroFiscal("Escolha ao menos um produto.");
  if (itens.length > 2000) throw new ErroFiscal("Lista grande demais.");
  const cliente = await pool.connect();
  let alterados = 0;
  try {
    await cliente.query("BEGIN");
    for (const it of itens) {
      const id = Number(it && it.id);
      const d = String((it && it.ncm) || "").replace(/\D/g, "");
      if (d.length !== 8) throw new ErroFiscal(`NCM inválido (${(it && it.ncm) || "vazio"}): use 8 dígitos.`);
      if (!/^(0[1-9]|[1-8]\d|9[0-7])/.test(d)) throw new ErroFiscal(`NCM ${formatarNcm(d)} não existe (capítulo ${d.slice(0, 2)}).`);
      const { rows } = await cliente.query("SELECT ncm FROM produtos WHERE id = $1 FOR UPDATE", [id || 0]);
      if (!rows[0]) throw new ErroFiscal("Produto não encontrado.", 404);
      if (rows[0].ncm === d) continue;
      await cliente.query("UPDATE produtos SET ncm = $2, atualizado_em = now() WHERE id = $1", [id, d]);
      await cliente.query("INSERT INTO ncm_correcoes (produto_id, de, para, por) VALUES ($1, $2, $3, $4)", [id, rows[0].ncm, d, login || ""]);
      await classificarProduto(id, cliente);
      alterados++;
    }
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK");
    throw e;
  } finally {
    cliente.release();
  }
  return { alterados, ...(await listarNcm()) };
}

// Desfaz uma correção (só se o NCM ainda for o que foi gravado nela)
async function desfazerNcm(id) {
  const { rows } = await pool.query("SELECT * FROM ncm_correcoes WHERE id = $1", [id]);
  const h = rows[0];
  if (!h) throw new ErroFiscal("Correção não encontrada.", 404);
  if (h.desfeito) throw new ErroFiscal("Essa correção já foi desfeita.");
  const { rowCount } = await pool.query("UPDATE produtos SET ncm = $2, atualizado_em = now() WHERE id = $1 AND ncm = $3", [h.produto_id, h.de, h.para]);
  if (!rowCount) throw new ErroFiscal("O NCM desse produto foi alterado depois; corrija pela ficha do produto.", 409);
  await pool.query("UPDATE ncm_correcoes SET desfeito = TRUE WHERE id = $1", [id]);
  await classificarProduto(h.produto_id);
  return listarNcm();
}

module.exports = { ErroFiscal, PERFIS_PADRAO, classificar, semear, listarPerfis, salvarPerfil, reclassificar, classificarProduto, definirPerfil, sincronizarGrupos, alertasFiscais, sugerirNcm, listarNcm, corrigirNcm, desfazerNcm };
