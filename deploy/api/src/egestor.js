"use strict";
// Cliente da API do eGestor (https://egestor.com.br/api/docs/).
// Autenticação: token pessoal -> access_token (15 min). Limite: 60 req/min.
const { pool } = require("./db");

const BASE = (process.env.EGESTOR_URL || "https://api.egestor.com.br/api").replace(/\/$/, "");
const INTERVALO_MS = 1100; // fica abaixo de 60 requisições por minuto

let acesso = null; // { token, expiraEm }
let ultimaChamada = 0;
let sincronizando = false;

const configurado = () => Boolean(process.env.EGESTOR_TOKEN);
const esperar = (ms) => new Promise((r) => setTimeout(r, ms));

async function obterAcesso() {
  if (acesso && acesso.expiraEm - Date.now() > 60_000) return acesso.token;
  const r = await fetch(`${BASE}/oauth/access_token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ grant_type: "personal", personal_token: process.env.EGESTOR_TOKEN }),
  });
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok || !corpo.access_token) throw new Error("eGestor recusou o token: " + (corpo.errMsg || r.status));
  acesso = { token: corpo.access_token, expiraEm: Date.now() + (corpo.expires_in || 900) * 1000 };
  return acesso.token;
}

async function chamar(caminho, parametros = {}, tentativa = 1) {
  const espera = ultimaChamada + INTERVALO_MS - Date.now();
  if (espera > 0) await esperar(espera);
  ultimaChamada = Date.now();
  const url = new URL(BASE + caminho);
  for (const [k, v] of Object.entries(parametros)) url.searchParams.set(k, v);
  const r = await fetch(url, { headers: { Authorization: "Bearer " + (await obterAcesso()) } });
  if (r.status === 401 && tentativa === 1) { acesso = null; return chamar(caminho, parametros, 2); }
  if (r.status === 429 && tentativa <= 3) { await esperar(30_000); return chamar(caminho, parametros, tentativa + 1); }
  const corpo = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`eGestor ${caminho}: ${corpo.errMsg || "erro " + r.status}`);
  return corpo;
}

async function listarTudo(caminho) {
  const itens = [];
  for (let pagina = 1; pagina <= 500; pagina++) {
    const r = await chamar(caminho, { page: pagina });
    itens.push(...(r.data || []));
    if (!r.last_page || pagina >= r.last_page) break;
  }
  return itens;
}

// Copia o cadastro de produtos e os grupos tributários do eGestor.
async function sincronizarProdutos() {
  if (!configurado()) throw new Error("Token do eGestor não configurado no servidor.");
  if (sincronizando) throw new Error("Já existe uma sincronização em andamento.");
  sincronizando = true;
  const { rows } = await pool.query("INSERT INTO integracao_log (tipo) VALUES ('egestor_produtos') RETURNING id");
  const logId = rows[0].id;
  try {
    const grupos = await listarTudo("/v1/configTrib");
    const produtos = await listarTudo("/v1/produtos");
    const cliente = await pool.connect();
    try {
      await cliente.query("BEGIN");
      await cliente.query("DELETE FROM egestor_grupos_trib");
      for (const g of grupos) {
        await cliente.query("INSERT INTO egestor_grupos_trib (codigo, descricao) VALUES ($1, $2)", [g.codigo, g.descricao || ""]);
      }
      const vistos = [];
      for (const p of produtos) {
        vistos.push(p.codigo);
        await cliente.query(
          `INSERT INTO egestor_produtos (codigo, dados, sincronizado_em) VALUES ($1, $2, now())
           ON CONFLICT (codigo) DO UPDATE SET dados = EXCLUDED.dados, sincronizado_em = now()`, [p.codigo, p]);
      }
      await cliente.query("DELETE FROM egestor_produtos WHERE NOT (codigo = ANY($1))", [vistos]);
      // Estoque dos produtos ligados ao eGestor (só onde a loja controla estoque)
      await cliente.query(
        `UPDATE produtos p SET estoque = (e.dados->>'estoque')::numeric
         FROM egestor_produtos e
         WHERE e.codigo = p.egestor_codigo AND p.controlar_estoque
           AND e.dados->>'estoque' ~ '^-?[0-9]+(\\.[0-9]+)?$'`);
      await cliente.query("COMMIT");
    } catch (e) {
      await cliente.query("ROLLBACK");
      throw e;
    } finally {
      cliente.release();
    }
    const msg = `${produtos.length} produtos e ${grupos.length} grupos tributários importados.`;
    await pool.query("UPDATE integracao_log SET fim = now(), ok = true, mensagem = $2 WHERE id = $1", [logId, msg]);
    console.log("eGestor:", msg);
    return msg;
  } catch (e) {
    await pool.query("UPDATE integracao_log SET fim = now(), ok = false, mensagem = $2 WHERE id = $1", [logId, String(e.message).slice(0, 500)]);
    console.error("eGestor: falha na sincronização:", e.message);
    throw e;
  } finally {
    sincronizando = false;
  }
}

async function status() {
  const { rows } = await pool.query("SELECT inicio, fim, ok, mensagem FROM integracao_log WHERE tipo = 'egestor_produtos' ORDER BY id DESC LIMIT 1");
  const { rows: n } = await pool.query("SELECT count(*)::int AS n FROM egestor_produtos");
  return { configurado: configurado(), sincronizando, ultima: rows[0] || null, produtos: n[0].n };
}

// Sincroniza ao iniciar e a cada 6 horas
function agendar() {
  if (!configurado()) { console.log("eGestor: token não configurado; integração desligada."); return; }
  const rodar = () => sincronizarProdutos().catch(() => {});
  setTimeout(rodar, 10_000);
  setInterval(rodar, 6 * 60 * 60 * 1000).unref();
}

module.exports = { sincronizarProdutos, status, agendar, configurado };
