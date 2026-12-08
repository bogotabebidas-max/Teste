// Central da loja: login, pedidos em tempo real e cadastro de produtos.
(function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const normal = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: "America/Sao_Paulo" });
  const diaSP = (d) => new Date(d).toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo" });

  const ETAPAS = [
    { id: "novo", nome: "Novos", proxima: "preparo", acao: "Aceitar" },
    { id: "preparo", nome: "Em preparo", proxima: "saiu", acao: "Saiu p/ entrega" },
    { id: "saiu", nome: "Saiu para entrega", proxima: "entregue", acao: "Entregue" },
    { id: "entregue", nome: "Concluídos", proxima: null },
  ];

  let usuario = null;
  let pedidos = new Map(); // numero -> pedido
  let produtos = [];
  let eventos = null;
  const recemChegados = new Set();

  async function api(caminho, opcoes = {}) {
    const r = await fetch("/api" + caminho, {
      ...opcoes,
      headers: opcoes.body ? { "Content-Type": "application/json" } : undefined,
      credentials: "same-origin",
    });
    const corpo = await r.json().catch(() => ({}));
    if (r.status === 401 && caminho !== "/login") { mostrarLogin(); throw new Error(corpo.erro); }
    if (!r.ok) throw new Error(corpo.erro || "Erro " + r.status);
    return corpo;
  }

  // ---------------------------------------------------------------- login
  function mostrarLogin() {
    if (eventos) { eventos.close(); eventos = null; }
    $("#tela-central").hidden = true;
    $("#tela-login").hidden = false;
    $("#form-login").login.focus();
  }

  $("#form-login").addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const f = ev.target;
    const erro = $("#login-erro");
    erro.hidden = true;
    try {
      await api("/login", { method: "POST", body: JSON.stringify({ login: f.login.value, senha: f.senha.value }) });
      f.reset();
      await entrar();
    } catch (e) {
      erro.textContent = e.message;
      erro.hidden = false;
    }
  });

  $("#sair").addEventListener("click", async () => {
    await api("/logout", { method: "POST" }).catch(() => {});
    mostrarLogin();
  });

  async function entrar() {
    usuario = await api("/me");
    $("#usuario-nome").textContent = usuario.nome;
    $("#aba-btn-dashboard").hidden = usuario.papel !== "admin";
    $("#aba-btn-relatorios").hidden = usuario.papel !== "admin";
    $("#cfg-card-entrega").hidden = usuario.papel !== "admin";
    $("#cfg-card-pagamentos").hidden = usuario.papel !== "admin";
    window.Horario.buscarStatus();
    $("#tela-login").hidden = true;
    $("#tela-central").hidden = false;
    const lista = await api("/admin/pedidos");
    pedidos = new Map(lista.map((p) => [p.numero, p]));
    renderPedidos();
    await carregarOrcamentos();
    conectarEventos();
    carregarProdutos();
  }

  const ABAS_CONFIG = ["entrega", "horario", "pagamentos", "egestor"];

  // ------------------------------------------------------------- pedidos
  // Mapa para o entregador: ponto exato do celular, se o cliente mandou; senão, o endereço
  function linkMapa(p) {
    const q = p.lat != null ? `${p.lat},${p.lng}` : `${p.endereco}, ${p.bairro}, Santa Maria - RS${p.cep ? ", " + p.cep : ""}`;
    return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(q);
  }
  function cartaoPedido(p, etapa) {
    const end = p.tipo === "entrega"
      ? `${esc(p.endereco)}, ${esc(p.bairro)}${p.complemento ? " · " + esc(p.complemento) : ""}${p.cep ? " · CEP " + esc(p.cep) : ""}
         <a class="link-mapa" href="${linkMapa(p)}" target="_blank" rel="noopener">${p.lat != null ? "abrir no mapa (localização do cliente)" : "abrir no mapa"}</a>`
      : "Retirada na loja";
    let proxima = etapa.proxima ? { para: etapa.proxima, texto: etapa.acao } : null;
    if (p.tipo === "retirada" && etapa.proxima === "saiu") proxima = { para: "entregue", texto: "Retirado" };
    const fone = String(p.cliente_fone).replace(/\D/g, "");
    return `<div class="pedido${recemChegados.has(p.numero) ? " novo-chegou" : ""}">
      <div class="pedido-topo"><span>#${p.numero}</span><span>${brl(p.total)}</span></div>
      <small>${hora(p.criado_em)} · ${esc(p.cliente_nome)} · <a href="https://wa.me/55${fone.replace(/^55/, "")}" target="_blank" rel="noopener">${esc(p.cliente_fone)}</a></small>
      <ul>${p.itens.map((i) => `<li>${i.qtd}× ${esc(i.nome)}${i.descricao ? ` <small>(${esc(i.descricao)})</small>` : ""}</li>`).join("")}</ul>
      <small>📍 ${end}</small><br>
      ${p.tipo === "entrega" ? (p.taxa_a_combinar
        ? `<small class="taxa-combinar">⚠️ Bairro fora da lista: combinar a taxa com o cliente</small><br>`
        : `<small>🛵 Entrega ${brl(p.taxa_entrega)}</small><br>`) : ""}
      <small>💳 ${esc(p.pagamento)}${p.troco ? " · troco para " + esc(p.troco) : ""}</small>
      ${p.pagamento === "Pix online" ? (p.pago_em
        ? `<div class="pix-pago">✅ Pix pago <small>· confirmado${p.pago_por ? " por " + esc(p.pago_por) : ""} às ${hora(p.pago_em)}</small>
             ${etapa.id === "novo" ? `<button type="button" class="pix-desfazer" data-pix="${p.numero}" data-pago="0">desfazer</button>` : ""}</div>`
        : `<div class="pix-aguardando">⏳ Aguardando Pix de ${brl(p.total)}
             <button type="button" data-pix="${p.numero}" data-pago="1">Confirmar Pix recebido</button>
             <small>Confira no app do banco: valor ${brl(p.total)}, identificador ${esc(p.pix_txid || "")}</small></div>`) : ""}
      ${p.obs ? `<br><small>📝 ${esc(p.obs)}</small>` : ""}
      ${etapa.id !== "entregue" ? `<div class="acoes">
        ${proxima ? `<button type="button" data-num="${p.numero}" data-para="${proxima.para}">${proxima.texto}</button>` : ""}
        <button type="button" class="cancelar" data-num="${p.numero}" data-para="cancelado" title="Cancelar pedido">✕</button>
      </div>` : ""}
    </div>`;
  }

  function renderPedidos() {
    const todos = [...pedidos.values()];
    const hoje = diaSP(new Date());
    const doDia = todos.filter((p) => diaSP(p.criado_em) === hoje && p.status !== "cancelado");
    const fat = doDia.reduce((s, p) => s + Number(p.total), 0);
    $("#i-qtd").textContent = doDia.length;
    $("#i-fat").textContent = brl(fat);
    $("#i-ticket").textContent = brl(doDia.length ? fat / doDia.length : 0);
    $("#i-aberto").textContent = todos.filter((p) => ["novo", "preparo", "saiu"].includes(p.status)).length;
    $("#colunas").innerHTML = ETAPAS.map((e) => {
      const lista = todos.filter((p) => p.status === e.id && (e.id !== "entregue" || diaSP(p.criado_em) === hoje))
        .sort((a, b) => b.numero - a.numero);
      return `<div class="coluna"><h3><span>${e.nome}</span><span>${lista.length}</span></h3>
        ${lista.map((p) => cartaoPedido(p, e)).join("") || `<p class="nota" style="text-align:center">Nenhum pedido</p>`}
      </div>`;
    }).join("");
    const novos = todos.filter((p) => p.status === "novo").length;
    document.title = (novos ? `(${novos}) ` : "") + "Central | Bogotá Bebidas";
  }

  function bip() {
    try {
      const ctx = new AudioContext();
      [0, 0.25].forEach((t) => {
        const o = ctx.createOscillator(), g = ctx.createGain();
        o.frequency.value = 880; g.gain.value = 0.15;
        o.connect(g).connect(ctx.destination);
        o.start(ctx.currentTime + t); o.stop(ctx.currentTime + t + 0.15);
      });
    } catch { /* navegador sem áudio */ }
  }

  function conectarEventos() {
    if (eventos) eventos.close();
    eventos = new EventSource("/api/admin/eventos");
    eventos.onopen = async () => {
      $("#conexao").classList.add("on");
      // Ressincroniza ao reconectar (pode ter perdido eventos)
      try { const lista = await api("/admin/pedidos"); pedidos = new Map(lista.map((p) => [p.numero, p])); renderPedidos(); await carregarOrcamentos(); } catch { /* ignora */ }
    };
    eventos.onerror = () => $("#conexao").classList.remove("on");
    eventos.addEventListener("loja", (ev) => window.Horario.atualizarStatus(JSON.parse(ev.data)));
    eventos.addEventListener("orcamento", (ev) => {
      const o = JSON.parse(ev.data);
      const ehNovo = !orcamentos.has(o.numero);
      orcamentos.set(o.numero, o);
      if (ehNovo) {
        orcNovos.add(o.numero);
        setTimeout(() => orcNovos.delete(o.numero), 4000);
        bip();
      }
      // Não redesenha enquanto alguém digita anotações (perderia o texto)
      if (!ehNovo && document.activeElement && document.activeElement.closest("#orc-lista")) return;
      renderOrcamentos();
    });
    eventos.addEventListener("pedido", (ev) => {
      const p = JSON.parse(ev.data);
      const ehNovo = !pedidos.has(p.numero);
      pedidos.set(p.numero, p);
      if (ehNovo) {
        recemChegados.add(p.numero);
        setTimeout(() => recemChegados.delete(p.numero), 4000);
        bip();
      }
      renderPedidos();
      if (usuario && usuario.papel === "admin") window.Dashboard.atualizarEmBreve();
    });
  }

  document.addEventListener("click", async (ev) => {
    const bp = ev.target.closest("[data-pix]");
    if (bp) {
      const confirmar = bp.dataset.pago === "1";
      if (!confirm(confirmar
        ? `Confirma que o Pix do pedido #${bp.dataset.pix} caiu na conta? Confira no app do banco antes.`
        : `Desfazer a confirmação do Pix do pedido #${bp.dataset.pix}?`)) return;
      bp.disabled = true;
      try {
        const p = await api(`/admin/pedidos/${bp.dataset.pix}/pagamento`, { method: "PATCH", body: JSON.stringify({ pago: confirmar }) });
        pedidos.set(p.numero, p);
        renderPedidos();
      } catch (e) { alert(e.message); bp.disabled = false; }
      return;
    }
    const b = ev.target.closest("[data-para]");
    if (b) {
      if (b.dataset.para === "cancelado" && !confirm("Cancelar o pedido #" + b.dataset.num + "?")) return;
      const ped = pedidos.get(Number(b.dataset.num));
      if (b.dataset.para === "preparo" && ped && ped.pagamento === "Pix online" && !ped.pago_em
        && !confirm(`O Pix do pedido #${ped.numero} ainda não foi confirmado. Aceitar mesmo assim?`)) return;
      b.disabled = true;
      try {
        const p = await api("/admin/pedidos/" + b.dataset.num, { method: "PATCH", body: JSON.stringify({ status: b.dataset.para }) });
        pedidos.set(p.numero, p);
        renderPedidos();
      } catch (e) {
        alert(e.message);
        b.disabled = false;
      }
      return;
    }
    const aba = ev.target.closest("[data-aba]");
    if (aba) {
      // As telas de configuração ficam dentro de "Configurações" no menu
      const grupo = ABAS_CONFIG.includes(aba.dataset.aba) ? "configuracoes" : aba.dataset.aba;
      document.querySelectorAll(".abas [data-aba]").forEach((x) => x.classList.toggle("ativa", x.dataset.aba === grupo));
      for (const nome of ["pedidos", "dashboard", "relatorios", "configuracoes", ...ABAS_CONFIG, "eventos", "produtos"]) $("#aba-" + nome).hidden = aba.dataset.aba !== nome;
      window.scrollTo(0, 0);
      if (aba.dataset.aba === "egestor") carregarEgestor();
      if (aba.dataset.aba === "dashboard") window.Dashboard.carregar();
      if (aba.dataset.aba === "relatorios") window.Relatorios.carregar();
      if (aba.dataset.aba === "entrega") window.Entrega.carregar(usuario.papel === "admin");
      if (aba.dataset.aba === "horario") window.Horario.carregar(usuario.papel === "admin");
      if (aba.dataset.aba === "pagamentos") window.Pagamentos.carregar();
      window.scrollTo(0, 0);
    }
  });

  // ------------------------------------------------- orçamentos de eventos
  let orcamentos = new Map();
  const orcNovos = new Set();
  const STATUS_ORC = [["novo", "Novo"], ["contato", "Em contato"], ["enviado", "Orçamento enviado"], ["fechado", "Fechado ✓"], ["perdido", "Perdido"]];
  const dataBR = (d) => { const [a, m, dia] = d.split("-"); return `${dia}/${m}/${a}`; };
  const diaSemana = (d) => new Date(d + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short" });

  async function carregarOrcamentos() {
    const lista = await api("/admin/orcamentos");
    orcamentos = new Map(lista.map((o) => [o.numero, o]));
    renderOrcamentos();
  }

  function renderOrcamentos() {
    const todos = [...orcamentos.values()];
    const abertos = todos.filter((o) => ["novo", "contato", "enviado"].includes(o.status));
    const novos = todos.filter((o) => o.status === "novo").length;
    $("#eventos-novos").hidden = !novos;
    $("#eventos-novos").textContent = novos;
    $("#orc-resumo").innerHTML = [
      ["Novos (responder)", novos], ["Em andamento", abertos.length],
      ["Fechados (30 dias)", todos.filter((o) => o.status === "fechado").length],
      ["Convidados em aberto", abertos.reduce((s, o) => s + o.convidados, 0)],
    ].map(([t, v]) => `<div class="indicador"><span>${t}</span><strong>${v}</strong></div>`).join("");
    const filtro = $("#orc-filtro").value;
    const lista = todos.filter((o) => filtro === "abertos" ? abertos.includes(o) : !filtro || o.status === filtro)
      .sort((a, b) => a.data_evento.localeCompare(b.data_evento) || a.numero - b.numero);
    $("#orc-lista").innerHTML = lista.map((o) => {
      const fone = String(o.telefone).replace(/\D/g, "").replace(/^55/, "");
      const msg = encodeURIComponent(`Olá, ${o.nome.split(" ")[0]}! Aqui é da Bogotá Bebidas, sobre o orçamento #${o.numero} para o seu evento de ${dataBR(o.data_evento)}.`);
      return `<div class="orc st-${o.status}${orcNovos.has(o.numero) ? " novo-chegou" : ""}">
        <div class="orc-topo"><strong>#${o.numero} · ${esc(o.tipo_evento)}</strong><span class="orc-data">${diaSemana(o.data_evento)} ${dataBR(o.data_evento)}${o.horario ? " · " + esc(o.horario) : ""}</span></div>
        <div>${esc(o.nome)} · ${esc(o.telefone)}${o.email ? " · " + esc(o.email) : ""}</div>
        <div>📍 ${esc(o.local)} · 👥 ${o.convidados} convidados</div>
        ${o.servicos.length ? `<div class="tags">${o.servicos.map((x) => `<span>${esc(x)}</span>`).join("")}</div>` : ""}
        ${o.marcas_chopp && o.marcas_chopp.length ? `<div>🍺 Chopp: ${o.marcas_chopp.map(esc).join(", ")}</div>` : ""}
        ${o.energia ? `<div>🔌 Energia no local: <strong${o.energia === "Sim" ? "" : ' style="color:var(--vermelho)"'}>${esc(o.energia)}</strong></div>` : ""}
        ${o.detalhes ? `<div><small>📝 ${esc(o.detalhes)}</small></div>` : ""}
        <small class="nota">Recebido em ${new Date(o.criado_em).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo", dateStyle: "short", timeStyle: "short" })}</small>
        <div class="linha">
          <select data-orc="${o.numero}" data-campo="status" aria-label="Situação">${STATUS_ORC.map(([v, t]) => `<option value="${v}"${v === o.status ? " selected" : ""}>${t}</option>`).join("")}</select>
          <a class="whats" href="https://wa.me/55${fone}?text=${msg}" target="_blank" rel="noopener">WhatsApp</a>
        </div>
        <textarea data-orc="${o.numero}" data-campo="anotacoes" rows="2" placeholder="Anotações internas (valores, combinados...)">${esc(o.anotacoes)}</textarea>
      </div>`;
    }).join("") || `<p class="nota">Nenhum orçamento ${filtro === "abertos" ? "em andamento" : "aqui"}.</p>`;
  }

  $("#orc-filtro").addEventListener("change", renderOrcamentos);
  $("#orc-lista").addEventListener("change", async (ev) => {
    const el = ev.target.closest("[data-orc]");
    if (!el) return;
    try {
      const o = await api("/admin/orcamentos/" + el.dataset.orc, { method: "PATCH", body: JSON.stringify({ [el.dataset.campo]: el.value }) });
      orcamentos.set(o.numero, o);
      if (el.dataset.campo === "status") renderOrcamentos();
    } catch (e) { alert(e.message); }
  });

  // ------------------------------------------------------------ produtos
  const FISCAIS = ["ean", "ncm", "cest", "cfop", "csosn"];

  async function carregarProdutos() {
    produtos = await api("/admin/produtos");
    const cats = [...new Set(produtos.map((p) => p.categoria).filter(Boolean))];
    $("#p-cat").innerHTML = `<option value="">Todas as categorias</option>` + cats.map((c) => `<option>${esc(c)}</option>`).join("");
    if (usuario.papel !== "admin") $("#aviso-produtos").textContent = "Somente administradores podem alterar produtos.";
    renderProdutos();
  }

  function renderProdutos() {
    const termo = normal($("#p-busca").value.trim());
    const cat = $("#p-cat").value;
    const filtro = $("#p-filtro").value;
    const lista = produtos.filter((p) =>
      (!cat || p.categoria === cat) &&
      (!termo || normal(p.nome + " " + p.descricao + " " + (p.ean || "")).includes(termo)) &&
      (filtro !== "fiscal" || ["ncm", "cfop", "csosn"].some((f) => !p[f])) &&
      (filtro !== "inativos" || !p.ativo));
    const ro = usuario.papel !== "admin" ? " disabled" : "";
    $("#p-lista").innerHTML = lista.map((p) => `<tr data-id="${p.id}" class="${p.ativo ? "" : "inativo"}">
      <td><input type="checkbox" data-campo="ativo" ${p.ativo ? "checked" : ""}${ro} aria-label="Mostrar na loja"></td>
      <td>${esc(p.nome)}${p.descricao ? ` <small class="nota">${esc(p.descricao)}</small>` : ""}</td>
      <td>${esc(p.categoria)}</td>
      <td class="num"><input data-campo="preco" inputmode="decimal" value="${Number(p.preco).toFixed(2).replace(".", ",")}"${ro}></td>
      ${FISCAIS.map((f) => `<td><input data-campo="${f}" class="vazio-fiscal" placeholder="pendente" value="${esc(p[f] || "")}"${ro}></td>`).join("")}
    </tr>`).join("");
    $("#p-contagem").textContent = `${lista.length} de ${produtos.length} produtos`;
  }

  // Salva ao sair do campo (ou ao marcar/desmarcar "Na loja")
  $("#p-lista").addEventListener("change", async (ev) => {
    const el = ev.target.closest("[data-campo]");
    if (!el) return;
    const tr = el.closest("tr");
    const prod = produtos.find((p) => String(p.id) === tr.dataset.id);
    const campo = el.dataset.campo;
    let valor = el.type === "checkbox" ? el.checked : el.value.trim();
    if (campo === "preco") valor = Number(String(valor).replace(/\./g, "").replace(",", "."));
    el.classList.remove("salvo", "falhou");
    try {
      await api("/admin/produtos/" + prod.id, { method: "PATCH", body: JSON.stringify({ [campo]: valor }) });
      prod[campo] = campo === "ativo" ? valor : campo === "preco" ? valor : (valor || null);
      if (campo === "ativo") tr.classList.toggle("inativo", !valor);
      if (campo === "preco") el.value = valor.toFixed(2).replace(".", ",");
      el.classList.add("salvo");
      setTimeout(() => el.classList.remove("salvo"), 1500);
    } catch (e) {
      el.classList.add("falhou");
      alert(e.message);
    }
  });
  $("#p-busca").addEventListener("input", renderProdutos);
  $("#p-cat").addEventListener("change", renderProdutos);
  $("#p-filtro").addEventListener("change", renderProdutos);

  // ------------------------------------------------------------- eGestor
  let auditoria = null;
  let aguardandoSync = null;

  async function carregarEgestor() {
    const st = await api("/admin/egestor/status");
    const ult = st.ultima;
    let txt = !st.configurado ? "Token do eGestor não configurado no servidor."
      : st.sincronizando ? "Sincronizando com o eGestor... (pode levar alguns minutos)"
      : ult ? `Última sincronização: ${new Date(ult.inicio).toLocaleString("pt-BR", { timeZone: "America/Sao_Paulo" })} · ${ult.ok ? esc(ult.mensagem) : "FALHOU: " + esc(ult.mensagem)}`
      : "Ainda não sincronizado.";
    $("#eg-status").innerHTML = txt;
    $("#eg-sincronizar").disabled = !st.configurado || st.sincronizando || usuario.papel !== "admin";
    clearTimeout(aguardandoSync);
    if (st.sincronizando) aguardandoSync = setTimeout(carregarEgestor, 5000);
    auditoria = await api("/admin/egestor/auditoria");
    const r = auditoria.resumo;
    $("#eg-resumo").innerHTML = [
      ["Produtos no eGestor", r.produtosEgestor], ["Com erro", r.comErro], ["Com atenção", r.comAtencao],
      ["Sem alertas", r.semAlerta], ["Encontrados no site", r.encontradosNoSite], ["Só no site", r.soNoSite],
    ].map(([t, v]) => `<div class="indicador"><span>${t}</span><strong>${v}</strong></div>`).join("");
    $("#eg-grupos").hidden = !r.gruposTributarios.length;
    $("#eg-grupos").innerHTML = "<strong>Grupos tributários no eGestor:</strong> " + r.gruposTributarios.map(esc).join(" · ");
    renderEgestor();
  }

  function renderEgestor() {
    if (!auditoria) return;
    const termo = normal($("#eg-busca").value.trim());
    const filtro = $("#eg-filtro").value;
    const vazio = (v) => v === "" || v === null || v === undefined ? `<td class="vazio-celula">—</td>` : `<td>${esc(v)}</td>`;
    if (filtro === "soSite") {
      $("#eg-cabeca").innerHTML = "<tr><th>Produto no site</th><th>Categoria</th><th class=\"num\">Preço</th></tr>";
      const lista = auditoria.soNoSite.filter((s) => !termo || normal(s.nome + " " + s.descricao).includes(termo));
      $("#eg-lista").innerHTML = lista.map((s) => `<tr><td>${esc(s.nome)} <small class="nota">${esc(s.descricao)}</small></td><td>${esc(s.categoria)}</td><td class="num">${brl(s.preco)}</td></tr>`).join("");
      $("#eg-contagem").textContent = `${lista.length} produtos do site sem correspondente no eGestor`;
      return;
    }
    $("#eg-cabeca").innerHTML = "<tr><th>Cód.</th><th>Produto (eGestor)</th><th>EAN</th><th>NCM</th><th>CEST</th><th>Grupo trib.</th><th class=\"num\">Preço</th><th class=\"num\">Estoque</th><th>No site</th><th>Alertas</th></tr>";
    const tem = (i, n) => i.alertas.some((a) => a.nivel === n);
    const lista = auditoria.itens.filter((i) =>
      (!termo || normal(`${i.descricao} ${i.ean} ${i.ncm} ${i.codigoProprio}`).includes(termo)) &&
      (filtro !== "erro" || tem(i, "erro")) &&
      (filtro !== "atencao" || tem(i, "atencao")) &&
      (filtro !== "ok" || (!tem(i, "erro") && !tem(i, "atencao"))) &&
      (filtro !== "soEgestor" || !i.noSite));
    $("#eg-lista").innerHTML = lista.map((i) => `<tr>
      <td>${i.codigo}</td>
      <td>${esc(i.descricao)}${i.codigoProprio ? ` <small class="nota">${esc(i.codigoProprio)}</small>` : ""}</td>
      ${vazio(i.ean)}${vazio(i.ncm)}${vazio(i.cest)}${vazio(i.grupo)}
      <td class="num">${brl(i.precoVenda)}</td>
      <td class="num">${i.estoque === null ? "—" : i.estoque}</td>
      <td>${i.noSite ? `${esc(i.noSite.nome)} <small class="nota">${i.noSite.semelhanca}%</small>` : `<span class="nota">—</span>`}</td>
      <td>${i.alertas.map((a) => `<span class="alerta ${a.nivel}">${esc(a.texto)}</span>`).join("")}</td>
    </tr>`).join("");
    $("#eg-contagem").textContent = `${lista.length} de ${auditoria.itens.length} produtos do eGestor`;
  }

  $("#eg-busca").addEventListener("input", renderEgestor);
  $("#eg-filtro").addEventListener("change", renderEgestor);
  $("#eg-sincronizar").addEventListener("click", async () => {
    try { await api("/admin/egestor/sincronizar", { method: "POST" }); } catch (e) { alert(e.message); }
    carregarEgestor();
  });

  // ---------------------------------------------------------------- início
  entrar().catch(() => mostrarLogin());
})();
