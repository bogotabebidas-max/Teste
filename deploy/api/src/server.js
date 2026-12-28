"use strict";
const http = require("node:http");
const { pool, iniciar } = require("./db");
const auth = require("./auth");
const egestor = require("./egestor");
const auditoria = require("./auditoria");
const dashboard = require("./dashboard");
const relatorios = require("./relatorios");
const entrega = require("./entrega");
const horario = require("./horario");
const pix = require("./pix");
const geo = require("./geo");
const produtos = require("./produtos");
const sphera = require("./sphera");
const fiscal = require("./fiscal");

const PORTA = Number(process.env.PORT || 3000);
const STATUS = ["novo", "preparo", "saiu", "entregue", "cancelado"];
const PAGAMENTOS = ["Pix", "Pix online", "Dinheiro", "Crédito", "Débito", "Banricompras"];

// ---------------------------------------------------------------- utilitários

class ErroHttp extends Error {
  constructor(status, mensagem) { super(mensagem); this.status = status; }
}

function responder(res, status, corpo, cabecalhos = {}) {
  const json = JSON.stringify(corpo);
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cabecalhos });
  res.end(json);
}

async function lerJson(req, limite = 64 * 1024) {
  let tamanho = 0;
  const partes = [];
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho > limite) throw new ErroHttp(413, "Requisição muito grande.");
    partes.push(parte);
  }
  if (!partes.length) return {};
  try { return JSON.parse(Buffer.concat(partes).toString("utf8")); }
  catch { throw new ErroHttp(400, "JSON inválido."); }
}

function texto(v, max, obrigatorio, campo) {
  const s = typeof v === "string" ? v.trim().replace(/\s+/g, " ") : "";
  if (obrigatorio && !s) throw new ErroHttp(400, `Preencha o campo ${campo}.`);
  if (s.length > max) throw new ErroHttp(400, `O campo ${campo} está muito longo.`);
  return s;
}

function ipDe(req) {
  return String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "").split(",")[0].trim();
}

// Limite simples de requisições por IP (em memória).
function limitador(max, janelaMs) {
  const mapa = new Map();
  setInterval(() => { const agora = Date.now(); for (const [k, v] of mapa) if (v.fim < agora) mapa.delete(k); }, janelaMs).unref();
  return (chave) => {
    const agora = Date.now();
    const atual = mapa.get(chave);
    if (!atual || atual.fim < agora) { mapa.set(chave, { n: 1, fim: agora + janelaMs }); return; }
    if (++atual.n > max) throw new ErroHttp(429, "Muitas tentativas. Aguarde alguns minutos.");
  };
}
const limitePedidos = limitador(15, 10 * 60 * 1000);
const limiteLogin = limitador(10, 15 * 60 * 1000);
const limiteGeo = limitador(40, 10 * 60 * 1000);

// ------------------------------------------------------------ tempo real (SSE)

const ouvintes = new Set();
function transmitir(evento, dados) {
  const msg = `event: ${evento}\ndata: ${JSON.stringify(dados)}\n\n`;
  for (const res of ouvintes) res.write(msg);
}
setInterval(() => { for (const res of ouvintes) res.write(": ping\n\n"); }, 25000).unref();

// ------------------------------------------------------------------ consultas

const SQL_PEDIDO = `
  SELECT p.*, COALESCE(json_agg(json_build_object(
           'produto_id', i.produto_id, 'nome', i.nome, 'descricao', i.descricao, 'preco', i.preco, 'qtd', i.qtd
         ) ORDER BY i.id) FILTER (WHERE i.id IS NOT NULL), '[]') AS itens
  FROM pedidos p LEFT JOIN pedido_itens i ON i.pedido_id = p.id`;

function formatarPedido(p) {
  const { token, ...resto } = p;
  return resto;
}

async function buscarPedido(numero) {
  const { rows } = await pool.query(`${SQL_PEDIDO} WHERE p.numero = $1 GROUP BY p.id`, [numero]);
  return rows[0] || null;
}

// ---------------------------------------------------------------- autenticação

async function usuarioDaSessao(req) {
  const token = auth.lerCookies(req).sessao;
  if (!token) return null;
  const { rows } = await pool.query(
    `SELECT u.id, u.login, u.nome, u.papel FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
     WHERE s.token = $1 AND s.expira_em > now() AND u.ativo`, [token]);
  return rows[0] || null;
}

async function exigirUsuario(req, papel) {
  const u = await usuarioDaSessao(req);
  if (!u) throw new ErroHttp(401, "Faça login para continuar.");
  if (papel && u.papel !== papel) throw new ErroHttp(403, "Sem permissão para esta ação.");
  return u;
}

// --------------------------------------------------------------------- rotas

const rotas = [];
function rota(metodo, padrao, fn) {
  const chaves = [];
  const re = new RegExp("^" + padrao.replace(/:(\w+)/g, (_, k) => { chaves.push(k); return "([^/]+)"; }) + "$");
  rotas.push({ metodo, re, chaves, fn });
}

rota("GET", "/api/saude", async (req, res) => {
  await pool.query("SELECT 1");
  responder(res, 200, { ok: true });
});

// Catálogo público da loja
rota("GET", "/api/catalogo", async (req, res) => {
  const { rows: cats } = await pool.query("SELECT id, nome FROM categorias WHERE ativa ORDER BY ordem, nome");
  const { rows: prods } = await pool.query(
    `SELECT p.id, p.nome, p.descricao, c.nome AS categoria, ${produtos.SQL_PRECO_FINAL} AS preco,
            CASE WHEN ${produtos.SQL_PRECO_FINAL} < p.preco THEN p.preco END AS preco_de,
            p.gelada, p.imagem, ${produtos.SQL_ESGOTADO} AS esgotado, p.qtd_maxima, p.tags
     FROM produtos p JOIN categorias c ON c.id = p.categoria_id
     WHERE p.ativo AND c.ativa ORDER BY c.ordem, ${produtos.SQL_ESGOTADO}, p.nome`);
  const usadas = new Set(prods.map((p) => p.categoria));
  responder(res, 200, { categorias: cats.map((c) => c.nome).filter((n) => usadas.has(n)), produtos: prods });
});

// Aberto/fechado agora e horário da semana (para a loja)
rota("GET", "/api/loja", async (req, res) => {
  const [h, cfgPix] = await Promise.all([horario.publico(), pix.config()]);
  responder(res, 200, { ...h, pixOnline: cfgPix.ativo });
});

// Bairros atendidos e regras de entrega (para o checkout da loja)
rota("GET", "/api/entrega", async (req, res) => {
  responder(res, 200, await entrega.publico());
});

// Endereço pelo CEP ou pela localização do celular (preenche o checkout)
async function comGeo(fn) {
  try { return await fn(); } catch (e) { throw e.status ? new ErroHttp(e.status, e.message) : e; }
}
rota("GET", "/api/endereco/cep/:cep", async (req, res, p) => {
  limiteGeo(ipDe(req));
  responder(res, 200, await comGeo(() => geo.porCep(p.cep)));
});
rota("GET", "/api/endereco/local", async (req, res, p, url) => {
  limiteGeo(ipDe(req));
  responder(res, 200, await comGeo(() => geo.porLocal(url.searchParams.get("lat"), url.searchParams.get("lng"))));
});

// Novo pedido (cliente)
rota("POST", "/api/pedidos", async (req, res) => {
  limitePedidos(ipDe(req));
  const b = await lerJson(req);
  const loja = await horario.status();
  if (!loja.aberto) throw new ErroHttp(409, `A loja está fechada agora (${loja.texto.replace(/^Fechado( no momento)? · /, "").replace(/^volta/, "voltamos").replace(/^abre/, "abrimos")}). Seu pedido não foi enviado.`);
  const tipo = b.tipo === "retirada" ? "retirada" : "entrega";
  const nome = texto(b.nome, 80, true, "nome");
  const fone = texto(b.telefone, 30, true, "WhatsApp");
  const digitos = fone.replace(/\D/g, "");
  if (digitos.length < 10 || digitos.length > 13) throw new ErroHttp(400, "Informe um WhatsApp válido, com DDD.");
  const endereco = texto(b.endereco, 160, tipo === "entrega", "endereço");
  // Bairro: uma das áreas cadastradas (taxa vem do banco) ou "outra" (taxa a combinar)
  let area = null, aCombinar = false, bairro = "";
  const cfgEntrega = await entrega.config();
  if (tipo === "entrega") {
    if (b.area === "outra") {
      if (cfgEntrega.foraDaArea !== "combinar") throw new ErroHttp(400, "Escolha o seu bairro na lista.");
      bairro = texto(b.bairro, 80, true, "bairro");
      aCombinar = true;
    } else {
      const { rows } = await pool.query("SELECT id, nome, taxa FROM areas_entrega WHERE id = $1 AND ativa", [Number(b.area) || 0]);
      if (!rows[0]) throw new ErroHttp(400, "Escolha o seu bairro na lista.");
      area = rows[0];
      bairro = area.nome;
    }
  }
  const complemento = texto(b.complemento, 80, false, "complemento");
  const cepDig = tipo === "entrega" ? String(b.cep || "").replace(/\D/g, "") : "";
  const cep = cepDig.length === 8 ? cepDig.slice(0, 5) + "-" + cepDig.slice(5) : "";
  const lat = Number(b.lat), lng = Number(b.lng);
  const temLocal = tipo === "entrega" && b.lat !== "" && b.lng !== "" && Number.isFinite(lat) && Number.isFinite(lng)
    && Math.abs(lat) <= 90 && Math.abs(lng) <= 180 && !(lat === 0 && lng === 0);
  const pagamento = PAGAMENTOS.includes(b.pagamento) ? b.pagamento : null;
  if (!pagamento) throw new ErroHttp(400, "Escolha a forma de pagamento.");
  const troco = pagamento === "Dinheiro" ? texto(b.troco, 20, false, "troco") : "";
  const obs = texto(b.obs, 300, false, "observações");

  // Junta itens repetidos e valida quantidades
  const qtds = new Map();
  for (const it of Array.isArray(b.itens) ? b.itens : []) {
    const id = Number(it.id), q = Number(it.qtd);
    if (!Number.isInteger(id) || !Number.isInteger(q) || q < 1 || q > 99) throw new ErroHttp(400, "Item inválido na sacola.");
    qtds.set(id, (qtds.get(id) || 0) + q);
  }
  if (!qtds.size) throw new ErroHttp(400, "A sacola está vazia.");
  if (qtds.size > 60) throw new ErroHttp(400, "Itens demais no pedido.");

  // Preços sempre do banco, nunca do navegador
  const { rows: prods } = await pool.query(
    `SELECT p.id, p.nome, p.descricao, ${produtos.SQL_PRECO_FINAL} AS preco, ${produtos.SQL_ESGOTADO} AS esgotado, p.qtd_maxima
     FROM produtos p JOIN categorias c ON c.id = p.categoria_id
     WHERE p.id = ANY($1) AND p.ativo AND c.ativa`, [[...qtds.keys()]]);
  if (prods.length !== qtds.size) throw new ErroHttp(409, "Algum produto da sacola não está mais disponível. Atualize a página.");
  for (const p of prods) {
    if (p.esgotado) throw new ErroHttp(409, `${p.nome} acabou de esgotar. Tire da sacola para continuar.`);
    if (p.qtd_maxima && qtds.get(p.id) > p.qtd_maxima) throw new ErroHttp(400, `${p.nome}: no máximo ${p.qtd_maxima} por pedido.`);
  }
  const subtotal = Math.round(prods.reduce((s, p) => s + p.preco * qtds.get(p.id), 0) * 100) / 100;
  if (tipo === "entrega" && subtotal < cfgEntrega.pedidoMinimo) {
    throw new ErroHttp(400, `O pedido mínimo para entrega é ${cfgEntrega.pedidoMinimo.toLocaleString("pt-BR", { style: "currency", currency: "BRL" })}.`);
  }
  const taxa = area ? Number(area.taxa) : 0;
  const total = Math.round((subtotal + taxa) * 100) / 100;

  // Pix online: só com o Pix ligado na central e com o total já fechado
  const cfgPix = pagamento === "Pix online" ? await pix.config() : null;
  if (cfgPix && !cfgPix.ativo) throw new ErroHttp(400, "O Pix online não está disponível agora. Escolha outra forma de pagamento.");
  if (cfgPix && aCombinar) throw new ErroHttp(400, "Com taxa de entrega a combinar não dá para pagar por Pix online agora. Escolha Pix na entrega.");

  const cliente = await pool.connect();
  let cobranca = null;
  let pedido;
  try {
    await cliente.query("BEGIN");
    const { rows } = await cliente.query(
      `INSERT INTO pedidos (numero, token, tipo, cliente_nome, cliente_fone, endereco, bairro, complemento,
                            pagamento, troco, obs, subtotal, taxa_entrega, total, area_id, taxa_a_combinar, cep, lat, lng)
       VALUES (nextval('pedidos_numero'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) RETURNING id, numero, token`,
      [auth.novoToken(), tipo, nome, fone, endereco, bairro, complemento, pagamento, troco, obs, subtotal, taxa,
       total, area ? area.id : null, aCombinar, cep, temLocal ? lat : null, temLocal ? lng : null]);
    pedido = rows[0];
    if (cfgPix) {
      cobranca = await pix.gerar(cfgPix, { numero: pedido.numero, total });
      await cliente.query("UPDATE pedidos SET pix_txid = $1, pix_copia_cola = $2 WHERE id = $3", [cobranca.txid, cobranca.copiaECola, pedido.id]);
    }
    for (const p of prods) {
      await cliente.query(
        "INSERT INTO pedido_itens (pedido_id, produto_id, nome, descricao, preco, qtd) VALUES ($1,$2,$3,$4,$5,$6)",
        [pedido.id, p.id, p.nome, p.descricao, p.preco, qtds.get(p.id)]);
    }
    await cliente.query("INSERT INTO pedido_historico (pedido_id, status) VALUES ($1, 'novo')", [pedido.id]);
    await cliente.query("COMMIT");
  } catch (e) {
    await cliente.query("ROLLBACK");
    throw e;
  } finally {
    cliente.release();
  }
  transmitir("pedido", formatarPedido(await buscarPedido(pedido.numero)));
  responder(res, 201, {
    numero: pedido.numero, token: pedido.token, total, taxaACombinar: aCombinar,
    ...(cobranca && { pix: { copiaECola: cobranca.copiaECola, valor: total, confirmacao: cobranca.modo } }),
  });
});

// Acompanhamento do pedido pelo cliente
rota("GET", "/api/pedidos/:numero", async (req, res, p, url) => {
  const ped = await buscarPedido(Number(p.numero));
  if (!ped || ped.token !== url.searchParams.get("token")) throw new ErroHttp(404, "Pedido não encontrado.");
  responder(res, 200, {
    numero: ped.numero, status: ped.status, total: ped.total, criado_em: ped.criado_em, itens: ped.itens,
    pagamento: ped.pagamento, pago: Boolean(ped.pago_em), pixCopiaECola: ped.pago_em ? null : ped.pix_copia_cola,
  });
});

// Login / logout
rota("POST", "/api/login", async (req, res) => {
  limiteLogin(ipDe(req));
  const b = await lerJson(req, 4096);
  const { rows } = await pool.query("SELECT id, senha_hash FROM usuarios WHERE login = $1 AND ativo", [String(b.login || "").trim().toLowerCase()]);
  const ok = rows[0] && (await auth.conferirSenha(String(b.senha || ""), rows[0].senha_hash));
  if (!ok) throw new ErroHttp(401, "Usuário ou senha incorretos.");
  const token = auth.novoToken();
  await pool.query("DELETE FROM sessoes WHERE expira_em < now()");
  await pool.query("INSERT INTO sessoes (token, usuario_id, expira_em) VALUES ($1, $2, now() + $3 * interval '1 millisecond')",
    [token, rows[0].id, auth.DURACAO_SESSAO_MS]);
  responder(res, 200, { ok: true }, { "Set-Cookie": auth.cookieSessao(token, auth.DURACAO_SESSAO_MS / 1000) });
});

rota("POST", "/api/logout", async (req, res) => {
  const token = auth.lerCookies(req).sessao;
  if (token) await pool.query("DELETE FROM sessoes WHERE token = $1", [token]);
  responder(res, 200, { ok: true }, { "Set-Cookie": auth.cookieSessao("", 0) });
});

rota("GET", "/api/me", async (req, res) => {
  responder(res, 200, await exigirUsuario(req));
});

// Central: pedidos de hoje + pedidos em aberto
rota("GET", "/api/admin/pedidos", async (req, res) => {
  await exigirUsuario(req);
  const { rows } = await pool.query(
    `${SQL_PEDIDO}
     WHERE p.criado_em >= (date_trunc('day', now() AT TIME ZONE 'America/Sao_Paulo') AT TIME ZONE 'America/Sao_Paulo')
        OR p.status IN ('novo','preparo','saiu')
     GROUP BY p.id ORDER BY p.numero DESC`);
  responder(res, 200, rows.map(formatarPedido));
});

rota("PATCH", "/api/admin/pedidos/:numero", async (req, res, p) => {
  const u = await exigirUsuario(req);
  const b = await lerJson(req, 4096);
  if (!STATUS.includes(b.status)) throw new ErroHttp(400, "Status inválido.");
  const { rows } = await pool.query(
    "UPDATE pedidos SET status = $1, atualizado_em = now() WHERE numero = $2 RETURNING id", [b.status, Number(p.numero)]);
  if (!rows[0]) throw new ErroHttp(404, "Pedido não encontrado.");
  await pool.query("INSERT INTO pedido_historico (pedido_id, status, usuario_id) VALUES ($1, $2, $3)", [rows[0].id, b.status, u.id]);
  const ped = formatarPedido(await buscarPedido(Number(p.numero)));
  transmitir("pedido", ped);
  responder(res, 200, ped);
});

// Confirmar (ou desfazer) o recebimento do Pix online
rota("PATCH", "/api/admin/pedidos/:numero/pagamento", async (req, res, p) => {
  const u = await exigirUsuario(req);
  const b = await lerJson(req, 1024);
  const pago = Boolean(b.pago);
  const { rows } = await pool.query(
    `UPDATE pedidos SET pago_em = CASE WHEN $1 THEN COALESCE(pago_em, now()) END,
                        pago_por = CASE WHEN $1 THEN $2 ELSE '' END, atualizado_em = now()
     WHERE numero = $3 AND pagamento = 'Pix online' RETURNING id`, [pago, u.nome, Number(p.numero)]);
  if (!rows[0]) throw new ErroHttp(404, "Pedido com Pix online não encontrado.");
  await pool.query("INSERT INTO pedido_historico (pedido_id, status, usuario_id) VALUES ($1, $2, $3)",
    [rows[0].id, pago ? "pix_confirmado" : "pix_desfeito", u.id]);
  const ped = formatarPedido(await buscarPedido(Number(p.numero)));
  transmitir("pedido", ped);
  responder(res, 200, ped);
});

// Central: eventos em tempo real
rota("GET", "/api/admin/eventos", async (req, res) => {
  await exigirUsuario(req);
  res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store", Connection: "keep-alive", "X-Accel-Buffering": "no" });
  res.write("retry: 3000\n\n");
  ouvintes.add(res);
  req.on("close", () => ouvintes.delete(res));
});

// Central: produtos
async function comProduto(fn) {
  try { return await fn(); } catch (e) { throw e instanceof produtos.ErroProduto ? new ErroHttp(e.status, e.message) : e; }
}
rota("GET", "/api/admin/produtos", async (req, res) => {
  await exigirUsuario(req);
  responder(res, 200, await produtos.listar());
});
rota("GET", "/api/admin/produtos/opcoes", async (req, res) => {
  await exigirUsuario(req);
  responder(res, 200, await produtos.opcoes());
});
rota("GET", "/api/admin/produtos/egestor", async (req, res, p, url) => {
  await exigirUsuario(req);
  responder(res, 200, await produtos.buscarEgestor(url.searchParams.get("busca")));
});
rota("GET", "/api/admin/produtos/egestor/:codigo", async (req, res, p) => {
  await exigirUsuario(req);
  responder(res, 200, await comProduto(() => produtos.dadosEgestor(p.codigo)));
});
rota("GET", "/api/admin/produtos/imagens", async (req, res) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, await produtos.statusImportacao());
});
rota("POST", "/api/admin/produtos/imagens/importar", async (req, res) => {
  await exigirUsuario(req, "admin");
  responder(res, 202, await produtos.importarImagens());
});
rota("POST", "/api/admin/produtos", async (req, res) => {
  await exigirUsuario(req, "admin");
  const b = await lerJson(req, 16 * 1024);
  responder(res, 201, await comProduto(() => produtos.salvar(null, b)));
});
rota("GET", "/api/admin/produtos/:id", async (req, res, p) => {
  await exigirUsuario(req);
  responder(res, 200, await comProduto(() => produtos.obter(Number(p.id) || 0)));
});
rota("PATCH", "/api/admin/produtos/:id", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  const b = await lerJson(req, 16 * 1024);
  responder(res, 200, await comProduto(() => produtos.salvar(Number(p.id) || 0, b)));
});
// Foto: corpo da requisição é a imagem (a central já reduz antes de enviar)
rota("PUT", "/api/admin/produtos/:id/imagem", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  const partes = [];
  let tamanho = 0;
  for await (const parte of req) {
    tamanho += parte.length;
    if (tamanho > 3 * 1024 * 1024) throw new ErroHttp(413, "Foto muito grande (máximo 3 MB).");
    partes.push(parte);
  }
  const url = await comProduto(() => produtos.gravarImagem(Number(p.id) || 0, Buffer.concat(partes)));
  responder(res, 200, { imagem: url });
});
rota("DELETE", "/api/admin/produtos/:id/imagem", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  await comProduto(() => produtos.removerImagem(Number(p.id) || 0));
  responder(res, 200, { ok: true });
});

// Central: revisão Sphera × site
async function comFiscal(fn) {
  try { return await fn(); } catch (e) { throw e instanceof fiscal.ErroFiscal ? new ErroHttp(e.status, e.message) : e; }
}
rota("GET", "/api/admin/fiscal/perfis", async (req, res) => {
  await exigirUsuario(req);
  responder(res, 200, await fiscal.listarPerfis());
});
rota("PATCH", "/api/admin/fiscal/perfis/:id", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  const b = await lerJson(req);
  responder(res, 200, await comFiscal(() => fiscal.salvarPerfil(Number(p.id) || 0, b || {})));
});
rota("POST", "/api/admin/fiscal/reclassificar", async (req, res) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, await fiscal.reclassificar());
});
rota("GET", "/api/admin/fiscal/ncm", async (req, res) => {
  await exigirUsuario(req);
  responder(res, 200, await fiscal.listarNcm());
});
rota("POST", "/api/admin/fiscal/ncm", async (req, res) => {
  const u = await exigirUsuario(req, "admin");
  const b = (await lerJson(req, 512 * 1024)) || {};
  responder(res, 200, await comFiscal(() => fiscal.corrigirNcm(b.itens, u.login)));
});
rota("POST", "/api/admin/fiscal/ncm/:id/desfazer", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, await comFiscal(() => fiscal.desfazerNcm(Number(p.id) || 0)));
});
rota("PUT", "/api/admin/produtos/:id/perfil", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  const b = (await lerJson(req)) || {};
  const perfil = b.perfil_id === null || b.perfil_id === "" || b.perfil_id === undefined ? null : Number(b.perfil_id);
  await comFiscal(() => fiscal.definirPerfil(Number(p.id) || 0, perfil));
  responder(res, 200, await comProduto(() => produtos.obter(Number(p.id))));
});

async function comSphera(fn) {
  try { return await fn(); } catch (e) { throw e instanceof sphera.ErroSphera ? new ErroHttp(e.status, e.message) : e; }
}
rota("GET", "/api/admin/sphera/revisao", async (req, res) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, await sphera.revisao());
});
rota("POST", "/api/admin/sphera/importar", async (req, res) => {
  const u = await exigirUsuario(req, "admin");
  const b = await lerJson(req, 4 * 1024 * 1024);
  responder(res, 200, await comSphera(() => sphera.importar(b.csv, b.arquivo, u.login)));
});
rota("GET", "/api/admin/sphera/buscar", async (req, res, p, url) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, await sphera.buscar(url.searchParams.get("q")));
});
rota("PUT", "/api/admin/sphera/vinculo/:id", async (req, res, p) => {
  const u = await exigirUsuario(req, "admin");
  const b = await lerJson(req);
  responder(res, 200, await comSphera(() => sphera.decidir(Number(p.id) || 0, b, u.login)));
});
rota("POST", "/api/admin/sphera/confirmar-altas", async (req, res) => {
  const u = await exigirUsuario(req, "admin");
  responder(res, 200, await sphera.confirmarAltas(u.login));
});
rota("POST", "/api/admin/sphera/aplicar", async (req, res) => {
  await exigirUsuario(req, "admin");
  const r = await sphera.aplicar();
  await fiscal.reclassificar(false);
  responder(res, 200, r);
});

// ------------------------------------------------------- orçamentos de eventos

const TIPOS_EVENTO = ["Aniversário", "Casamento", "Formatura", "Confraternização de empresa", "Festa", "Churrasco", "Outro"];
const SERVICOS_EVENTO = ["Chopp com chopeira", "Aluguel de freezer", "Bebidas consignadas", "Gelo", "Entrega e retirada"];
const STATUS_ORC = ["novo", "contato", "enviado", "fechado", "perdido"];
const MARCAS_CHOPP = ["Brahma", "Heineken", "Tradição", "Imigração", "Roleta Russa", "Tupiniquim", "Indiquem uma marca"];
const ENERGIA = { sim: "Sim", nao: "Não", nao_sei: "Não sei" };
const limiteOrcamentos = limitador(5, 60 * 60 * 1000);

rota("POST", "/api/orcamentos", async (req, res) => {
  limiteOrcamentos(ipDe(req));
  const b = await lerJson(req, 16 * 1024);
  const nome = texto(b.nome, 80, true, "nome");
  const telefone = texto(b.telefone, 30, true, "WhatsApp");
  const dig = telefone.replace(/\D/g, "");
  if (dig.length < 10 || dig.length > 13) throw new ErroHttp(400, "Informe um WhatsApp válido, com DDD.");
  const email = texto(b.email, 120, false, "e-mail");
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new ErroHttp(400, "E-mail inválido.");
  const tipo = TIPOS_EVENTO.includes(b.tipo_evento) ? b.tipo_evento : null;
  if (!tipo) throw new ErroHttp(400, "Escolha o tipo de evento.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(b.data_evento || ""))) throw new ErroHttp(400, "Informe a data do evento.");
  const hojeSP = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  if (b.data_evento < hojeSP) throw new ErroHttp(400, "A data do evento já passou.");
  const horario = texto(b.horario, 20, false, "horário");
  const local = texto(b.local, 160, true, "local / bairro");
  const convidados = Number(b.convidados);
  if (!Number.isInteger(convidados) || convidados < 1 || convidados > 100000) throw new ErroHttp(400, "Informe o número de convidados.");
  const servicos = (Array.isArray(b.servicos) ? b.servicos : []).filter((s) => SERVICOS_EVENTO.includes(s));
  const detalhes = texto(b.detalhes, 1000, false, "detalhes");
  const marcas = servicos.includes("Chopp com chopeira")
    ? (Array.isArray(b.marcas_chopp) ? b.marcas_chopp : []).filter((m) => MARCAS_CHOPP.includes(m)) : [];
  if (!(b.energia in ENERGIA)) throw new ErroHttp(400, "Informe se o local tem energia elétrica.");
  const { rows } = await pool.query(
    `INSERT INTO orcamentos (numero, nome, telefone, email, tipo_evento, data_evento, horario, local, convidados, servicos, detalhes, marcas_chopp, energia)
     VALUES (nextval('orcamentos_numero'), $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
    [nome, telefone, email, tipo, b.data_evento, horario, local, convidados, servicos, detalhes, marcas, ENERGIA[b.energia]]);
  transmitir("orcamento", rows[0]);
  responder(res, 201, { numero: rows[0].numero });
});

rota("GET", "/api/admin/orcamentos", async (req, res) => {
  await exigirUsuario(req);
  const { rows } = await pool.query(
    `SELECT * FROM orcamentos
     WHERE status IN ('novo','contato','enviado') OR atualizado_em > now() - interval '30 days'
     ORDER BY CASE WHEN status IN ('novo','contato','enviado') THEN 0 ELSE 1 END, data_evento, numero`);
  responder(res, 200, rows);
});

rota("PATCH", "/api/admin/orcamentos/:numero", async (req, res, p) => {
  await exigirUsuario(req);
  const b = await lerJson(req, 8192);
  const campos = [], valores = [];
  if (b.status !== undefined) {
    if (!STATUS_ORC.includes(b.status)) throw new ErroHttp(400, "Status inválido.");
    valores.push(b.status); campos.push(`status = $${valores.length}`);
  }
  if (b.anotacoes !== undefined) { valores.push(texto(b.anotacoes, 2000, false, "anotações")); campos.push(`anotacoes = $${valores.length}`); }
  if (!campos.length) throw new ErroHttp(400, "Nada para alterar.");
  valores.push(Number(p.numero));
  const { rows } = await pool.query(
    `UPDATE orcamentos SET ${campos.join(", ")}, atualizado_em = now() WHERE numero = $${valores.length} RETURNING *`, valores);
  if (!rows[0]) throw new ErroHttp(404, "Orçamento não encontrado.");
  transmitir("orcamento", rows[0]);
  responder(res, 200, rows[0]);
});

// Integração eGestor
rota("GET", "/api/admin/egestor/status", async (req, res) => {
  await exigirUsuario(req);
  responder(res, 200, await egestor.status());
});

rota("POST", "/api/admin/egestor/sincronizar", async (req, res) => {
  await exigirUsuario(req, "admin");
  if (!egestor.configurado()) throw new ErroHttp(400, "Token do eGestor não configurado no servidor.");
  egestor.sincronizarProdutos().catch(() => {}); // roda em segundo plano
  responder(res, 202, { ok: true });
});

rota("GET", "/api/admin/egestor/auditoria", async (req, res) => {
  await exigirUsuario(req);
  responder(res, 200, await auditoria.gerar());
});

// Planilha para o contador (abre direto no Excel)
rota("GET", "/api/admin/egestor/auditoria.csv", async (req, res) => {
  await exigirUsuario(req);
  const { itens } = await auditoria.gerar();
  const cel = (v) => `"${String(v ?? "").replace(/"/g, '""')}"`;
  const num = (v) => (v === null || v === undefined || v === "" ? "" : String(v).replace(".", ","));
  const linhas = [["Código eGestor", "Código próprio", "Descrição", "Unidade", "EAN", "NCM", "CEST", "Origem", "Grupo tributário",
    "Preço custo", "Preço venda", "Estoque", "Produto no site", "Preço no site", "Alertas"].map(cel).join(";")];
  for (const i of itens) {
    linhas.push([i.codigo, i.codigoProprio, i.descricao, i.unidade, i.ean, i.ncm, i.cest, i.origem, i.grupo,
      num(i.precoCusto), num(i.precoVenda), num(i.estoque), i.noSite ? i.noSite.nome + (i.noSite.descricao ? " " + i.noSite.descricao : "") : "",
      i.noSite ? num(i.noSite.preco) : "", i.alertas.map((a) => a.texto).join(" | ")].map(cel).join(";"));
  }
  const hoje = new Date().toISOString().slice(0, 10);
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="auditoria-produtos-${hoje}.csv"`,
    "Cache-Control": "no-store",
  });
  res.end("\uFEFF" + linhas.join("\r\n"));
});

// ------------------------------------------------------------------ dashboard
// Só administrador: mostra faturamento e dados de clientes.
rota("GET", "/api/admin/dashboard", async (req, res, p, url) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, await dashboard.gerar(url));
});

// ----------------------------------------------------------------- relatórios
// ?de=&ate=&busca=&status= ; com &formato=csv baixa a planilha
rota("GET", "/api/admin/relatorios/:tipo", async (req, res, p, url) => {
  await exigirUsuario(req, "admin");
  const rel = await relatorios.gerar(p.tipo, url);
  if (!rel) throw new ErroHttp(404, "Relatório não encontrado.");
  if (url.searchParams.get("formato") !== "csv") return responder(res, 200, rel);
  res.writeHead(200, {
    "Content-Type": "text/csv; charset=utf-8",
    "Content-Disposition": `attachment; filename="relatorio-${p.tipo}-${rel.periodo.de}-a-${rel.periodo.ate}.csv"`,
    "Cache-Control": "no-store",
  });
  res.end(relatorios.csv(rel));
});

// ---------------------------------------------------------- áreas de entrega
rota("GET", "/api/admin/entrega", async (req, res) => {
  await exigirUsuario(req);
  const [areas, config] = await Promise.all([entrega.areas(false), entrega.config()]);
  responder(res, 200, { areas, config });
});

function lerArea(b, parcial) {
  const dados = {};
  if (!parcial || b.nome !== undefined) dados.nome = texto(b.nome, 60, true, "nome da área");
  if (!parcial || b.taxa !== undefined) {
    const v = Number(b.taxa);
    if (!Number.isFinite(v) || v < 0 || v > 1000) throw new ErroHttp(400, "Taxa inválida.");
    dados.taxa = Math.round(v * 100) / 100;
  }
  if (!parcial || b.tempo !== undefined) {
    const v = Number(b.tempo);
    if (!Number.isInteger(v) || v < 1 || v > 600) throw new ErroHttp(400, "Tempo inválido (em minutos).");
    dados.tempo_min = v;
  }
  if (b.ativa !== undefined) dados.ativa = Boolean(b.ativa);
  return dados;
}
const nomeRepetido = (e) => { if (e.code === "23505") throw new ErroHttp(409, "Já existe uma área com esse nome."); throw e; };

rota("POST", "/api/admin/entrega/areas", async (req, res) => {
  await exigirUsuario(req, "admin");
  const d = lerArea(await lerJson(req), false);
  const { rows } = await pool.query(
    "INSERT INTO areas_entrega (nome, taxa, tempo_min, ativa) VALUES ($1, $2, $3, $4) RETURNING id",
    [d.nome, d.taxa, d.tempo_min, d.ativa ?? true]).catch(nomeRepetido);
  responder(res, 201, { id: rows[0].id });
});

rota("PATCH", "/api/admin/entrega/areas/:id", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  const d = lerArea(await lerJson(req), true);
  const campos = Object.keys(d);
  if (!campos.length) throw new ErroHttp(400, "Nada para alterar.");
  const { rowCount } = await pool.query(
    `UPDATE areas_entrega SET ${campos.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`,
    [Number(p.id) || 0, ...campos.map((c) => d[c])]).catch(nomeRepetido);
  if (!rowCount) throw new ErroHttp(404, "Área não encontrada.");
  responder(res, 200, { ok: true });
});

rota("DELETE", "/api/admin/entrega/areas/:id", async (req, res, p) => {
  await exigirUsuario(req, "admin");
  const { rowCount } = await pool.query("DELETE FROM areas_entrega WHERE id = $1", [Number(p.id) || 0]);
  if (!rowCount) throw new ErroHttp(404, "Área não encontrada.");
  responder(res, 200, { ok: true });
});

rota("PUT", "/api/admin/entrega/config", async (req, res) => {
  await exigirUsuario(req, "admin");
  try {
    responder(res, 200, await entrega.salvarConfig(await lerJson(req)));
  } catch (e) {
    if (e.status) throw new ErroHttp(e.status, e.message);
    throw e;
  }
});

// ------------------------------------------------------------------ horário
const erroHorario = (e) => { if (e instanceof horario.ErroValidacao) throw new ErroHttp(400, e.message); throw e; };

rota("GET", "/api/admin/horario", async (req, res) => {
  await exigirUsuario(req);
  const cfg = await horario.config();
  responder(res, 200, { semana: cfg.semana, excecoes: cfg.excecoes, status: horario.calcular(cfg) });
});

// Semana e datas especiais: só administrador
rota("PUT", "/api/admin/horario", async (req, res) => {
  await exigirUsuario(req, "admin");
  await horario.salvar(await lerJson(req)).catch(erroHorario);
  const st = await horario.status();
  transmitir("loja", st);
  responder(res, 200, st);
});

// Pausar pedidos / abrir agora: qualquer usuário da loja
rota("POST", "/api/admin/horario/ajuste", async (req, res) => {
  const u = await exigirUsuario(req);
  const st = await horario.ajustar(await lerJson(req), u.nome).catch(erroHorario);
  transmitir("loja", st);
  responder(res, 200, st);
});

// ---------------------------------------------------------------- Pix online
rota("GET", "/api/admin/pix", async (req, res) => {
  await exigirUsuario(req, "admin");
  responder(res, 200, pix.descrever(await pix.config()));
});

rota("PUT", "/api/admin/pix", async (req, res) => {
  await exigirUsuario(req, "admin");
  try {
    const cfg = await pix.salvarConfig(await lerJson(req, 4096));
    responder(res, 200, pix.descrever(cfg));
  } catch (e) {
    if (e instanceof pix.ErroPix) throw new ErroHttp(400, e.message);
    throw e;
  }
});

// Código de teste para conferir a chave no app do banco (R$ 0,01, sem pedido)
rota("GET", "/api/admin/pix/teste", async (req, res) => {
  await exigirUsuario(req, "admin");
  const cfg = await pix.config();
  if (!cfg.chave || !cfg.nome || !cfg.cidade) throw new ErroHttp(400, "Preencha e salve a chave, o nome e a cidade primeiro.");
  responder(res, 200, { copiaECola: pix.brCode({ ...cfg, valor: 0.01, txid: "TESTECHAVE", descricao: "Teste da chave" }) });
});

// ------------------------------------------------------------------ servidor

const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, "http://local");
  try {
    for (const r of rotas) {
      if (r.metodo !== req.method) continue;
      const m = url.pathname.match(r.re);
      if (!m) continue;
      const params = Object.fromEntries(r.chaves.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      return await r.fn(req, res, params, url);
    }
    throw new ErroHttp(404, "Rota não encontrada.");
  } catch (e) {
    if (!(e instanceof ErroHttp)) console.error(e);
    if (res.headersSent) return res.end();
    responder(res, e.status || 500, { erro: e instanceof ErroHttp ? e.message : "Erro interno. Tente de novo." });
  }
});

iniciar()
  .then(() => fiscal.semear())
  .then(() => servidor.listen(PORTA, () => { console.log(`API ouvindo na porta ${PORTA}`); egestor.agendar(); }))
  .catch((e) => { console.error("Falha ao iniciar:", e); process.exit(1); });

for (const sinal of ["SIGTERM", "SIGINT"]) {
  process.on(sinal, () => { servidor.close(); pool.end().finally(() => process.exit(0)); });
}
