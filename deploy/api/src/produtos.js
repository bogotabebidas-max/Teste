"use strict";
// Cadastro de produtos da central.
// Campos fiscais com os mesmos nomes/regras do cadastro do eGestor
// (refEanGtin, ncm, codigoCEST, origemFiscal, unidadeTributada, excecaoIPI,
// codigoBeneficioFiscal, codigoGrupoTributos, pesoBruto, pesoLiquido,
// anotacoesNFE, anotacoesInternas, precoCusto, controlarEstoque, estoque,
// estoqueMinimo, tags) + campos da loja online (preço promocional, esgotado,
// limite por pedido, foto própria).
const fs = require("fs/promises");
const path = require("path");
const crypto = require("crypto");
const { pool } = require("./db");
const { gtinValido } = require("./auditoria");
const fiscal = require("./fiscal");

const PASTA_IMAGENS = process.env.PASTA_IMAGENS || path.join(__dirname, "..", "imagens");

class ErroProduto extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// Tabela de origem da mercadoria (NF-e / eGestor origemFiscal)
const ORIGENS = {
  0: "0 – Nacional",
  1: "1 – Estrangeira, importação direta",
  2: "2 – Estrangeira, adquirida no mercado interno",
  3: "3 – Nacional, mais de 40% e até 70% de conteúdo importado",
  4: "4 – Nacional, processos produtivos básicos",
  5: "5 – Nacional, até 40% de conteúdo importado",
  6: "6 – Estrangeira, importação direta, sem similar nacional",
  7: "7 – Estrangeira, mercado interno, sem similar nacional",
  8: "8 – Nacional, mais de 70% de conteúdo importado",
};

// Preço que a loja cobra: o promocional, quando válido
const SQL_PRECO_FINAL = `CASE WHEN p.preco_promocional IS NOT NULL AND p.preco_promocional < p.preco
  THEN p.preco_promocional ELSE p.preco END`;
// Esgotado: marcado à mão, ou estoque controlado zerado
const SQL_ESGOTADO = `(p.esgotado OR (p.controlar_estoque AND COALESCE(p.estoque, 0) <= 0))`;

const COLUNAS = `p.id, p.codigo_origem, p.nome, p.descricao, p.categoria_id, c.nome AS categoria, p.preco,
  p.preco_promocional, p.preco_custo, p.gelada, p.ativo, p.esgotado, p.qtd_maxima, p.imagem, p.tags,
  p.codigo_proprio, p.ean, p.ncm, p.cest, p.origem, p.unidade, p.excecao_ipi, p.beneficio_fiscal,
  p.grupo_tributos, g.descricao AS grupo_descricao, p.peso_bruto, p.peso_liquido, p.anotacoes_nfe,
  p.anotacoes_internas, p.controlar_estoque, p.estoque, p.estoque_minimo, p.egestor_codigo,
  e.dados->>'descricao' AS egestor_descricao, p.atualizado_em,
  p.perfil_id, p.perfil_manual, p.perfil_motivo, t.codigo AS perfil_codigo, t.nome AS perfil_nome, t.cfop AS perfil_cfop,
  t.csosn AS perfil_csosn, t.cst_pis AS perfil_cst_pis, t.cst_cofins AS perfil_cst_cofins, t.tem_st AS perfil_tem_st,
  t.exige_cest AS perfil_exige_cest, t.mercadoria AS perfil_mercadoria, t.egestor_grupo AS perfil_egestor_grupo,
  s.grupo AS sphera_grupo, ${SQL_ESGOTADO} AS esgotado_agora`;
const FROM = `FROM produtos p LEFT JOIN categorias c ON c.id = p.categoria_id
  LEFT JOIN egestor_grupos_trib g ON g.codigo = p.grupo_tributos
  LEFT JOIN egestor_produtos e ON e.codigo = p.egestor_codigo
  LEFT JOIN perfis_tributarios t ON t.id = p.perfil_id
  LEFT JOIN sphera_produtos s ON s.codigo = p.sphera_codigo`;

const num = (v) => (v === null || v === undefined ? null : Number(v));
function formatar(r, eansRepetidos, temGrupos) {
  const p = {
    ...r,
    preco: num(r.preco), preco_promocional: num(r.preco_promocional), preco_custo: num(r.preco_custo),
    peso_bruto: num(r.peso_bruto), peso_liquido: num(r.peso_liquido),
    estoque: num(r.estoque), estoque_minimo: num(r.estoque_minimo),
  };
  p.alertas = alertas(p, eansRepetidos, temGrupos);
  return p;
}

// O que falta para a nota fiscal sair certa (mesmas regras da auditoria do eGestor)
function alertas(p, eansRepetidos = new Set(), temGrupos = false) {
  const a = [];
  // NCM, CEST e perfil tributário: regras do módulo fiscal
  a.push(...fiscal.alertasFiscais(p));
  if (!p.ean) a.push({ nivel: "atencao", campo: "ean", texto: "Sem código de barras (EAN)" });
  else if (eansRepetidos.has(p.ean)) a.push({ nivel: "erro", campo: "ean", texto: "Código de barras repetido em outro produto" });
  // Sem grupo do eGestor: o aviso fica no perfil (o grupo vem dele)
  if (p.grupo_tributos != null && temGrupos && !p.grupo_descricao) a.push({ nivel: "atencao", campo: "grupo_tributos", texto: "Grupo tributário não existe no eGestor" });
  if (p.origem === null || p.origem === "") a.push({ nivel: "atencao", campo: "origem", texto: "Sem origem da mercadoria" });
  return a;
}

async function contexto(cliente = pool) {
  const { rows: rep } = await cliente.query(
    "SELECT ean FROM produtos WHERE ean IS NOT NULL AND ean <> 'SEM GTIN' GROUP BY ean HAVING count(*) > 1");
  const { rows: g } = await cliente.query("SELECT count(*)::int AS n FROM egestor_grupos_trib");
  return { eansRepetidos: new Set(rep.map((r) => r.ean)), temGrupos: g[0].n > 0 };
}

async function listar() {
  const { rows } = await pool.query(`SELECT ${COLUNAS} ${FROM} ORDER BY c.ordem NULLS LAST, c.nome, p.nome`);
  const { eansRepetidos, temGrupos } = await contexto();
  return rows.map((r) => formatar(r, eansRepetidos, temGrupos));
}

async function obter(id) {
  const { rows } = await pool.query(`SELECT ${COLUNAS} ${FROM} WHERE p.id = $1`, [id]);
  if (!rows[0]) throw new ErroProduto("Produto não encontrado.", 404);
  const { eansRepetidos, temGrupos } = await contexto();
  return formatar(rows[0], eansRepetidos, temGrupos);
}

// Listas de apoio do formulário
async function opcoes() {
  const [{ rows: categorias }, { rows: grupos }, { rows: unidades }] = await Promise.all([
    pool.query("SELECT id, nome, ativa FROM categorias ORDER BY ordem, nome"),
    pool.query("SELECT codigo, descricao FROM egestor_grupos_trib ORDER BY codigo"),
    pool.query("SELECT DISTINCT unidade FROM produtos WHERE unidade <> '' ORDER BY 1"),
  ]);
  const { rows: perfis } = await pool.query(
    "SELECT id, codigo, nome, cfop, csosn, cst_pis, cst_cofins, tem_st, exige_cest, mercadoria, egestor_grupo FROM perfis_tributarios ORDER BY ordem, codigo");
  const padrao = ["UN", "CX", "FD", "PCT", "GF", "LT", "KG", "L"];
  return {
    categorias, grupos, perfis, origens: Object.entries(ORIGENS).map(([valor, texto]) => ({ valor, texto })),
    unidades: [...new Set([...padrao, ...unidades.map((u) => u.unidade)])],
  };
}

// --------------------------------------------------------------- validação
function txt(v, max, campo, obrigatorio = false) {
  const s = v == null ? "" : String(v).trim().replace(/[ \t]+/g, " ");
  if (obrigatorio && !s) throw new ErroProduto(`Preencha ${campo}.`);
  if (s.length > max) throw new ErroProduto(`${campo[0].toUpperCase() + campo.slice(1)}: no máximo ${max} caracteres.`);
  return s;
}
function numero(v, campo, { min = 0, max = 999999, casas = 2, nulo = true } = {}) {
  if (v === null || v === undefined || v === "") {
    if (nulo) return null;
    throw new ErroProduto(`Preencha ${campo}.`);
  }
  // "1.234,56" (com vírgula: ponto é milhar) ou "0.355" (sem vírgula: ponto é decimal)
  const s = String(v).replace(/\s|R\$/g, "");
  const n = typeof v === "number" ? v : Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
  if (!Number.isFinite(n) || n < min || n > max) throw new ErroProduto(`${campo[0].toUpperCase() + campo.slice(1)} inválido.`);
  const f = 10 ** casas;
  return Math.round(n * f) / f;
}
function inteiro(v, campo, min, max) {
  const n = numero(v, campo, { min, max, casas: 0 });
  return n;
}
const digitos = (v) => String(v ?? "").replace(/\D/g, "");

// Converte o corpo da requisição em colunas. parcial = só os campos enviados.
async function validar(b, atual, cliente) {
  const c = {};
  const tem = (k) => b[k] !== undefined;
  if (tem("nome") || !atual) c.nome = txt(b.nome, 120, "o nome", true);
  if (tem("descricao")) c.descricao = txt(b.descricao, 300, "a descrição");
  if (tem("categoria_id") || tem("nova_categoria") || !atual) {
    const nova = txt(b.nova_categoria, 60, "a nova categoria");
    if (nova) {
      const { rows } = await cliente.query(
        `INSERT INTO categorias (nome, ordem) VALUES ($1, (SELECT COALESCE(max(ordem), 0) + 1 FROM categorias))
         ON CONFLICT (nome) DO UPDATE SET nome = EXCLUDED.nome RETURNING id`, [nova]);
      c.categoria_id = rows[0].id;
    } else {
      const id = Number(b.categoria_id);
      const { rows } = await cliente.query("SELECT id FROM categorias WHERE id = $1", [id || 0]);
      if (!rows[0]) throw new ErroProduto("Escolha a categoria.");
      c.categoria_id = id;
    }
  }
  if (tem("preco") || !atual) c.preco = numero(b.preco, "o preço", { max: 99999, nulo: false });
  if (tem("preco_promocional")) c.preco_promocional = numero(b.preco_promocional, "o preço promocional", { max: 99999 });
  if (tem("preco_custo")) c.preco_custo = numero(b.preco_custo, "o preço de custo", { max: 99999 });
  const preco = c.preco ?? (atual && atual.preco);
  const promo = tem("preco_promocional") ? c.preco_promocional : atual && atual.preco_promocional;
  if (promo != null && (promo <= 0 || promo >= preco)) throw new ErroProduto("O preço promocional precisa ser maior que zero e menor que o preço normal.");
  for (const k of ["gelada", "ativo", "esgotado", "controlar_estoque"]) if (tem(k)) c[k] = Boolean(b[k]);
  if (tem("qtd_maxima")) c.qtd_maxima = inteiro(b.qtd_maxima, "o limite por pedido", 1, 99);
  if (tem("tags")) {
    const lista = (Array.isArray(b.tags) ? b.tags : String(b.tags || "").split(","))
      .map((t) => String(t).trim().replace(/\s+/g, " ").toLowerCase()).filter(Boolean);
    if (lista.length > 15) throw new ErroProduto("Use no máximo 15 palavras de busca.");
    if (lista.some((t) => t.length > 30)) throw new ErroProduto("Cada palavra de busca pode ter até 30 caracteres.");
    c.tags = [...new Set(lista)];
  }
  // ---- fiscal (eGestor)
  if (tem("codigo_proprio")) c.codigo_proprio = txt(b.codigo_proprio, 30, "o código próprio") || null;
  if (tem("ean")) {
    const s = String(b.ean ?? "").trim();
    if (!s) c.ean = null;
    else if (/^sem ?gtin$/i.test(s)) c.ean = "SEM GTIN";
    else {
      const d = digitos(s);
      if (d !== s.replace(/\s/g, "")) throw new ErroProduto("O código de barras (EAN) deve ter só números, ou SEM GTIN.");
      if (!gtinValido(d)) throw new ErroProduto("Código de barras (EAN) inválido: confira os números (8, 12, 13 ou 14 dígitos).");
      c.ean = d;
    }
  }
  if (tem("ncm")) {
    const d = digitos(b.ncm);
    if (d && d.length !== 8) throw new ErroProduto("O NCM deve ter 8 dígitos.");
    c.ncm = d || null;
  }
  if (tem("cest")) {
    const d = digitos(b.cest);
    if (d && d.length !== 7) throw new ErroProduto("O CEST deve ter 7 dígitos.");
    c.cest = d || null;
  }
  if (tem("origem")) {
    const s = String(b.origem ?? "").trim();
    if (s && !ORIGENS[s]) throw new ErroProduto("Origem da mercadoria inválida (use 0 a 8).");
    c.origem = s === "" ? null : s;
  }
  if (tem("unidade")) c.unidade = txt(b.unidade, 6, "a unidade").toUpperCase() || "UN";
  if (tem("excecao_ipi")) c.excecao_ipi = inteiro(b.excecao_ipi, "a exceção da TIPI", 0, 999);
  if (tem("beneficio_fiscal")) c.beneficio_fiscal = txt(b.beneficio_fiscal, 10, "o código de benefício fiscal").toUpperCase() || null;
  if (tem("grupo_tributos")) c.grupo_tributos = inteiro(b.grupo_tributos, "o grupo tributário", 0, 2147483647);
  if (tem("peso_bruto")) c.peso_bruto = numero(b.peso_bruto, "o peso bruto", { max: 9999, casas: 3 });
  if (tem("peso_liquido")) c.peso_liquido = numero(b.peso_liquido, "o peso líquido", { max: 9999, casas: 3 });
  if (tem("anotacoes_nfe")) c.anotacoes_nfe = txt(b.anotacoes_nfe, 500, "as informações para a nota");
  if (tem("anotacoes_internas")) c.anotacoes_internas = txt(b.anotacoes_internas, 1000, "as anotações internas");
  if (tem("estoque")) c.estoque = numero(b.estoque, "o estoque", { min: -999999, casas: 3 });
  if (tem("estoque_minimo")) c.estoque_minimo = numero(b.estoque_minimo, "o estoque mínimo", { casas: 3 });
  if (tem("egestor_codigo")) {
    const n = inteiro(b.egestor_codigo, "o produto do eGestor", 1, 2147483647);
    if (n != null) {
      const { rows } = await cliente.query("SELECT 1 FROM egestor_produtos WHERE codigo = $1", [n]);
      if (!rows[0]) throw new ErroProduto("Produto do eGestor não encontrado. Sincronize e tente de novo.");
      const { rows: outro } = await cliente.query("SELECT nome FROM produtos WHERE egestor_codigo = $1 AND id <> $2", [n, atual ? atual.id : 0]);
      if (outro[0]) throw new ErroProduto(`Esse produto do eGestor já está ligado a "${outro[0].nome}".`);
    }
    c.egestor_codigo = n;
  }
  return c;
}

async function salvar(id, b) {
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    let atual = null;
    if (id) {
      const { rows } = await cliente.query("SELECT * FROM produtos WHERE id = $1 FOR UPDATE", [id]);
      if (!rows[0]) throw new ErroProduto("Produto não encontrado.", 404);
      atual = { ...rows[0], preco: num(rows[0].preco), preco_promocional: num(rows[0].preco_promocional) };
    }
    const c = await validar(b || {}, atual, cliente);
    const chaves = Object.keys(c);
    if (id && !chaves.length) throw new ErroProduto("Nada para alterar.");
    let novoId = id;
    if (id) {
      const sets = chaves.map((k, i) => `${k} = $${i + 1}`);
      await cliente.query(`UPDATE produtos SET ${sets.join(", ")}, atualizado_em = now() WHERE id = $${chaves.length + 1}`, [...chaves.map((k) => c[k]), id]);
    } else {
      const { rows } = await cliente.query(
        `INSERT INTO produtos (${chaves.join(", ")}) VALUES (${chaves.map((_, i) => "$" + (i + 1)).join(", ")}) RETURNING id`,
        chaves.map((k) => c[k]));
      novoId = rows[0].id;
    }
    await fiscal.classificarProduto(novoId, cliente);
    await cliente.query("COMMIT");
    return obter(novoId);
  } catch (e) {
    await cliente.query("ROLLBACK");
    if (e.code === "23505") throw new ErroProduto("Já existe outro produto com esse dado.");
    throw e;
  } finally {
    cliente.release();
  }
}

// ------------------------------------------------------------------ eGestor
async function buscarEgestor(termo) {
  const t = String(termo || "").trim();
  const { rows } = await pool.query(
    `SELECT e.codigo, e.dados->>'descricao' AS descricao, e.dados->>'refEanGtin' AS ean,
            (e.dados->>'precoVenda')::numeric AS preco, p.nome AS ligado_a
     FROM egestor_produtos e LEFT JOIN produtos p ON p.egestor_codigo = e.codigo
     WHERE $1 = '' OR e.dados->>'descricao' ILIKE '%' || $1 || '%' OR e.dados->>'refEanGtin' = $1
        OR e.dados->>'codigoProprio' ILIKE $1 OR e.codigo::text = $1
     ORDER BY e.dados->>'descricao' LIMIT 20`, [t]);
  return rows.map((r) => ({ ...r, preco: num(r.preco) }));
}

// Campos do eGestor convertidos para o formulário (para "Copiar do eGestor")
async function dadosEgestor(codigo) {
  const { rows } = await pool.query("SELECT dados FROM egestor_produtos WHERE codigo = $1", [Number(codigo) || 0]);
  if (!rows[0]) throw new ErroProduto("Produto do eGestor não encontrado.", 404);
  const d = rows[0].dados;
  const v = (x) => (x === undefined || x === null ? "" : x);
  return {
    egestor_codigo: Number(codigo),
    descricao_egestor: d.descricao || "",
    codigo_proprio: v(d.codigoProprio),
    ean: /^sem ?gtin$/i.test(String(d.refEanGtin || "")) ? "SEM GTIN" : digitos(d.refEanGtin),
    ncm: digitos(d.ncm), cest: digitos(d.codigoCEST),
    origem: d.origemFiscal === undefined || d.origemFiscal === null ? "" : String(d.origemFiscal),
    unidade: v(d.unidadeTributada), excecao_ipi: v(d.excecaoIPI), beneficio_fiscal: v(d.codigoBeneficioFiscal),
    grupo_tributos: v(d.codigoGrupoTributos), peso_bruto: v(d.pesoBruto), peso_liquido: v(d.pesoLiquido),
    anotacoes_nfe: v(d.anotacoesNFE), preco_custo: v(d.precoCusto), preco_venda: v(d.precoVenda),
    controlar_estoque: Boolean(d.controlarEstoque), estoque: v(d.estoque), estoque_minimo: v(d.estoqueMinimo),
  };
}

// --------------------------------------------------------------- imagens
// A central já manda a foto reduzida (WebP/JPEG). Aqui só conferimos o tipo
// pelos primeiros bytes, para não gravar outra coisa como imagem.
function tipoImagem(buf) {
  if (buf.length > 12 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") return "webp";
  if (buf.length > 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.length > 8 && buf.toString("hex", 0, 8) === "89504e470d0a1a0a") return "png";
  return null;
}

async function gravarImagem(id, buf) {
  const ext = tipoImagem(buf);
  if (!ext) throw new ErroProduto("Envie uma foto em JPG, PNG ou WebP.");
  const { rows } = await pool.query("SELECT imagem FROM produtos WHERE id = $1", [id]);
  if (!rows[0]) throw new ErroProduto("Produto não encontrado.", 404);
  await fs.mkdir(PASTA_IMAGENS, { recursive: true });
  const nome = `p${id}-${crypto.randomBytes(5).toString("hex")}.${ext}`;
  await fs.writeFile(path.join(PASTA_IMAGENS, nome), buf);
  await pool.query("UPDATE produtos SET imagem = $1, atualizado_em = now() WHERE id = $2", ["/imagens/" + nome, id]);
  await apagarLocal(rows[0].imagem);
  return "/imagens/" + nome;
}

async function removerImagem(id) {
  const { rows } = await pool.query("SELECT imagem FROM produtos WHERE id = $1", [id]);
  if (!rows[0]) throw new ErroProduto("Produto não encontrado.", 404);
  await pool.query("UPDATE produtos SET imagem = '', atualizado_em = now() WHERE id = $1", [id]);
  await apagarLocal(rows[0].imagem);
}

async function apagarLocal(url) {
  const m = /^\/imagens\/(p\d+-[0-9a-f]+\.(webp|jpg|png))$/.exec(url || "");
  if (m) await fs.unlink(path.join(PASTA_IMAGENS, m[1])).catch(() => {});
}

// Traz para o nosso servidor as fotos que ainda estão no Delivery VIP
// (elas somem quando o contrato acabar).
let importando = null;
async function importarImagens() {
  if (importando) return importando;
  const { rows } = await pool.query("SELECT id, imagem FROM produtos WHERE imagem LIKE 'http%'");
  const estado = { total: rows.length, feitas: 0, falhas: 0, rodando: true };
  importando = estado;
  (async () => {
    for (const p of rows) {
      try {
        const r = await fetch(p.imagem, { headers: { Accept: "image/webp,image/jpeg,image/png" }, signal: AbortSignal.timeout(15000) });
        if (!r.ok) throw new Error("HTTP " + r.status);
        const buf = Buffer.from(await r.arrayBuffer());
        if (buf.length > 3 * 1024 * 1024) throw new Error("grande demais");
        await gravarImagem(p.id, buf);
        estado.feitas++;
      } catch (e) {
        estado.falhas++;
        console.error(`Foto do produto ${p.id} não veio: ${e.message}`);
      }
      await new Promise((ok) => setTimeout(ok, 300));
    }
    estado.rodando = false;
    setTimeout(() => { if (importando === estado) importando = null; }, 10 * 60 * 1000).unref();
  })();
  return estado;
}
const statusImportacao = async () => {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM produtos WHERE imagem LIKE 'http%'");
  return { externas: rows[0].n, importacao: importando };
};

module.exports = {
  listar, obter, opcoes, salvar, buscarEgestor, dadosEgestor, gravarImagem, removerImagem,
  importarImagens, statusImportacao, alertas, tipoImagem, ErroProduto, SQL_PRECO_FINAL, SQL_ESGOTADO, ORIGENS,
};
