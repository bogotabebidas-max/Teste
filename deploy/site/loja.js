// Loja de delivery: catálogo e pedidos via API (/api).
(function () {
  "use strict";

  const CHAVE_SACOLA = "bogota_sacola_v2";
  const CHAVE_IDADE = "bogota_maior18";

  const $ = (sel) => document.querySelector(sel);
  const brl = (v) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const normal = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  let produtos = [];
  let categorias = [];
  let porId = new Map();
  let sacola = carregar(CHAVE_SACOLA, {});

  function carregar(chave, padrao) {
    try { return JSON.parse(localStorage.getItem(chave)) ?? padrao; } catch { return padrao; }
  }
  function salvar(chave, valor) { localStorage.setItem(chave, JSON.stringify(valor)); }

  // ---------- Horário de funcionamento (America/Sao_Paulo) ----------
  // ---------- Aberto / fechado (vem do servidor) ----------
  let loja = null;
  const dataCurta = (iso) => iso.split("-").reverse().slice(0, 2).join("/");
  async function carregarLoja() {
    try {
      const r = await fetch("/api/loja");
      if (!r.ok) throw new Error();
      loja = await r.json();
    } catch {
      return; // mantém o último estado conhecido
    }
    mostrarStatus();
  }
  function mostrarStatus() {
    if (!loja) return;
    const el = $("#status");
    el.textContent = loja.texto;
    el.className = "status " + (loja.aberto ? "aberto" : "fechado");
    const quando = loja.texto.replace(/^Fechado( no momento)?( · )?/, "");
    $("#aviso-fechado").hidden = loja.aberto;
    $("#aviso-fechado-texto").textContent = (quando ? quando.charAt(0).toUpperCase() + quando.slice(1) + ". " : "")
      + "Você pode montar a sacola, mas o pedido só pode ser enviado com a loja aberta.";
    $("#checkout-fechado").hidden = loja.aberto;
    $("#checkout-fechado").textContent = "A loja está fechada agora" + (quando ? ` (${quando})` : "") + ".";
    const botao = $("#checkout [type=submit]");
    if (botao.textContent !== "Enviando...") botao.disabled = !loja.aberto;
    ajustarOpcaoPix();
    $("#horarios").innerHTML = loja.semana.map((g) => `<li><span>${esc(g.dias)}</span><span>${esc(g.horario)}</span></li>`).join("");
    $("#horarios-especiais").hidden = !loja.especiais.length;
    $("#horarios-especiais-lista").innerHTML = loja.especiais.map((e) =>
      `<li><span>${dataCurta(e.data)}${e.motivo ? " · " + esc(e.motivo) : ""}</span><span>${esc(e.horario)}</span></li>`).join("");
  }

  // ---------- Catálogo ----------
  function cartao(p) {
    const qtd = sacola[p.id] || 0;
    const img = p.imagem
      ? `<img src="${esc(p.imagem)}" alt="" loading="lazy" onerror="this.replaceWith(Object.assign(document.createElement('div'),{className:'sem-foto',textContent:'🍾'}))">`
      : `<div class="sem-foto">🍾</div>`;
    return `<article class="produto">
      ${img}
      <div class="produto-info">
        <div class="produto-nome">${esc(p.nome)}</div>
        ${p.descricao ? `<div class="produto-desc">${esc(p.descricao)}</div>` : ""}
        ${p.gelada ? `<span class="selo">❄ Gelada</span>` : ""}
        <div class="produto-rodape">
          <span class="preco">${brl(p.preco)}</span>
          <div class="qtd" data-id="${esc(p.id)}">
            ${qtd ? `<button type="button" data-acao="menos" aria-label="Remover um">−</button><span>${qtd}</span>` : ""}
            <button type="button" class="mais" data-acao="mais" aria-label="Adicionar">+</button>
          </div>
        </div>
      </div>
    </article>`;
  }

  function renderCatalogo() {
    const termo = normal($("#busca").value.trim());
    $("#banner").hidden = Boolean(termo);
    $("#eventos").hidden = Boolean(termo);
    const lista = termo
      ? produtos.filter((p) => normal(p.nome + " " + p.descricao + " " + p.categoria).includes(termo))
      : produtos;
    const html = categorias
      .map((c, i) => {
        const itens = lista.filter((p) => p.categoria === c);
        if (!itens.length) return "";
        return `<section class="secao"><h2 id="cat-${i}">${esc(c)}</h2><div class="grade">${itens.map(cartao).join("")}</div></section>`;
      })
      .join("");
    $("#catalogo").innerHTML = html || `<p class="vazio">Nenhum produto encontrado.</p>`;
  }

  function renderCategorias() {
    $("#categorias").innerHTML = categorias
      .map((c, i) => `<button type="button" data-cat="${i}">${esc(c)}</button>`)
      .join("");
  }

  // ---------- Sacola ----------
  function itensSacola() {
    return Object.entries(sacola)
      .filter(([id, q]) => q > 0 && porId.has(id))
      .map(([id, q]) => ({ produto: porId.get(id), qtd: q }));
  }
  function subtotal() {
    return itensSacola().reduce((s, i) => s + i.produto.preco * i.qtd, 0);
  }
  function alterar(id, delta) {
    sacola[id] = Math.max(0, (sacola[id] || 0) + delta);
    if (!sacola[id]) delete sacola[id];
    salvar(CHAVE_SACOLA, sacola);
    atualizarTudo();
  }
  function renderSacola() {
    const itens = itensSacola();
    const qtd = itens.reduce((s, i) => s + i.qtd, 0);
    $("#sacola-barra").hidden = qtd === 0;
    $("#sacola-qtd").textContent = qtd;
    $("#sacola-total").textContent = brl(subtotal());
    $("#sacola-itens").innerHTML = itens.length
      ? itens.map(({ produto: p, qtd: q }) => `<div class="item">
          <div class="item-nome">${esc(p.nome)}<small>${p.descricao ? esc(p.descricao) + " · " : ""}${brl(p.preco)}</small></div>
          <div class="qtd" data-id="${esc(p.id)}">
            <button type="button" data-acao="menos" aria-label="Remover um">−</button><span>${q}</span>
            <button type="button" class="mais" data-acao="mais" aria-label="Adicionar">+</button>
          </div>
        </div>`).join("")
      : `<p class="vazio">Sua sacola está vazia.</p>`;
    const sub = subtotal();
    const ent = entregaEscolhida();
    $("#t-subtotal").textContent = brl(sub);
    $("#t-entrega").textContent = ent.texto;
    $("#t-total").textContent = brl(sub + (ent.taxa || 0)) + (ent.aCombinar ? " + entrega" : "");
    // Recado embaixo do bairro: tempo, taxa a combinar ou pedido mínimo
    const nota = $("#nota-entrega");
    const falta = entrega && ent.tipo === "entrega" && entrega.pedidoMinimo > sub ? entrega.pedidoMinimo - sub : 0;
    nota.classList.toggle("alerta-minimo", falta > 0);
    nota.textContent = falta > 0
      ? `Pedido mínimo para entrega: ${brl(entrega.pedidoMinimo)}. Faltam ${brl(falta)}.`
      : ent.aCombinar ? "A loja confirma o valor da entrega pelo WhatsApp antes de sair."
      : ent.area ? `Entrega em até ${ent.area.tempo} min.` : "";
    nota.hidden = !nota.textContent;
  }

  // ---------- Pix online ----------
  let vigiaPix = null;
  const AVISO_PIX = $("#conf-pix-aviso").textContent;
  function mostrarPix(r) {
    clearInterval(vigiaPix);
    const temPix = Boolean(r && r.pix);
    $("#conf-pix").hidden = !temPix;
    $("#conf-normal").hidden = temPix;
    if (!temPix) return;
    const qr = qrcode(0, "M");
    qr.addData(r.pix.copiaECola);
    qr.make();
    $("#conf-pix-qr").innerHTML = qr.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
    $("#conf-pix-codigo").value = r.pix.copiaECola;
    $("#conf-pix-aviso").textContent = AVISO_PIX;
    const status = $("#conf-pix-status");
    status.classList.remove("pago");
    status.innerHTML = `Falta pagar: <strong>${brl(r.pix.valor)}</strong>`;
    $("#conf-pix-qr").hidden = false;
    // Confere de tempos em tempos se a loja já confirmou o pagamento
    let tentativas = 0;
    vigiaPix = setInterval(async () => {
      if (++tentativas > 360 || $("#confirmacao").hidden) { clearInterval(vigiaPix); return; }
      try {
        const p = await (await fetch(`/api/pedidos/${r.numero}?token=${encodeURIComponent(r.token)}`)).json();
        if (p.pago) {
          clearInterval(vigiaPix);
          status.classList.add("pago");
          status.textContent = "✅ Pagamento confirmado! Seu pedido já está com a loja.";
          $("#conf-pix-qr").hidden = true;
          $("#conf-pix-aviso").textContent = "Obrigado! Qualquer novidade a loja fala com você pelo WhatsApp.";
        }
      } catch { /* tenta de novo */ }
    }, 5000);
  }
  $("#conf-pix-copiar").addEventListener("click", async () => {
    const campo = $("#conf-pix-codigo");
    try { await navigator.clipboard.writeText(campo.value); } catch { campo.select(); document.execCommand("copy"); }
    $("#conf-pix-copiar").textContent = "Copiado ✓";
    setTimeout(() => { $("#conf-pix-copiar").textContent = "Copiar"; }, 2000);
  });
  // Pix online só aparece se a loja ligou e o total está fechado (não serve com taxa a combinar)
  function ajustarOpcaoPix() {
    const f = $("#checkout");
    const op = $("#opcao-pix-online");
    const aCombinar = f.tipo.value === "entrega" && f.area.value === "outra";
    const pode = Boolean(loja && loja.pixOnline) && !aCombinar;
    op.hidden = !(loja && loja.pixOnline);
    op.disabled = !pode;
    op.textContent = aCombinar && !op.hidden ? "Pix agora (indisponível com taxa a combinar)" : "Pix agora (QR Code na tela)";
    if (!pode && f.pagamento.value === "Pix online") f.pagamento.value = "Pix";
  }

  // ---------- Entrega (bairros e taxas) ----------
  let entrega = null; // { areas, pedidoMinimo, foraDaArea }
  function entregaEscolhida() {
    const f = $("#checkout");
    if (f.tipo.value === "retirada") return { tipo: "retirada", taxa: 0, texto: "grátis (retirada)" };
    const v = f.area.value;
    if (v === "outra") return { tipo: "entrega", taxa: 0, aCombinar: true, texto: "a combinar" };
    const area = entrega && entrega.areas.find((a) => String(a.id) === v);
    if (area) return { tipo: "entrega", taxa: Number(area.taxa), area, texto: brl(area.taxa) };
    return { tipo: "entrega", taxa: 0, texto: "escolha o bairro" };
  }
  function montarBairros() {
    const sel = $("#checkout").area;
    const atual = sel.value;
    sel.innerHTML = `<option value="">Escolha o seu bairro</option>`
      + entrega.areas.map((a) => `<option value="${a.id}">${esc(a.nome)} · ${brl(a.taxa)}</option>`).join("")
      + (entrega.foraDaArea === "combinar" ? `<option value="outra">Meu bairro não está na lista</option>` : "");
    if ([...sel.options].some((o) => o.value === atual)) sel.value = atual;
  }
  function carregarEntrega() {
    return fetch("/api/entrega").then((r) => r.json()).then((dados) => {
      entrega = dados;
      montarBairros();
      atualizarFormulario();
    }).catch(() => {
      $("#checkout").area.innerHTML = `<option value="">Não foi possível carregar os bairros</option>`;
    });
  }
  function atualizarTudo() {
    renderCatalogo();
    renderSacola();
  }

  // ---------- Checkout ----------
  async function enviarPedido(ev) {
    ev.preventDefault();
    const f = ev.target;
    const itens = itensSacola();
    if (!itens.length) return;
    const botao = f.querySelector("[type=submit]");
    const erro = $("#checkout-erro");
    erro.hidden = true;
    botao.disabled = true;
    botao.textContent = "Enviando...";
    let numero, resposta;
    try {
      const dados = Object.fromEntries(new FormData(f).entries());
      const r = await fetch("/api/pedidos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...dados, itens: itens.map(({ produto: p, qtd: q }) => ({ id: p.id, qtd: q })) }),
      });
      const corpo = await r.json().catch(() => ({}));
      if (r.status === 409 && /fechada/.test(corpo.erro || "")) carregarLoja();
      if (!r.ok) throw new Error(corpo.erro || "Não foi possível enviar o pedido.");
      numero = corpo.numero;
      resposta = corpo;
      const meus = carregar("bogota_meus_pedidos", []);
      meus.push({ numero: corpo.numero, token: corpo.token });
      salvar("bogota_meus_pedidos", meus.slice(-10));
    } catch (e) {
      erro.textContent = e.message === "Failed to fetch" ? "Sem conexão. Tente de novo." : e.message;
      erro.hidden = false;
      return;
    } finally {
      botao.textContent = "Enviar pedido";
      botao.disabled = Boolean(loja && !loja.aberto);
    }
    sacola = {};
    salvar(CHAVE_SACOLA, sacola);
    f.reset();
    atualizarFormulario();
    atualizarTudo();
    fechar($("#sacola"));
    $("#conf-numero").textContent = "#" + numero;
    mostrarPix(resposta);
    abrir($("#confirmacao"));
  }
  function atualizarFormulario() {
    const f = $("#checkout");
    const entrega = f.tipo.value === "entrega";
    $("#campos-endereco").hidden = !entrega;
    f.endereco.required = entrega;
    f.area.required = entrega;
    const outro = entrega && f.area.value === "outra";
    $("#campo-outro-bairro").hidden = !outro;
    f.bairro.required = outro;
    ajustarOpcaoPix();
    $("#campo-troco").hidden = f.pagamento.value !== "Dinheiro";
    renderSacola();
  }

  // ---------- Orçamento de evento ----------
  async function enviarOrcamento(ev) {
    ev.preventDefault();
    const f = ev.target;
    const botao = f.querySelector("[type=submit]");
    const erro = $("#orcamento-erro");
    erro.hidden = true;
    const dados = Object.fromEntries(new FormData(f).entries());
    dados.servicos = [...f.querySelectorAll("[name=servicos]:checked")].map((c) => c.value);
    dados.marcas_chopp = [...f.querySelectorAll("[name=marcas_chopp]:checked")].map((c) => c.value);
    dados.convidados = Number(dados.convidados);
    botao.disabled = true;
    botao.textContent = "Enviando...";
    try {
      const r = await fetch("/api/orcamentos", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(dados) });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || "Não foi possível enviar. Tente de novo.");
      f.reset();
      fechar($("#orcamento"));
      $("#orc-numero").textContent = "#" + corpo.numero;
      abrir($("#orcamento-ok"));
    } catch (e) {
      erro.textContent = e.message === "Failed to fetch" ? "Sem conexão. Tente de novo." : e.message;
      erro.hidden = false;
    } finally {
      botao.disabled = false;
      botao.textContent = "Enviar pedido de orçamento";
    }
  }
  $("#form-orcamento").addEventListener("submit", enviarOrcamento);
  // Marcas de chopp só aparecem quando o cliente quer chopp
  $("#form-orcamento").addEventListener("change", () => {
    $("#grupo-chopp").hidden = !$("#form-orcamento [value='Chopp com chopeira']").checked;
  });
  $("#form-orcamento").addEventListener("reset", () => setTimeout(() => { $("#grupo-chopp").hidden = true; }, 0));
  // Data mínima = hoje
  $("#form-orcamento").data_evento.min = new Date().toLocaleDateString("sv-SE", { timeZone: "America/Sao_Paulo" });
  if (location.hash === "#orcamento") setTimeout(() => abrir($("#orcamento")), 0);

  // ---------- Modais ----------
  function abrir(el) { el.hidden = false; document.body.style.overflow = "hidden"; }
  function fechar(el) { el.hidden = true; document.body.style.overflow = ""; }

  // ---------- Eventos ----------
  document.addEventListener("click", (ev) => {
    const btnQtd = ev.target.closest(".qtd button");
    if (btnQtd) {
      const id = btnQtd.parentElement.dataset.id;
      alterar(id, btnQtd.dataset.acao === "mais" ? 1 : -1);
      return;
    }
    const cat = ev.target.closest("[data-cat]");
    if (cat) {
      $("#busca").value = "";
      renderCatalogo();
      document.getElementById("cat-" + cat.dataset.cat)?.scrollIntoView({ behavior: "smooth" });
      return;
    }
    const abrirAlvo = ev.target.closest("[data-abrir]");
    if (abrirAlvo) { abrir(document.getElementById(abrirAlvo.dataset.abrir)); return; }
    if (ev.target.closest("[data-fechar]")) {
      fechar(ev.target.closest(".modal, .painel-lateral"));
    }
  });
  $("#sacola-barra").addEventListener("click", () => abrir($("#sacola")));
  $("#busca").addEventListener("input", renderCatalogo);
  $("#checkout").addEventListener("change", atualizarFormulario);
  $("#checkout").addEventListener("submit", enviarPedido);

  // Destaca a categoria visível
  const observador = new IntersectionObserver((entradas) => {
    entradas.forEach((e) => {
      if (!e.isIntersecting) return;
      const i = e.target.id.replace("cat-", "");
      document.querySelectorAll("#categorias button").forEach((b) => b.classList.toggle("ativa", b.dataset.cat === i));
      document.querySelector(`#categorias [data-cat="${i}"]`)?.scrollIntoView({ inline: "center", block: "nearest" });
    });
  }, { rootMargin: "-180px 0px -60% 0px" });
  new MutationObserver(() => document.querySelectorAll(".secao h2").forEach((h) => observador.observe(h)))
    .observe($("#catalogo"), { childList: true });

  // Verificação de idade
  if (!localStorage.getItem(CHAVE_IDADE)) {
    abrir($("#idade"));
    $("#idade-sim").addEventListener("click", () => { localStorage.setItem(CHAVE_IDADE, "1"); fechar($("#idade")); });
    $("#idade-nao").addEventListener("click", () => { location.href = "https://www.google.com"; });
  }

  // ---------- Início ----------
  carregarLoja();
  setInterval(carregarLoja, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) carregarLoja(); });
  carregarEntrega();
  fetch("/api/catalogo")
    .then((r) => r.json())
    .then((dados) => {
      produtos = dados.produtos;
      categorias = dados.categorias;
      porId = new Map(produtos.map((p) => [String(p.id), p]));
      renderCategorias();
      atualizarFormulario();
      atualizarTudo();
    })
    .catch(() => { $("#catalogo").innerHTML = `<p class="vazio">Não foi possível carregar os produtos.</p>`; });
})();
