"use strict";
// Cadastro exportado do Sphera (lista_produtos.csv) e a revisão das ligações
// entre os produtos do site e os do Sphera. Nada muda no cadastro da loja até
// alguém clicar em "Aplicar": a revisão só guarda as decisões.
const { pool } = require("./db");
const { gtinValido } = require("./auditoria");

class ErroSphera extends Error { constructor(m, status = 400) { super(m); this.status = status; } }

// Faixas de confiança da sugestão (nota 0–100)
const ALTA = 75;
const MEDIA = 50;

// ----------------------------------------------------------------- CSV

function lerCsv(texto) {
  const linhas = [];
  let campo = "", linha = [], aspas = false;
  const s = texto.replace(/^\uFEFF/, "");
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (aspas) {
      if (c === '"' && s[i + 1] === '"') { campo += '"'; i++; }
      else if (c === '"') aspas = false;
      else campo += c;
    } else if (c === '"') aspas = true;
    else if (c === ";") { linha.push(campo); campo = ""; }
    else if (c === "\n" || c === "\r") {
      if (c === "\r" && s[i + 1] === "\n") i++;
      linha.push(campo); campo = "";
      if (linha.some((x) => x.trim())) linhas.push(linha);
      linha = [];
    } else campo += c;
  }
  linha.push(campo);
  if (linha.some((x) => x.trim())) linhas.push(linha);
  return linhas;
}

// "1.234,56" -> 1234.56
const numeroBr = (v) => {
  const s = String(v || "").trim();
  if (!s) return null;
  const n = Number(s.replace(/\./g, "").replace(",", "."));
  return Number.isFinite(n) ? n : null;
};

function interpretar(texto) {
  const linhas = lerCsv(String(texto || ""));
  if (linhas.length < 2) throw new ErroSphera("O arquivo está vazio ou não é a exportação de produtos do Sphera.");
  const cab = linhas[0].map((c) => c.trim().toLowerCase().replace(/[^a-z]/g, ""));
  const col = (nome) => cab.indexOf(nome);
  const ix = { codigo: col("codigo"), nome: col("nome"), interno: col("codinterno"), ean: col("codean"), ncm: col("codncm"),
    grupo: col("grupo"), valor: col("valor"), estoque: col("estoque"), status: col("status") };
  if (ix.codigo < 0 || ix.nome < 0) {
    throw new ErroSphera("Não encontrei as colunas \"Codigo\" e \"Nome\". Envie a lista de produtos exportada do Sphera (CSV separado por ponto e vírgula).");
  }
  const pega = (l, i) => (i >= 0 ? String(l[i] ?? "").trim() : "");
  const vistos = new Set();
  const itens = [];
  for (const l of linhas.slice(1)) {
    const codigo = Number(pega(l, ix.codigo));
    const nome = pega(l, ix.nome).replace(/\s+/g, " ");
    if (!Number.isInteger(codigo) || codigo <= 0 || !nome || vistos.has(codigo)) continue;
    vistos.add(codigo);
    const ean = pega(l, ix.ean);
    itens.push({
      codigo, nome,
      cod_interno: pega(l, ix.interno),
      ean: /^sem ?gtin$/i.test(ean) ? "" : ean.replace(/\s/g, ""),
      ncm: pega(l, ix.ncm),
      grupo: pega(l, ix.grupo),
      preco: numeroBr(pega(l, ix.valor)),
      estoque: numeroBr(pega(l, ix.estoque)),
      ativo: ix.status < 0 || !/^inativo$/i.test(pega(l, ix.status)),
    });
  }
  if (!itens.length) throw new ErroSphera("Nenhum produto válido no arquivo.");
  return itens;
}

// ------------------------------------------------------------ semelhança

const VAZIAS = new Set(["de", "da", "do", "c", "s", "com", "lata", "garrafa", "long", "neck", "tradicional", "un", "und", "unidade"]);
function normalizar(s) {
  let t = String(s || "").replace(/[´`'’]/g, "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/produto para maiores de 18 anos|necessario casco|sem casco|embalagem/g, " ")
    .replace(/latao/g, "473ml").replace(/long neck/g, "ln").replace(/litros?/g, "l");
  t = t.replace(/(\d+)[,.](\d+)\s*l\b/g, (_, a, b) => `${Number(a) * 1000 + Number(b.padEnd(3, "0").slice(0, 3))}ml`);
  t = t.replace(/(\d+)\s*l\b/g, (_, a) => `${Number(a) * 1000}ml`);
  t = t.replace(/(\d+)\s*(ml|g|kg)\b/g, "$1$2").replace(/[^a-z0-9]+/g, " ");
  return t.split(" ").filter((w) => w && !VAZIAS.has(w)).join(" ");
}
function bigramas(s) {
  const m = new Map();
  for (let i = 0; i < s.length - 1; i++) { const b = s.slice(i, i + 2); m.set(b, (m.get(b) || 0) + 1); }
  return m;
}
function preparar(texto) {
  const n = normalizar(texto);
  const palavras = new Set(n.split(" ").filter(Boolean));
  return { n, palavras, numeros: new Set([...palavras].filter((w) => /\d/.test(w))), bi: bigramas(n) };
}
function nota(a, b) {
  if (!a.palavras.size || !b.palavras.size) return 0;
  let comuns = 0;
  for (const w of a.palavras) if (b.palavras.has(w)) comuns++;
  const jaccard = comuns / (a.palavras.size + b.palavras.size - comuns);
  let inter = 0, ta = 0, tb = 0;
  for (const [k, v] of a.bi) { ta += v; inter += Math.min(v, b.bi.get(k) || 0); }
  for (const v of b.bi.values()) tb += v;
  const dice = ta + tb ? (2 * inter) / (ta + tb) : 0;
  let s = 0.6 * jaccard + 0.4 * dice;
  if (a.numeros.size && b.numeros.size && ![...a.numeros].some((w) => b.numeros.has(w))) s -= 0.25;
  return Math.max(0, Math.round(s * 100));
}
const textoDoSite = (p) => `${p.nome} ${String(p.descricao || "").split("\n")[0]}`;

// Melhor produto do Sphera para um produto do site
function sugerir(p, base) {
  const ean = String(p.ean || "").trim();
  if (ean && gtinValido(ean)) {
    const mesmo = base.porEan.get(ean);
    if (mesmo) return { sugestao: mesmo.codigo, nota: 100, motivo: "Mesmo código de barras" };
  }
  const alvo = preparar(textoDoSite(p));
  let melhor = { sugestao: null, nota: 0, motivo: "" };
  for (const s of base.lista) {
    const n = nota(alvo, s.prep);
    if (n > melhor.nota) melhor = { sugestao: s.codigo, nota: n, motivo: "Nome parecido" };
  }
  // O Delivery VIP usava o código do Sphera como id na maioria dos produtos,
  // mas alguns foram reaproveitados para outro item: só vale com nome parecido
  const cod = /^\d+$/.test(String(p.codigo_origem || "")) ? base.porCodigo.get(Number(p.codigo_origem)) : null;
  if (cod && [...alvo.palavras].some((w) => !/^\d/.test(w) && cod.prep.palavras.has(w))) {
    const n = nota(alvo, cod.prep);
    if (n >= 45) return { sugestao: cod.codigo, nota: Math.max(n, 90), motivo: "Mesmo código do Delivery VIP" };
    if (melhor.nota < ALTA || melhor.sugestao === cod.codigo) {
      return { sugestao: cod.codigo, nota: 60, motivo: "Mesmo código do Delivery VIP, mas o nome é diferente" };
    }
  }
  return melhor;
}

async function carregarBase(cliente = pool) {
  const { rows } = await cliente.query("SELECT codigo, nome, ean FROM sphera_produtos WHERE ativo");
  const lista = rows.map((r) => ({ ...r, prep: preparar(r.nome) }));
  const porEan = new Map();
  for (const r of lista) if (r.ean && !porEan.has(r.ean)) porEan.set(r.ean, r);
  return { lista, porCodigo: new Map(lista.map((r) => [r.codigo, r])), porEan };
}

// Calcula a sugestão dos produtos ainda não revisados (e dos novos)
async function atualizarSugestoes(cliente = pool, todos = false) {
  const base = await carregarBase(cliente);
  if (!base.lista.length) return 0;
  const { rows } = await cliente.query(
    `SELECT p.id, p.nome, p.descricao, p.ean, p.codigo_origem FROM produtos p
     LEFT JOIN sphera_vinculos v ON v.produto_id = p.id
     WHERE v.produto_id IS NULL ${todos ? "OR v.situacao = 'pendente'" : ""}`);
  for (const p of rows) {
    const s = sugerir(p, base);
    await cliente.query(
      `INSERT INTO sphera_vinculos (produto_id, sugestao, nota, motivo) VALUES ($1, $2, $3, $4)
       ON CONFLICT (produto_id) DO UPDATE SET sugestao = EXCLUDED.sugestao, nota = EXCLUDED.nota, motivo = EXCLUDED.motivo
       WHERE sphera_vinculos.situacao = 'pendente'`,
      [p.id, s.sugestao, s.nota, s.motivo]);
  }
  return rows.length;
}

// ------------------------------------------------------------- importar

async function importar(texto, nomeArquivo, usuario) {
  const itens = interpretar(texto);
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    await cliente.query("DELETE FROM sphera_produtos");
    for (let i = 0; i < itens.length; i += 500) {
      const lote = itens.slice(i, i + 500);
      const vals = [];
      const marcas = lote.map((it, j) => {
        vals.push(it.codigo, it.nome, it.cod_interno, it.ean, it.ncm, it.grupo, it.preco, it.estoque, it.ativo);
        const b = j * 9;
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9})`;
      });
      await cliente.query(
        `INSERT INTO sphera_produtos (codigo, nome, cod_interno, ean, ncm, grupo, preco, estoque, ativo) VALUES ${marcas.join(",")}`, vals);
    }
    await atualizarSugestoes(cliente, true);
    const info = {
      arquivo: String(nomeArquivo || "").slice(0, 120), em: new Date().toISOString(), por: usuario,
      total: itens.length, ativos: itens.filter((i) => i.ativo).length,
    };
    await cliente.query(
      `INSERT INTO configuracoes (chave, valor, atualizado_em) VALUES ('sphera_importacao', $1, now())
       ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`, [info]);
    await cliente.query("COMMIT");
    return info;
  } catch (e) {
    await cliente.query("ROLLBACK");
    throw e;
  } finally {
    cliente.release();
  }
}

// --------------------------------------------------------------- revisão

const COLS_SPHERA = (a) => `json_build_object('codigo', ${a}.codigo, 'nome', ${a}.nome, 'ean', ${a}.ean, 'ncm', ${a}.ncm,
  'grupo', ${a}.grupo, 'preco', ${a}.preco, 'ativo', ${a}.ativo)`;

async function revisao() {
  const { rows: cfg } = await pool.query("SELECT valor FROM configuracoes WHERE chave = 'sphera_importacao'");
  const importacao = cfg[0] ? cfg[0].valor : null;
  if (!importacao) return { importacao: null, itens: [], resumo: null };
  await atualizarSugestoes();
  const { rows } = await pool.query(
    `SELECT p.id, p.nome, p.descricao, p.preco, p.imagem, p.ativo, p.ean, p.ncm, p.sphera_codigo, c.nome AS categoria,
            v.situacao, v.nota, v.motivo, v.preco_de, v.revisado_por, v.revisado_em, v.aplicado,
            CASE WHEN s.codigo IS NOT NULL THEN ${COLS_SPHERA("s")} END AS sugestao,
            CASE WHEN e.codigo IS NOT NULL THEN ${COLS_SPHERA("e")} END AS escolhido
     FROM produtos p
     JOIN sphera_vinculos v ON v.produto_id = p.id
     LEFT JOIN categorias c ON c.id = p.categoria_id
     LEFT JOIN sphera_produtos s ON s.codigo = v.sugestao
     LEFT JOIN sphera_produtos e ON e.codigo = v.escolhido
     ORDER BY p.nome`);
  const itens = rows.map((r) => ({
    ...r,
    faixa: r.nota >= ALTA ? "alta" : r.nota >= MEDIA ? "media" : "baixa",
    // ligação confirmada ainda não gravada no cadastro (ou desfeita depois de gravada)
    aplicar: (r.situacao === "confirmado" && r.escolhido && (r.sphera_codigo !== r.escolhido.codigo ||
      (r.preco_de === "sphera" && Number(r.escolhido.preco) > 0 && Math.abs(Number(r.escolhido.preco) - Number(r.preco)) >= 0.005) ||
      (r.preco_de === "site" && r.aplicado && r.aplicado.preco_novo !== undefined))) ||
      (r.situacao !== "confirmado" && r.sphera_codigo !== null),
    aplicado: undefined,
  }));
  const conta = (f) => itens.filter(f).length;
  return {
    importacao,
    itens,
    resumo: {
      total: itens.length,
      pendentes: conta((i) => i.situacao === "pendente"),
      confirmados: conta((i) => i.situacao === "confirmado"),
      semVinculo: conta((i) => i.situacao === "sem_vinculo"),
      altasPendentes: conta((i) => i.situacao === "pendente" && i.faixa === "alta" && i.sugestao),
      aAplicar: conta((i) => i.aplicar),
      soNoSphera: (await pool.query(
        `SELECT count(*)::int AS n FROM sphera_produtos s WHERE s.ativo AND NOT EXISTS
         (SELECT 1 FROM sphera_vinculos v WHERE v.situacao = 'confirmado' AND v.escolhido = s.codigo)`)).rows[0].n,
    },
  };
}

async function buscar(termo) {
  const t = String(termo || "").trim().slice(0, 60);
  if (!t) return [];
  const { rows } = await pool.query(
    `SELECT s.codigo, s.nome, s.ean, s.ncm, s.grupo, s.preco, s.ativo, p.nome AS ligado_a
     FROM sphera_produtos s
     LEFT JOIN sphera_vinculos v ON v.escolhido = s.codigo AND v.situacao = 'confirmado'
     LEFT JOIN produtos p ON p.id = v.produto_id
     WHERE s.codigo::text = $1 OR s.ean = $1 OR translate(lower(s.nome), 'áàâãéêíóôõúüç', 'aaaaeeiooouuc') LIKE '%' || $2 || '%'
     ORDER BY (s.codigo::text = $1 OR s.ean = $1) DESC, s.ativo DESC, s.nome LIMIT 30`,
    [t, t.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()]);
  if (rows.length >= 5) return rows;
  // Poucos resultados pelo trecho exato: completa com os nomes mais parecidos
  const base = await carregarBase();
  const alvo = preparar(t);
  const extra = base.lista.map((s) => ({ codigo: s.codigo, n: nota(alvo, s.prep) }))
    .filter((x) => x.n >= 30 && !rows.some((r) => r.codigo === x.codigo))
    .sort((a, b) => b.n - a.n).slice(0, 10).map((x) => x.codigo);
  if (!extra.length) return rows;
  const { rows: mais } = await pool.query(
    `SELECT s.codigo, s.nome, s.ean, s.ncm, s.grupo, s.preco, s.ativo, p.nome AS ligado_a
     FROM sphera_produtos s
     LEFT JOIN sphera_vinculos v ON v.escolhido = s.codigo AND v.situacao = 'confirmado'
     LEFT JOIN produtos p ON p.id = v.produto_id
     WHERE s.codigo = ANY($1)`, [extra]);
  return rows.concat(extra.map((c) => mais.find((m) => m.codigo === c)).filter(Boolean));
}

async function decidir(produtoId, b, usuario) {
  const situacao = b.situacao;
  if (!["pendente", "confirmado", "sem_vinculo"].includes(situacao)) throw new ErroSphera("Decisão inválida.");
  const precoDe = b.preco_de === "sphera" ? "sphera" : "site";
  const { rows: v } = await pool.query("SELECT sugestao FROM sphera_vinculos WHERE produto_id = $1", [produtoId]);
  if (!v[0]) throw new ErroSphera("Produto não encontrado na revisão.", 404);
  let escolhido = null;
  if (situacao === "confirmado") {
    escolhido = b.codigo === undefined || b.codigo === null ? v[0].sugestao : Number(b.codigo);
    if (!Number.isInteger(escolhido)) throw new ErroSphera("Escolha o produto do Sphera.");
    const { rows: s } = await pool.query("SELECT 1 FROM sphera_produtos WHERE codigo = $1", [escolhido]);
    if (!s[0]) throw new ErroSphera("Esse código não existe na exportação do Sphera.", 404);
    const { rows: outro } = await pool.query(
      `SELECT p.nome FROM sphera_vinculos v JOIN produtos p ON p.id = v.produto_id
       WHERE v.escolhido = $1 AND v.situacao = 'confirmado' AND v.produto_id <> $2`, [escolhido, produtoId]);
    if (outro[0]) throw new ErroSphera(`Esse produto do Sphera já está ligado a "${outro[0].nome}". Desfaça aquela ligação antes.`, 409);
  }
  await pool.query(
    `UPDATE sphera_vinculos SET situacao = $2, escolhido = $3, preco_de = $4, revisado_por = $5, revisado_em = now()
     WHERE produto_id = $1`, [produtoId, situacao, escolhido, precoDe, situacao === "pendente" ? "" : usuario]);
  return { ok: true };
}

// Confirma de uma vez as sugestões de confiança alta (sem disputa pelo mesmo código)
async function confirmarAltas(usuario) {
  const { rowCount } = await pool.query(
    `UPDATE sphera_vinculos v SET situacao = 'confirmado', escolhido = v.sugestao, revisado_por = $2, revisado_em = now()
     WHERE v.situacao = 'pendente' AND v.nota >= $1 AND v.sugestao IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM sphera_vinculos o WHERE o.situacao = 'confirmado' AND o.escolhido = v.sugestao)
       AND (SELECT count(*) FROM sphera_vinculos d WHERE d.situacao = 'pendente' AND d.nota >= $1 AND d.sugestao = v.sugestao) = 1`,
    [ALTA, usuario]);
  return { confirmados: rowCount };
}

// Grava as decisões no cadastro: código do Sphera, EAN/NCM que faltam e o preço
// escolhido. Guarda o que mudou, para que desfazer uma ligação devolva o produto
// como estava (só nos campos que ninguém alterou depois).
const mesmo = (x, y) => ["ean", "ncm", "preco_antigo", "preco_novo"].every((k) => x[k] === y[k]);
async function aplicar() {
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    const r = { ligados: 0, desligados: 0, eans: 0, ncms: 0, precos: 0 };

    // 1) Ligações desfeitas ou trocadas: volta o que tinha sido preenchido
    const { rows: soltar } = await cliente.query(
      `SELECT p.id, p.ean, p.ncm, p.preco, v.aplicado FROM produtos p JOIN sphera_vinculos v ON v.produto_id = p.id
       WHERE p.sphera_codigo IS NOT NULL AND (v.situacao <> 'confirmado' OR v.escolhido IS DISTINCT FROM p.sphera_codigo)
       FOR UPDATE OF p`);
    for (const p of soltar) {
      const a = p.aplicado || {};
      const sets = ["sphera_codigo = NULL", "atualizado_em = now()"];
      const vals = [p.id];
      if (a.ean && p.ean === a.ean) sets.push("ean = NULL");
      if (a.ncm && p.ncm === a.ncm) sets.push("ncm = NULL");
      if (a.preco_novo !== undefined && Math.abs(Number(p.preco) - a.preco_novo) < 0.005) {
        vals.push(a.preco_antigo); sets.push(`preco = $${vals.length}`);
      }
      await cliente.query(`UPDATE produtos SET ${sets.join(", ")} WHERE id = $1`, vals);
      await cliente.query("UPDATE sphera_vinculos SET aplicado = NULL WHERE produto_id = $1", [p.id]);
      r.desligados++;
    }

    // 2) Ligações confirmadas: grava o código e completa o que falta
    const { rows } = await cliente.query(
      `SELECT p.id, p.ean, p.ncm, p.preco, p.sphera_codigo, v.preco_de, v.aplicado,
              s.codigo, s.ean AS s_ean, s.ncm AS s_ncm, s.preco AS s_preco
       FROM produtos p JOIN sphera_vinculos v ON v.produto_id = p.id
       JOIN sphera_produtos s ON s.codigo = v.escolhido
       WHERE v.situacao = 'confirmado' FOR UPDATE OF p`);
    const { rows: eansUsados } = await cliente.query("SELECT id, ean FROM produtos WHERE ean IS NOT NULL AND ean <> ''");
    const donoEan = new Map(eansUsados.map((x) => [x.ean, x.id]));
    for (const p of rows) {
      const antes = p.aplicado || {};
      const a = { ean: antes.ean, ncm: antes.ncm, preco_antigo: antes.preco_antigo, preco_novo: antes.preco_novo };
      const sets = ["sphera_codigo = $2"];
      const vals = [p.id, p.codigo];
      if (p.sphera_codigo !== p.codigo) r.ligados++;
      const ean = String(p.s_ean || "").trim();
      if (!p.ean && ean && gtinValido(ean) && !donoEan.has(ean)) {
        vals.push(ean); sets.push(`ean = $${vals.length}`); donoEan.set(ean, p.id); a.ean = ean; r.eans++;
      }
      const ncm = String(p.s_ncm || "").trim();
      if (!p.ncm && /^\d{8}$/.test(ncm)) { vals.push(ncm); sets.push(`ncm = $${vals.length}`); a.ncm = ncm; r.ncms++; }
      const atual = Number(p.preco);
      if (p.preco_de === "sphera" && Number(p.s_preco) > 0 && Math.abs(Number(p.s_preco) - atual) >= 0.005) {
        vals.push(Number(p.s_preco)); sets.push(`preco = $${vals.length}`);
        if (a.preco_novo === undefined) a.preco_antigo = atual;
        a.preco_novo = Number(p.s_preco); r.precos++;
      } else if (p.preco_de === "site" && a.preco_novo !== undefined) {
        // voltou a valer o preço do site: desfaz a troca, se ninguém mexeu no preço depois
        if (Math.abs(atual - a.preco_novo) < 0.005) { vals.push(a.preco_antigo); sets.push(`preco = $${vals.length}`); r.precos++; }
        a.preco_novo = undefined; a.preco_antigo = undefined;
      }
      if (sets.length === 1 && p.sphera_codigo === p.codigo && mesmo(a, antes)) continue;
      sets.push("atualizado_em = now()");
      await cliente.query(`UPDATE produtos SET ${sets.join(", ")} WHERE id = $1`, vals);
      await cliente.query("UPDATE sphera_vinculos SET aplicado = $2 WHERE produto_id = $1", [p.id, JSON.stringify(a)]);
    }
    await cliente.query("COMMIT");
    return r;
  } catch (e) {
    await cliente.query("ROLLBACK");
    throw e;
  } finally {
    cliente.release();
  }
}

module.exports = { ErroSphera, interpretar, importar, revisao, buscar, decidir, confirmarAltas, aplicar, normalizar, nota, preparar };
