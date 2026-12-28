// Módulo Produtos da central: lista, edição completa (loja, preço/estoque,
// fiscal igual ao eGestor), foto e ligação com o cadastro do eGestor.
window.Produtos = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const normal = (s) => String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  // número do formulário ("1.234,56" ou "0.355") -> Number | null
  const lerNum = (v) => {
    const s = String(v ?? "").replace(/\s|R\$/g, "");
    if (!s) return null;
    const n = Number(s.includes(",") ? s.replace(/\./g, "").replace(",", ".") : s);
    return Number.isFinite(n) ? n : NaN;
  };
  const mostrarNum = (v, casas = 2) => (v === null || v === undefined || v === "" ? "" :
    Number(v).toLocaleString("pt-BR", { minimumFractionDigits: casas === 3 ? 0 : casas, maximumFractionDigits: casas }));

  async function api(caminho, opcoes = {}) {
    const r = await fetch("/api" + caminho, {
      ...opcoes,
      headers: opcoes.headers || (opcoes.body ? { "Content-Type": "application/json" } : undefined),
      credentials: "same-origin",
    });
    const corpo = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(corpo.erro || "Erro " + r.status);
    return corpo;
  }

  let lista = [];
  let opcoes = null;
  let admin = false;
  let atual = null;      // produto aberto na gaveta (null = novo)
  let sujo = false;      // há mudanças não salvas
  const form = $("#pg-form");

  // ------------------------------------------------------------- lista
  async function carregar(usuario) {
    admin = usuario && usuario.papel === "admin";
    $("#p-novo").hidden = !admin;
    $("#p-sphera").hidden = !admin;
    if (admin) api("/admin/egestor/status").then((st) => { $("#p-sincronizar").hidden = !st.configurado; if (st.sincronizando) acompanharSync(); }).catch(() => {});
    try {
      [lista, opcoes] = await Promise.all([api("/admin/produtos"), opcoes ? Promise.resolve(opcoes) : api("/admin/produtos/opcoes")]);
    } catch (e) {
      $("#p-lista").innerHTML = `<p class="nota" style="padding:14px">${esc(e.message)}</p>`;
      return;
    }
    const cat = $("#p-cat").value;
    $("#p-cat").innerHTML = `<option value="">Todas as categorias</option>`
      + opcoes.categorias.map((c) => `<option value="${c.id}">${esc(c.nome)}</option>`).join("");
    $("#p-cat").value = cat;
    render();
    if (admin) statusFotos();
  }

  const pendencias = (p) => p.alertas.filter((a) => a.nivel === "erro" || a.nivel === "atencao");

  function filtrar() {
    const termo = normal($("#p-busca").value.trim());
    const cat = $("#p-cat").value;
    const f = $("#p-filtro").value;
    return lista.filter((p) =>
      (!cat || String(p.categoria_id) === cat) &&
      (!termo || normal(`${p.nome} ${p.descricao} ${p.ean || ""} ${p.codigo_proprio || ""} ${(p.tags || []).join(" ")}`).includes(termo)) &&
      (f !== "loja" || p.ativo) && (f !== "fora" || !p.ativo) &&
      (f !== "esgotado" || p.esgotado_agora) &&
      (f !== "promo" || (p.preco_promocional != null && p.preco_promocional < p.preco)) &&
      (f !== "fiscal" || pendencias(p).length) &&
      (f !== "semfoto" || !p.imagem) &&
      (f !== "semegestor" || !p.egestor_codigo));
  }

  function linha(p) {
    const promo = p.preco_promocional != null && p.preco_promocional < p.preco;
    const pend = pendencias(p);
    const temErro = p.alertas.some((a) => a.nivel === "erro");
    const chips = [
      p.categoria ? `<span>${esc(p.categoria)}</span>` : "",
      p.esgotado_agora ? `<span class="chip chip-erro">Esgotado</span>` : "",
      promo ? `<span class="chip chip-promo">Promoção</span>` : "",
      pend.length ? `<span class="chip ${temErro ? "chip-erro" : "chip-alerta"}" title="${esc(pend.map((a) => a.texto).join(" · "))}">Fiscal: ${pend.length} pendência${pend.length > 1 ? "s" : ""}</span>` : `<span class="chip chip-ok">Fiscal ok</span>`,
      p.egestor_codigo ? `<span class="chip" title="${esc(p.egestor_descricao || "")}">eGestor #${p.egestor_codigo}</span>` : "",
      p.controlar_estoque ? `<span>Estoque: ${mostrarNum(p.estoque, 3) || "0"}</span>` : "",
    ].filter(Boolean).join("");
    return `<div class="prod-linha${p.ativo ? "" : " fora"}" data-id="${p.id}" tabindex="0">
      <label class="prod-sw" title="Mostrar na loja"><input type="checkbox" data-ativo ${p.ativo ? "checked" : ""}${admin ? "" : " disabled"} aria-label="Mostrar ${esc(p.nome)} na loja"></label>
      ${p.imagem ? `<img src="${esc(p.imagem)}" alt="" loading="lazy">` : `<div class="prod-sem-foto">🍾</div>`}
      <div><div class="prod-nome">${esc(p.nome)}${p.descricao ? ` <small>${esc(p.descricao)}</small>` : ""}</div><div class="prod-meta">${chips}</div></div>
      <div class="prod-preco">${promo ? `<s>${brl(p.preco)}</s>${brl(p.preco_promocional)}` : brl(p.preco)}</div>
    </div>`;
  }

  function render() {
    const l = filtrar();
    $("#p-lista").innerHTML = l.map(linha).join("") || `<p class="nota" style="padding:14px">Nenhum produto com esse filtro.</p>`;
    const pend = lista.filter((p) => pendencias(p).length).length;
    $("#p-contagem").textContent = `${l.length} de ${lista.length} produtos · ${pend} com pendência fiscal`;
  }

  $("#p-busca").addEventListener("input", render);
  $("#p-cat").addEventListener("change", render);
  $("#p-filtro").addEventListener("change", render);
  $("#p-novo").addEventListener("click", () => abrir(null));

  // Sincronizar com o eGestor daqui mesmo (traz produtos, grupos tributários e estoque)
  const botaoSync = $("#p-sincronizar");
  const rotuloSync = () => [...botaoSync.childNodes].find((n) => n.nodeType === 3 && n.textContent.trim());
  function estadoSync(rodando, texto) {
    botaoSync.setAttribute("aria-busy", String(rodando));
    botaoSync.disabled = rodando;
    const t = rotuloSync();
    if (t) t.textContent = texto;
  }
  let vigiaSync = null;
  async function acompanharSync() {
    estadoSync(true, "Sincronizando...");
    clearTimeout(vigiaSync);
    try {
      const st = await api("/admin/egestor/status");
      if (st.sincronizando) { vigiaSync = setTimeout(acompanharSync, 3000); return; }
      const ok = st.ultima && st.ultima.ok;
      opcoes = await api("/admin/produtos/opcoes");
      lista = await api("/admin/produtos");
      render();
      estadoSync(false, ok ? "Sincronizado ✓" : "Falhou: tentar de novo");
      botaoSync.title = st.ultima ? st.ultima.mensagem : "";
      if (!ok && st.ultima) alert("A sincronização com o eGestor falhou: " + st.ultima.mensagem);
      setTimeout(() => { if (!botaoSync.disabled) estadoSync(false, "Sincronizar com o eGestor"); }, 4000);
    } catch (e) {
      estadoSync(false, "Sincronizar com o eGestor");
      alert(e.message);
    }
  }
  botaoSync.addEventListener("click", async () => {
    estadoSync(true, "Sincronizando...");
    try {
      await api("/admin/egestor/sincronizar", { method: "POST" });
      vigiaSync = setTimeout(acompanharSync, 1500);
    } catch (e) {
      estadoSync(false, "Sincronizar com o eGestor");
      alert(e.message);
    }
  });

  $("#p-lista").addEventListener("change", async (ev) => {
    const el = ev.target.closest("[data-ativo]");
    if (!el) return;
    const id = Number(el.closest("[data-id]").dataset.id);
    try {
      const p = await api("/admin/produtos/" + id, { method: "PATCH", body: JSON.stringify({ ativo: el.checked }) });
      trocar(p);
    } catch (e) { el.checked = !el.checked; alert(e.message); }
  });
  $("#p-lista").addEventListener("click", (ev) => {
    if (ev.target.closest(".prod-sw")) return;
    const l = ev.target.closest("[data-id]");
    if (l) abrir(lista.find((p) => String(p.id) === l.dataset.id));
  });
  $("#p-lista").addEventListener("keydown", (ev) => {
    if (ev.key !== "Enter" || ev.target.closest(".prod-sw")) return;
    const l = ev.target.closest("[data-id]");
    if (l) abrir(lista.find((p) => String(p.id) === l.dataset.id));
  });

  function trocar(p) {
    const i = lista.findIndex((x) => x.id === p.id);
    if (i >= 0) lista[i] = p; else lista.push(p);
    render();
  }

  // Fotos que ainda estão no Delivery VIP
  let vigiaFotos = null;
  async function statusFotos() {
    try {
      const s = await api("/admin/produtos/imagens");
      const box = $("#p-fotos");
      const imp = s.importacao;
      if (imp && imp.rodando) {
        box.hidden = false;
        box.innerHTML = `Trazendo as fotos para o nosso servidor... ${imp.feitas + imp.falhas} de ${imp.total}`;
        clearTimeout(vigiaFotos);
        vigiaFotos = setTimeout(statusFotos, 3000);
        return;
      }
      if (imp && !imp.rodando && imp.total) {
        // terminou agora: recarrega a lista para mostrar os novos endereços
        if (box.dataset.rodando) { delete box.dataset.rodando; lista = await api("/admin/produtos"); render(); }
      }
      box.hidden = !s.externas;
      box.innerHTML = s.externas
        ? `<strong>${s.externas} fotos ainda estão no servidor do Delivery VIP</strong> e somem quando o contrato acabar.
           <button type="button" class="botao-aviso" id="p-fotos-importar">Trazer as fotos para o nosso servidor</button>
           ${imp && imp.falhas ? `<br><small>${imp.falhas} não vieram na última tentativa.</small>` : ""}`
        : "";
    } catch { /* sem permissão ou fora do ar: não mostra */ }
  }
  $("#p-fotos").addEventListener("click", async (ev) => {
    if (!ev.target.closest("#p-fotos-importar")) return;
    ev.target.disabled = true;
    try {
      await api("/admin/produtos/imagens/importar", { method: "POST" });
      $("#p-fotos").dataset.rodando = "1";
      statusFotos();
    } catch (e) { alert(e.message); ev.target.disabled = false; }
  });

  // ------------------------------------------------------------- gaveta
  function opcoesFormulario() {
    form.categoria_id.innerHTML = `<option value="">Escolha a categoria</option>`
      + opcoes.categorias.map((c) => `<option value="${c.id}">${esc(c.nome)}${c.ativa ? "" : " (oculta)"}</option>`).join("")
      + (admin ? `<option value="nova">+ Nova categoria</option>` : "");
    form.origem.innerHTML = `<option value="">Não informada</option>` + opcoes.origens.map((o) => `<option value="${o.valor}">${esc(o.texto)}</option>`).join("");
    $("#pg-unidades").innerHTML = opcoes.unidades.map((u) => `<option value="${esc(u)}">`).join("");
  }
  function opcoesGrupo(valor) {
    const grupos = opcoes.grupos;
    const conhecido = valor == null || valor === "" || grupos.some((g) => String(g.codigo) === String(valor));
    form.grupo_tributos.innerHTML = `<option value="">${grupos.length ? "Escolha o grupo" : "Sincronize o eGestor para listar os grupos"}</option>`
      + grupos.map((g) => `<option value="${g.codigo}">${g.codigo} – ${esc(g.descricao)}</option>`).join("")
      + (conhecido ? "" : `<option value="${esc(valor)}">${esc(valor)} – (não encontrado no eGestor)</option>`);
    form.grupo_tributos.value = valor == null ? "" : String(valor);
  }

  // Perfil tributário: automático (pela regra de NCM e nome) ou escolhido à mão
  function opcoesPerfil(d) {
    const perfis = opcoes.perfis || [];
    const auto = perfis.find((t) => t.id === d.perfil_id && !d.perfil_manual);
    form.perfil_id.innerHTML = `<option value="">Automático${auto ? `: ${esc(auto.codigo)} – ${esc(auto.nome)}` : " (pela regra de NCM e nome)"}</option>`
      + perfis.map((t) => `<option value="${t.id}">${esc(t.codigo)} – ${esc(t.nome)}</option>`).join("");
    form.perfil_id.value = d.perfil_manual && d.perfil_id ? String(d.perfil_id) : "";
    mostrarPerfil(d);
  }
  function mostrarPerfil(d) {
    const perfis = opcoes.perfis || [];
    const id = form.perfil_id.value ? Number(form.perfil_id.value) : d && d.perfil_id;
    const t = perfis.find((x) => x.id === id);
    const motivo = !form.perfil_id.value && d && d.perfil_motivo ? `Regra: ${esc(d.perfil_motivo)}. ` : "";
    $("#pg-perfil").innerHTML = !t ? "Salve o produto para o sistema escolher o perfil."
      : !t.mercadoria ? `${motivo}Não é mercadoria: não entra na NFC-e.`
      : `${motivo}CFOP <strong>${esc(t.cfop)}</strong> · CSOSN <strong>${esc(t.csosn)}</strong> · PIS/COFINS <strong>${esc(t.cst_pis)}</strong>${t.cst_cofins !== t.cst_pis ? "/" + esc(t.cst_cofins) : ""} · ${t.tem_st ? "<strong>com ICMS-ST</strong>" : "sem ST"}${t.exige_cest ? " · CEST obrigatório" : ""}`
        + (t.egestor_grupo != null ? ` · grupo eGestor ${t.egestor_grupo}` : " · <em>perfil ainda sem grupo no eGestor</em>");
  }
  form.addEventListener("change", (ev) => { if (ev.target.name === "perfil_id") mostrarPerfil(atual); });

  const CAMPOS_TEXTO = ["nome", "descricao", "codigo_proprio", "ean", "ncm", "cest", "unidade", "excecao_ipi", "beneficio_fiscal", "anotacoes_nfe", "anotacoes_internas"];
  const CAMPOS_NUM = { preco: 2, preco_promocional: 2, preco_custo: 2, estoque: 3, estoque_minimo: 3, peso_bruto: 3, peso_liquido: 3, qtd_maxima: 0 };
  const CAMPOS_BOOL = ["ativo", "esgotado", "gelada", "controlar_estoque"];

  async function abrir(p, aba = "loja") {
    if (!opcoes) opcoes = await api("/admin/produtos/opcoes");
    atual = p ? await api("/admin/produtos/" + p.id).catch(() => p) : null;
    opcoesFormulario();
    form.reset();
    const d = atual || { ativo: true, unidade: "UN", origem: "0", categoria_id: $("#p-cat").value || "" };
    for (const k of CAMPOS_TEXTO) form[k].value = d[k] ?? "";
    for (const [k, casas] of Object.entries(CAMPOS_NUM)) form[k].value = casas ? mostrarNum(d[k], casas) : (d[k] ?? "");
    for (const k of CAMPOS_BOOL) form[k].checked = Boolean(d[k]);
    form.categoria_id.value = d.categoria_id ? String(d.categoria_id) : "";
    form.origem.value = d.origem ?? "";
    form.tags.value = (d.tags || []).join(", ");
    opcoesGrupo(d.grupo_tributos);
    opcoesPerfil(d);
    $("#pg-nova-cat").hidden = true;
    $("#pg-titulo").textContent = atual ? "Editando produto" : "Novo produto";
    $("#pg-erro").hidden = true;
    form.querySelectorAll(".campo-erro").forEach((l) => l.classList.remove("campo-erro"));
    form.querySelectorAll("input, select, textarea").forEach((el) => { el.disabled = !admin; });
    $("#pg-rodape").hidden = !admin;
    mostrarFoto();
    mostrarEgestor();
    mostrarAlertas();
    calcular();
    trocarAba(aba);
    sujo = false;
    $("#pg-fundo").hidden = false;
    $("#pg").hidden = false;
    document.body.style.overflow = "hidden";
    setTimeout(() => (admin ? form.nome : $("#pg-fechar")).focus(), 50);
  }

  function fechar(forcar) {
    if (!forcar && sujo && !confirm("Fechar sem salvar as alterações?")) return;
    aoSalvar = null;
    $("#pg").hidden = true;
    $("#pg-fundo").hidden = true;
    document.body.style.overflow = "";
    atual = null;
  }
  $("#pg-fechar").addEventListener("click", () => fechar());
  $("#pg-fundo").addEventListener("click", () => fechar());
  document.addEventListener("keydown", (ev) => { if (ev.key === "Escape" && !$("#pg").hidden) fechar(); });

  function trocarAba(nome) {
    document.querySelectorAll("[data-pg-aba]").forEach((b) => b.classList.toggle("ativa", b.dataset.pgAba === nome));
    document.querySelectorAll("[data-pg-painel]").forEach((p) => { p.hidden = p.dataset.pgPainel !== nome; });
  }
  document.querySelector(".gaveta-abas").addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-pg-aba]");
    if (b) trocarAba(b.dataset.pgAba);
  });

  form.addEventListener("input", () => { sujo = true; calcular(); });
  form.addEventListener("change", (ev) => {
    sujo = true;
    if (ev.target === form.categoria_id) {
      const nova = form.categoria_id.value === "nova";
      $("#pg-nova-cat").hidden = !nova;
      if (nova) form.nova_categoria.focus();
    }
    calcular();
  });

  // Lucro e margem, conforme o preço que a loja cobra
  function calcular() {
    const preco = lerNum(form.preco.value), promo = lerNum(form.preco_promocional.value), custo = lerNum(form.preco_custo.value);
    const venda = promo && promo > 0 && preco && promo < preco ? promo : preco;
    const partes = [];
    if (promo && preco && promo < preco) partes.push(`Na loja: <s>${brl(preco)}</s> <strong>${brl(promo)}</strong> (${Math.round((1 - promo / preco) * 100)}% off)`);
    if (venda && custo) {
      const lucro = venda - custo;
      partes.push(`Lucro por unidade: <strong>${brl(lucro)}</strong> · margem <strong>${((lucro / venda) * 100).toFixed(1).replace(".", ",")}%</strong> · markup ${((lucro / custo) * 100).toFixed(1).replace(".", ",")}%`);
    }
    $("#pg-calc").innerHTML = partes.join("<br>");
    $("#pg-calc").hidden = !partes.length;
    $("#pg-estoque").hidden = !form.controlar_estoque.checked;
  }

  function mostrarAlertas() {
    const al = atual ? atual.alertas : [];
    const pend = al.filter((a) => a.nivel === "erro" || a.nivel === "atencao").length;
    $("#pg-pend").hidden = !pend;
    $("#pg-pend").textContent = pend;
    $("#pg-alertas").innerHTML = !atual
      ? `<li class="al-info">Os avisos fiscais aparecem depois de salvar.</li>`
      : (al.length ? al.map((a) => `<li class="al-${a.nivel}">${a.nivel === "erro" ? "✖" : a.nivel === "atencao" ? "⚠" : "ℹ"} ${esc(a.texto)}</li>`).join("")
        : `<li class="al-ok">✔ Dados fiscais completos para a nota.</li>`)
        + `<li class="al-info">A decisão final sobre tributação (NCM, CEST, grupo) é do contador.</li>`;
  }

  // ------------------------------------------------------------- foto
  function mostrarFoto() {
    const img = atual && atual.imagem;
    $("#pg-foto-img").innerHTML = img ? `<img src="${esc(img)}" alt="">` : "🍾";
    $("#pg-foto-remover").hidden = !img || !admin;
    $("#pg-foto-trocar").hidden = !admin || !atual;
    $("#pg-foto-nota").textContent = !atual ? "Salve o produto para colocar a foto."
      : /^https?:/.test(img || "") ? "Esta foto ainda está no servidor do Delivery VIP." : "JPG, PNG ou WebP. A central reduz a foto antes de enviar.";
  }

  // Reduz para no máximo 800 px e converte para WebP (ou JPEG)
  async function reduzir(arquivo) {
    const bmp = await createImageBitmap(arquivo);
    const escala = Math.min(1, 800 / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * escala);
    canvas.height = Math.round(bmp.height * escala);
    const ctx = canvas.getContext("2d");
    ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    let blob = await new Promise((ok) => canvas.toBlob(ok, "image/webp", 0.85));
    if (!blob || blob.type !== "image/webp") {
      const c2 = document.createElement("canvas");
      c2.width = canvas.width; c2.height = canvas.height;
      const x = c2.getContext("2d");
      x.fillStyle = "#fff"; x.fillRect(0, 0, c2.width, c2.height); x.drawImage(canvas, 0, 0);
      blob = await new Promise((ok) => c2.toBlob(ok, "image/jpeg", 0.85));
    }
    return blob;
  }

  $("#pg-foto-arquivo").addEventListener("change", async (ev) => {
    const arq = ev.target.files[0];
    ev.target.value = "";
    if (!arq || !atual) return;
    $("#pg-foto-nota").textContent = "Enviando...";
    try {
      const blob = await reduzir(arq);
      const r = await api(`/admin/produtos/${atual.id}/imagem`, { method: "PUT", body: blob, headers: { "Content-Type": blob.type } });
      atual.imagem = r.imagem;
      trocar({ ...lista.find((p) => p.id === atual.id), imagem: r.imagem });
      mostrarFoto();
    } catch (e) {
      $("#pg-foto-nota").textContent = e.message || "Não deu para usar essa foto.";
    }
  });
  $("#pg-foto-remover").addEventListener("click", async () => {
    if (!atual || !confirm("Remover a foto deste produto?")) return;
    try {
      await api(`/admin/produtos/${atual.id}/imagem`, { method: "DELETE" });
      atual.imagem = "";
      trocar({ ...lista.find((p) => p.id === atual.id), imagem: "" });
      mostrarFoto();
    } catch (e) { alert(e.message); }
  });

  // ------------------------------------------------------------- eGestor
  let egCodigo = null; // ligação escolhida no formulário
  function mostrarEgestor(desc) {
    egCodigo = atual ? atual.egestor_codigo : null;
    desenharEgestor(desc ?? (atual && atual.egestor_descricao));
  }
  function desenharEgestor(desc) {
    const box = $("#pg-egestor");
    if (egCodigo) {
      box.innerHTML = `<div><strong>Ligado ao eGestor:</strong> #${egCodigo} – ${esc(desc || "produto não encontrado na última sincronização")}</div>
        ${admin ? `<div class="linha"><button type="button" class="botao-eg" data-eg="copiar" data-ico-egestor>Copiar dados fiscais do eGestor</button><button type="button" data-eg="desligar">Desligar</button></div>` : ""}
        <p class="nota" id="pg-eg-nota" hidden></p>`;
      window.aplicarIcoEgestor(box);
    } else {
      box.innerHTML = `<div><strong>Sem ligação com o eGestor.</strong> Ligue ao produto do eGestor para copiar os dados fiscais e, se quiser, receber o estoque.</div>
        ${admin ? `<div class="linha"><input type="search" id="pg-eg-busca" placeholder="Buscar no eGestor por nome, código de barras ou código"></div><ul class="pg-eg-res" id="pg-eg-res" hidden></ul>` : ""}`;
    }
  }
  let buscaTempo = null;
  $("#pg-egestor").addEventListener("input", (ev) => {
    if (ev.target.id !== "pg-eg-busca") return;
    clearTimeout(buscaTempo);
    buscaTempo = setTimeout(async () => {
      const termo = ev.target.value.trim();
      const ul = $("#pg-eg-res");
      if (!termo) { ul.hidden = true; return; }
      try {
        const r = await api("/admin/produtos/egestor?busca=" + encodeURIComponent(termo));
        ul.hidden = false;
        ul.innerHTML = r.length ? r.map((e) => {
          const usado = e.ligado_a && (!atual || e.ligado_a !== atual.nome);
          return `<li data-cod="${e.codigo}" data-desc="${esc(e.descricao)}" class="${usado ? "usado" : ""}">
            <span>#${e.codigo} – ${esc(e.descricao)}${e.ean ? ` <small>EAN ${esc(e.ean)}</small>` : ""}${usado ? ` <small>(já ligado a ${esc(e.ligado_a)})</small>` : ""}</span>
            <small>${e.preco != null ? brl(e.preco) : ""}</small></li>`;
        }).join("") : `<li><small>Nada encontrado. Se o produto é novo no eGestor, sincronize em Configurações → Integração eGestor.</small></li>`;
      } catch (e) { ul.hidden = false; ul.innerHTML = `<li><small>${esc(e.message)}</small></li>`; }
    }, 300);
  });
  $("#pg-egestor").addEventListener("click", async (ev) => {
    const li = ev.target.closest("li[data-cod]");
    if (li && !li.classList.contains("usado")) {
      egCodigo = Number(li.dataset.cod);
      sujo = true;
      desenharEgestor(li.dataset.desc);
      await copiarEgestor(true);
      return;
    }
    const b = ev.target.closest("[data-eg]");
    if (!b) return;
    if (b.dataset.eg === "desligar") { egCodigo = null; sujo = true; desenharEgestor(); }
    if (b.dataset.eg === "copiar") await copiarEgestor(false);
  });

  // Preenche o formulário com o cadastro do eGestor (o usuário revisa e salva)
  async function copiarEgestor(perguntar) {
    if (!egCodigo) return;
    if (perguntar && !confirm("Copiar os dados fiscais do eGestor para este produto? (você revisa antes de salvar)")) return;
    const botao = document.querySelector('[data-eg="copiar"]');
    if (botao) botao.setAttribute("aria-busy", "true");
    try {
      const d = await api("/admin/produtos/egestor/" + egCodigo);
      const mudou = [];
      const por = (campo, valor, rotulo) => {
        const v = valor === null || valor === undefined ? "" : String(valor);
        if (v === "" || form[campo].value === v) return;
        form[campo].value = v;
        mudou.push(rotulo);
      };
      por("codigo_proprio", d.codigo_proprio, "código próprio");
      por("ean", d.ean, "código de barras");
      por("ncm", d.ncm, "NCM");
      por("cest", d.cest, "CEST");
      por("origem", d.origem, "origem");
      por("unidade", d.unidade, "unidade");
      por("excecao_ipi", d.excecao_ipi, "exceção TIPI");
      por("beneficio_fiscal", d.beneficio_fiscal, "benefício fiscal");
      if (d.grupo_tributos !== "" && form.grupo_tributos.value !== String(d.grupo_tributos)) { opcoesGrupo(d.grupo_tributos); mudou.push("grupo tributário"); }
      por("peso_bruto", d.peso_bruto === "" ? "" : mostrarNum(d.peso_bruto, 3), "peso bruto");
      por("peso_liquido", d.peso_liquido === "" ? "" : mostrarNum(d.peso_liquido, 3), "peso líquido");
      por("anotacoes_nfe", d.anotacoes_nfe, "informações da nota");
      por("preco_custo", d.preco_custo === "" ? "" : mostrarNum(d.preco_custo), "preço de custo");
      sujo = sujo || mudou.length > 0;
      calcular();
      const n = $("#pg-eg-nota");
      if (n) {
        const precoEg = Number(d.preco_venda);
        const difPreco = precoEg && Math.abs(precoEg - (lerNum(form.preco.value) || 0)) >= 0.01
          ? ` O preço de venda no eGestor é ${brl(precoEg)} (o da loja não foi mudado).` : "";
        n.hidden = false;
        n.textContent = (mudou.length ? `Copiado: ${mudou.join(", ")}. Confira e clique em Salvar.` : "Os dados já estão iguais aos do eGestor.") + difPreco;
      }
    } catch (e) { alert(e.message); } finally { if (botao) botao.removeAttribute("aria-busy"); }
  }

  // ------------------------------------------------------------- salvar
  function dadosFormulario() {
    const b = {};
    for (const k of CAMPOS_TEXTO) b[k] = form[k].value;
    for (const k of CAMPOS_BOOL) b[k] = form[k].checked;
    for (const k of Object.keys(CAMPOS_NUM)) {
      const n = lerNum(form[k].value);
      if (Number.isNaN(n)) throw Object.assign(new Error("Número inválido."), { campo: k });
      b[k] = n;
    }
    if (form.categoria_id.value === "nova") b.nova_categoria = form.nova_categoria.value;
    else b.categoria_id = form.categoria_id.value;
    b.origem = form.origem.value;
    b.grupo_tributos = form.grupo_tributos.value;
    b.tags = form.tags.value;
    b.egestor_codigo = egCodigo;
    return b;
  }

  // Leva o usuário até o campo citado no erro
  const CAMPO_DO_ERRO = [[/nome/i, "nome"], [/categoria/i, "categoria_id"], [/promocional/i, "preco_promocional"], [/custo/i, "preco_custo"],
    [/preço/i, "preco"], [/barras|EAN/i, "ean"], [/NCM/, "ncm"], [/CEST/, "cest"], [/origem/i, "origem"], [/TIPI/i, "excecao_ipi"],
    [/benefício/i, "beneficio_fiscal"], [/peso bruto/i, "peso_bruto"], [/peso líquido/i, "peso_liquido"], [/estoque mínimo/i, "estoque_minimo"],
    [/estoque/i, "estoque"], [/limite/i, "qtd_maxima"], [/busca/i, "tags"], [/unidade/i, "unidade"], [/grupo/i, "grupo_tributos"]];
  function apontarErro(msg, campo) {
    campo = campo || (CAMPO_DO_ERRO.find(([re]) => re.test(msg)) || [])[1];
    form.querySelectorAll(".campo-erro").forEach((l) => l.classList.remove("campo-erro"));
    $("#pg-erro").textContent = msg;
    $("#pg-erro").hidden = false;
    if (!campo || !form[campo]) return;
    const painel = form[campo].closest("[data-pg-painel]");
    if (painel) trocarAba(painel.dataset.pgPainel);
    form[campo].closest("label").classList.add("campo-erro");
    form[campo].focus();
  }

  async function salvar(fecharDepois) {
    $("#pg-erro").hidden = true;
    let b;
    try { b = dadosFormulario(); } catch (e) { apontarErro("Confira este número.", e.campo); return; }
    const botoes = [$("#pg-salvar"), $("#pg-salvar-fechar")];
    botoes.forEach((x) => { x.disabled = true; });
    try {
      const p = atual
        ? await api("/admin/produtos/" + atual.id, { method: "PATCH", body: JSON.stringify(b) })
        : await api("/admin/produtos", { method: "POST", body: JSON.stringify(b) });
      const eraNovo = !atual;
      if (b.nova_categoria) opcoes = await api("/admin/produtos/opcoes");
      let salvo = p;
      const perfil = form.perfil_id.value;
      const perfilAntes = atual && atual.perfil_manual ? String(atual.perfil_id) : "";
      if (perfil !== perfilAntes || (!atual && perfil)) {
        salvo = await api(`/admin/produtos/${p.id}/perfil`, { method: "PUT", body: JSON.stringify({ perfil_id: perfil || null }) });
      }
      trocar(salvo);
      if (aoSalvar) aoSalvar(salvo);
      sujo = false;
      if (fecharDepois) { fechar(true); return; }
      const aba = (document.querySelector("[data-pg-aba].ativa") || {}).dataset?.pgAba || "loja";
      await abrir(salvo, aba);
      if (eraNovo) $("#pg-foto-nota").textContent = "Produto criado. Agora você já pode colocar a foto.";
      $("#pg-salvar").textContent = "Salvo ✓";
      setTimeout(() => { $("#pg-salvar").textContent = "Salvar"; }, 1800);
    } catch (e) {
      apontarErro(e.message);
    } finally {
      botoes.forEach((x) => { x.disabled = false; });
    }
  }
  $("#pg-salvar").addEventListener("click", () => salvar(false));
  $("#pg-salvar-fechar").addEventListener("click", () => salvar(true));
  form.addEventListener("submit", (ev) => { ev.preventDefault(); salvar(false); });

  // Aberta por outra tela (ex.: perfis tributários): avisa quem abriu ao salvar
  let aoSalvar = null;
  async function abrirFicha(p, aba, depois, ehAdmin) {
    if (ehAdmin !== undefined) admin = ehAdmin;
    aoSalvar = depois || null;
    opcoes = null; // perfis podem ter mudado na outra tela
    await abrir(p, aba);
  }

  return { carregar, abrirFicha };
})();
