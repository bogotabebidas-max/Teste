// Perfis tributários: cada perfil (CFOP, CSOSN, PIS/COFINS, ST, CEST) vira um
// grupo de tributação no eGestor. Os produtos recebem o perfil pela regra de
// NCM e nome; aqui se ajusta o perfil, liga ao grupo do eGestor e audita.
window.Fiscal = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const normal = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();

  async function api(caminho, opcoes = {}) {
    const r = await fetch("/api" + caminho, {
      ...opcoes,
      headers: opcoes.body ? { "Content-Type": "application/json" } : undefined,
      credentials: "same-origin",
    });
    const corpo = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(corpo.erro || "Erro " + r.status);
    return corpo;
  }

  let dados = null;
  let produtos = [];
  let admin = false;
  let aberto = null;      // perfil com a lista de produtos aberta
  let editando = null;    // perfil em edição
  let filtro = "todos";
  let ncm = null;          // sugestões de correção de NCM
  let ncmAberto = false;
  const ncmMarcado = new Map(); // id -> true/false (o que o usuário mudou)
  const ncmValor = new Map();   // id -> NCM digitado

  async function carregar(usuario) {
    admin = usuario && usuario.papel === "admin";
    $("#fi-lista").innerHTML = `<p class="nota">Carregando…</p>`;
    try {
      [dados, produtos, ncm] = await Promise.all([api("/admin/fiscal/perfis"), api("/admin/produtos"), api("/admin/fiscal/ncm")]);
    } catch (e) {
      $("#fi-lista").innerHTML = `<p class="erro">${esc(e.message)}</p>`;
      return;
    }
    $("#fi-reaplicar").hidden = !admin;
    render();
  }

  const pendencias = (p) => p.alertas.filter((a) => a.nivel === "erro" || a.nivel === "atencao");
  const comErro = (p) => p.alertas.some((a) => a.nivel === "erro");

  function resumo() {
    const comPend = produtos.filter(comErro);
    const semOrigem = produtos.filter((p) => p.alertas.some((a) => a.campo === "origem"));
    const ncm = produtos.filter((p) => p.alertas.some((a) => a.campo === "ncm" && a.nivel === "erro"));
    const cest = produtos.filter((p) => p.alertas.some((a) => a.campo === "cest" && a.nivel === "erro"));
    const semGrupo = dados.perfis.filter((t) => t.mercadoria && t.egestor_grupo == null && t.produtos);
    $("#fi-resumo").innerHTML = `
      <div class="fi-num"><strong>${produtos.length}</strong><span>produtos</span></div>
      <div class="fi-num${comPend.length ? " fi-ruim" : ""}"><strong>${comPend.length}</strong><span>com erro que impede a nota certa</span></div>
      <div class="fi-num${ncm.length ? " fi-ruim" : ""}"><strong>${ncm.length}</strong><span>NCM errado ou faltando</span></div>
      <div class="fi-num${cest.length ? " fi-ruim" : ""}"><strong>${cest.length}</strong><span>com ST e sem CEST</span></div>
      <div class="fi-num${semGrupo.length ? " fi-alerta" : ""}"><strong>${semGrupo.length}</strong><span>perfis sem grupo no eGestor</span></div>
      <div class="fi-num${semOrigem.length ? " fi-alerta" : ""}"><strong>${semOrigem.length}</strong><span>sem origem da mercadoria</span></div>`;
  }

  function chipsPerfil(t) {
    if (!t.mercadoria) return `<span class="chip">Fora da NFC-e</span>`;
    return [
      `<span class="chip">CFOP ${esc(t.cfop || "—")}</span>`,
      `<span class="chip">CSOSN ${esc(t.csosn || "—")}</span>`,
      `<span class="chip">PIS/COFINS ${esc(t.cst_pis || "—")}${t.cst_cofins && t.cst_cofins !== t.cst_pis ? "/" + esc(t.cst_cofins) : ""}</span>`,
      t.tem_st ? `<span class="chip chip-promo">ICMS-ST</span>` : `<span class="chip">Sem ST</span>`,
      t.exige_cest ? `<span class="chip">CEST obrigatório</span>` : "",
      t.egestor_grupo != null
        ? `<span class="chip chip-ok" title="${esc(t.egestor_descricao || "")}">eGestor grupo ${t.egestor_grupo}${t.egestor_descricao ? "" : " (não encontrado)"}</span>`
        : `<span class="chip chip-alerta">Sem grupo no eGestor</span>`,
    ].join("");
  }

  function formPerfil(t) {
    const g = dados.gruposEgestor;
    const opcoesGrupo = `<option value="">Ainda não criado</option>` + g.map((x) => `<option value="${x.codigo}"${x.codigo === t.egestor_grupo ? " selected" : ""}>${x.codigo} – ${esc(x.descricao)}</option>`).join("")
      + (t.egestor_grupo != null && !g.some((x) => x.codigo === t.egestor_grupo) ? `<option value="${t.egestor_grupo}" selected>${t.egestor_grupo} – (não encontrado)</option>` : "");
    return `<form class="fi-form" data-perfil="${t.id}">
      <label class="fi-larga">Nome<input name="nome" maxlength="80" value="${esc(t.nome)}"></label>
      <label>CFOP<input name="cfop" inputmode="numeric" maxlength="4" value="${esc(t.cfop)}"></label>
      <label>CSOSN<select name="csosn"><option value="">—</option>${dados.csosns.map((c) => `<option${c === t.csosn ? " selected" : ""}>${c}</option>`).join("")}</select></label>
      <label>CST PIS<input name="cst_pis" inputmode="numeric" maxlength="2" value="${esc(t.cst_pis)}"></label>
      <label>CST COFINS<input name="cst_cofins" inputmode="numeric" maxlength="2" value="${esc(t.cst_cofins)}"></label>
      <label class="fi-check"><input type="checkbox" name="tem_st"${t.tem_st ? " checked" : ""}> Tem ICMS-ST</label>
      <label class="fi-check"><input type="checkbox" name="exige_cest"${t.exige_cest ? " checked" : ""}> CEST obrigatório</label>
      <label class="fi-check"><input type="checkbox" name="mercadoria"${t.mercadoria ? " checked" : ""}> Entra na NFC-e</label>
      <label class="fi-larga">Grupo de tributação no eGestor<select name="egestor_grupo">${opcoesGrupo}</select>
        <small>O contador cria o grupo no eGestor com estes dados; depois de sincronizar, escolha-o aqui.</small></label>
      <label class="fi-larga">Observação<textarea name="observacao" rows="2" maxlength="500">${esc(t.observacao)}</textarea></label>
      <label class="fi-larga">A confirmar com o contador<textarea name="a_confirmar" rows="2" maxlength="500">${esc(t.a_confirmar)}</textarea></label>
      <p class="erro fi-erro" hidden></p>
      <div class="fi-form-botoes"><button type="submit" class="prod-novo">Salvar perfil</button><button type="button" class="botao-sphera" data-cancelar>Cancelar</button></div>
    </form>`;
  }

  function linhaProduto(p) {
    const pend = pendencias(p);
    const opcoes = `<option value="">Automático (regra)</option>` + dados.perfis.map((t) => `<option value="${t.id}"${p.perfil_manual && p.perfil_id === t.id ? " selected" : ""}>${esc(t.codigo)} – ${esc(t.nome)}</option>`).join("");
    return `<div class="fi-prod${comErro(p) ? " fi-prod-erro" : pend.length ? " fi-prod-alerta" : ""}" data-id="${p.id}">
      <div><div class="fi-prod-nome">${esc(p.nome)}</div>
        <div class="fi-prod-meta">NCM ${esc(p.ncm || "—")} · CEST ${esc(p.cest || "—")} · ${esc(p.perfil_motivo || "")}${p.perfil_manual ? " (manual)" : ""}</div>
        ${pend.length ? `<ul class="fi-avisos">${pend.map((a) => `<li class="al-${a.nivel}">${a.nivel === "erro" ? "✖" : "⚠"} ${esc(a.texto)}</li>`).join("")}</ul>` : ""}</div>
      <div class="fi-prod-acoes">
        ${admin ? `<label class="fi-troca">Perfil<select data-trocar>${opcoes}</select></label>` : ""}
        <button type="button" class="botao-sphera" data-editar-produto>Abrir cadastro</button>
      </div>
    </div>`;
  }

  function filtrados(t) {
    const q = normal($("#fi-busca").value).trim();
    return produtos.filter((p) => p.perfil_id === t.id
      && (filtro === "todos" || (filtro === "pendentes" && comErro(p)) || (filtro === "manuais" && p.perfil_manual))
      && (!q || normal(`${p.nome} ${p.ncm || ""} ${p.ean || ""}`).includes(q)));
  }

  const fmtNcm = (d) => (d && /^\d{8}$/.test(d) ? `${d.slice(0, 4)}.${d.slice(4, 6)}.${d.slice(6)}` : d || "—");

  function renderNcm() {
    const caixa = $("#fi-ncm");
    const total = ncm ? ncm.sugestoes.length + ncm.semSugestao.length : 0;
    caixa.hidden = !ncm || (!total && !ncm.historico.length);
    if (caixa.hidden) return;
    const marcado = (i) => (ncmMarcado.has(i.id) ? ncmMarcado.get(i.id) : i.certeza === "alta");
    const sel = ncm.sugestoes.filter(marcado).length + ncm.semSugestao.filter((i) => ncmMarcado.get(i.id)).length;
    const cabeca = `<div class="fi-ncm-cabeca"><h3>Corrigir NCM</h3>
      <p class="nota">${total ? `${ncm.sugestoes.length} produto${ncm.sugestoes.length === 1 ? "" : "s"} com sugestão e ${ncm.semSugestao.length} para preencher à mão.` : "Nenhum NCM pendente."} Ao corrigir, o perfil tributário é recalculado.</p>
      <button type="button" class="botao-sphera" data-ncm-abrir>${ncmAberto ? "Esconder" : "Revisar e corrigir"}</button></div>`;
    if (!ncmAberto) { caixa.innerHTML = cabeca; return; }
    const item = (i, sugestao) => `<label class="fi-ncm-item" data-ncm="${i.id}">
        <input type="checkbox" ${(sugestao ? marcado(i) : ncmMarcado.get(i.id)) ? "checked" : ""}${admin ? "" : " disabled"}>
        <span><span class="fi-ncm-nome">${esc(i.nome)}</span>
          <span class="fi-ncm-motivo"><span class="fi-ncm-de">${esc(fmtNcm(i.ncm))}</span>${esc(i.motivo)}${i.certeza === "media" ? ` · <span class="fi-ncm-media">confirmar</span>` : ""}</span></span>
        <input type="text" inputmode="numeric" maxlength="10" placeholder="8 dígitos" value="${esc(ncmValor.get(i.id) ?? (sugestao && i.sugerido ? fmtNcm(i.sugerido) : ""))}"${admin ? "" : " disabled"} aria-label="NCM correto de ${esc(i.nome)}">
      </label>`;
    const altas = ncm.sugestoes.filter((i) => i.certeza === "alta");
    const medias = ncm.sugestoes.filter((i) => i.certeza !== "alta");
    caixa.innerHTML = cabeca + (admin && total ? `<div class="fi-ncm-acoes">
        <button type="button" class="prod-novo" data-ncm-aplicar${sel ? "" : " disabled"}>Corrigir ${sel} NCM${sel === 1 ? "" : "s"}</button>
        <button type="button" class="botao-sphera" data-ncm-todos>Marcar todos com sugestão</button>
        <button type="button" class="botao-sphera" data-ncm-nenhum>Desmarcar todos</button></div>` : "")
      + (altas.length ? `<h4>Erro claro (${altas.length}) – já marcados</h4><div class="fi-ncm-lista">${altas.map((i) => item(i, true)).join("")}</div>` : "")
      + (medias.length ? `<h4>Provável, confirme antes (${medias.length})</h4><div class="fi-ncm-lista">${medias.map((i) => item(i, true)).join("")}</div>` : "")
      + (ncm.semSugestao.length ? `<h4>Sem sugestão: digite o NCM (${ncm.semSugestao.length})</h4><div class="fi-ncm-lista">${ncm.semSugestao.map((i) => item(i, false)).join("")}</div>` : "")
      + (ncm.historico.length ? `<h4>Últimas correções</h4><ul class="fi-ncm-hist">${ncm.historico.slice(0, 30).map((h) => `<li><span>${esc(h.nome)}: ${esc(fmtNcm(h.de))} → <strong>${esc(fmtNcm(h.para))}</strong></span>
          <small class="nota">${new Date(h.em).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })}${h.por ? " · " + esc(h.por) : ""}</small>
          ${h.desfeito ? `<small class="nota">(desfeita)</small>` : admin ? `<button type="button" data-ncm-desfazer="${h.id}">Desfazer</button>` : ""}</li>`).join("")}</ul>` : "");
  }

  function render() {
    resumo();
    renderNcm();
    const busca = normal($("#fi-busca").value).trim();
    $("#fi-lista").innerHTML = dados.perfis.map((t) => {
      const lista = filtrados(t);
      const pend = produtos.filter((p) => p.perfil_id === t.id && comErro(p)).length;
      const abrir = aberto === t.id || (busca && lista.length);
      if ((busca || filtro !== "todos") && !lista.length) return "";
      return `<article class="fi-perfil${t.tem_st ? " fi-st" : ""}${t.mercadoria ? "" : " fi-fora"}" data-id="${t.id}">
        <header>
          <span class="fi-letra">${esc(t.codigo)}</span>
          <div class="fi-titulo"><h3>${esc(t.nome)}</h3><div class="prod-meta">${chipsPerfil(t)}</div></div>
          <div class="fi-contagem"><strong>${t.produtos}</strong> produto${t.produtos === 1 ? "" : "s"}${pend ? `<br><span class="fi-pend">${pend} com erro</span>` : ""}${t.manuais ? `<br><small>${t.manuais} escolhido${t.manuais > 1 ? "s" : ""} à mão</small>` : ""}</div>
        </header>
        ${editando === t.id ? formPerfil(t) : `
          <p class="fi-obs">${esc(t.observacao)}${t.fonte && t.fonte !== "—" ? ` <small>Fonte: ${esc(t.fonte)}</small>` : ""}</p>
          ${t.a_confirmar ? `<p class="fi-confirmar"><strong>A confirmar com o contador:</strong> ${esc(t.a_confirmar)}</p>` : ""}
          <div class="fi-botoes">
            <button type="button" class="botao-sphera" data-abrir>${abrir ? "Esconder produtos" : `Ver ${busca || filtro !== "todos" ? lista.length : t.produtos} produto${(busca || filtro !== "todos" ? lista.length : t.produtos) === 1 ? "" : "s"}`}</button>
            ${admin ? `<button type="button" class="botao-sphera" data-editar>Editar perfil</button>` : ""}
          </div>`}
        ${abrir ? `<div class="fi-prods">${lista.map(linhaProduto).join("") || `<p class="nota">Nenhum produto neste perfil.</p>`}</div>` : ""}
      </article>`;
    }).join("") || `<p class="nota">Nenhum produto com esse filtro.</p>`;
    if (dados.semPerfil) $("#fi-lista").insertAdjacentHTML("afterbegin", `<div class="aviso">${dados.semPerfil} produto(s) sem perfil. Use "Reaplicar regras".</div>`);
    document.querySelectorAll("#fi-filtros button").forEach((b) => b.classList.toggle("ativo", b.dataset.filtro === filtro));
  }

  async function recarregarTudo() {
    [dados, produtos] = await Promise.all([api("/admin/fiscal/perfis"), api("/admin/produtos")]);
    render();
  }

  async function recarregarProduto(id, novo) {
    const i = produtos.findIndex((p) => p.id === id);
    if (i >= 0) produtos[i] = novo;
    dados = await api("/admin/fiscal/perfis");
    render();
  }

  document.addEventListener("click", async (ev) => {
    const raiz = ev.target.closest("#aba-fiscal");
    if (!raiz) return;
    if (ev.target.closest("[data-ncm-abrir]")) { ncmAberto = !ncmAberto; renderNcm(); return; }
    if (ev.target.closest("[data-ncm-todos]")) { ncm.sugestoes.forEach((i) => ncmMarcado.set(i.id, true)); renderNcm(); return; }
    if (ev.target.closest("[data-ncm-nenhum]")) { [...ncm.sugestoes, ...ncm.semSugestao].forEach((i) => ncmMarcado.set(i.id, false)); renderNcm(); return; }
    const desfazer = ev.target.closest("[data-ncm-desfazer]");
    if (desfazer) {
      desfazer.disabled = true;
      try {
        ncm = await api(`/admin/fiscal/ncm/${desfazer.dataset.ncmDesfazer}/desfazer`, { method: "POST" });
        $("#fi-info").textContent = "Correção desfeita.";
        await recarregarTudo();
      } catch (e) { alert(e.message); desfazer.disabled = false; }
      return;
    }
    const aplicar = ev.target.closest("[data-ncm-aplicar]");
    if (aplicar) {
      const itens = [];
      const ruins = [];
      raiz.querySelectorAll("[data-ncm]").forEach((l) => {
        if (!l.querySelector("input[type=checkbox]").checked) return;
        const d = l.querySelector("input[type=text]").value.replace(/\D/g, "");
        if (d.length !== 8) ruins.push(l); else itens.push({ id: Number(l.dataset.ncm), ncm: d });
      });
      if (ruins.length) { alert(`Confira o NCM de ${ruins.length} produto(s) marcado(s): precisa ter 8 dígitos.`); ruins[0].querySelector("input[type=text]").focus(); return; }
      if (!confirm(`Gravar o NCM corrigido em ${itens.length} produto(s)? Dá para desfazer cada um depois.`)) return;
      aplicar.disabled = true;
      try {
        const r = await api("/admin/fiscal/ncm", { method: "POST", body: JSON.stringify({ itens }) });
        ncm = r;
        ncmMarcado.clear();
        ncmValor.clear();
        $("#fi-info").textContent = `${r.alterados} NCM${r.alterados === 1 ? "" : "s"} corrigido${r.alterados === 1 ? "" : "s"}. Os perfis tributários foram recalculados.`;
        await recarregarTudo();
      } catch (e) { alert(e.message); aplicar.disabled = false; }
      return;
    }
    const filtroBtn = ev.target.closest("#fi-filtros button");
    if (filtroBtn) { filtro = filtroBtn.dataset.filtro; aberto = null; render(); return; }
    if (ev.target.closest("#fi-reaplicar")) {
      const b = ev.target.closest("#fi-reaplicar");
      b.setAttribute("aria-busy", "true");
      try {
        const r = await api("/admin/fiscal/reclassificar", { method: "POST" });
        $("#fi-info").textContent = `Regras reaplicadas em ${r.avaliados} produtos: ${r.mudaram} mudaram de perfil.`;
        await carregar({ papel: admin ? "admin" : "" });
      } catch (e) { alert(e.message); }
      b.removeAttribute("aria-busy");
      return;
    }
    const card = ev.target.closest(".fi-perfil");
    if (!card) return;
    const id = Number(card.dataset.id);
    if (ev.target.closest("[data-abrir]")) { aberto = aberto === id ? null : id; if ($("#fi-busca").value) { $("#fi-busca").value = ""; aberto = id; } render(); return; }
    if (ev.target.closest("[data-editar]")) { editando = id; render(); card.querySelector("input")?.focus(); return; }
    if (ev.target.closest("[data-cancelar]")) { editando = null; render(); return; }
    const linha = ev.target.closest(".fi-prod");
    if (linha && ev.target.closest("[data-editar-produto]")) {
      const p = produtos.find((x) => x.id === Number(linha.dataset.id));
      window.Produtos.abrirFicha(p, "fiscal", async () => recarregarProduto(p.id, await api("/admin/produtos/" + p.id)), admin);
    }
  });

  document.addEventListener("change", (ev) => {
    const l = ev.target.closest("#fi-ncm [data-ncm]");
    if (!l) return;
    const id = Number(l.dataset.ncm);
    if (ev.target.type === "checkbox") ncmMarcado.set(id, ev.target.checked);
    else { ncmValor.set(id, ev.target.value); ncmMarcado.set(id, true); l.querySelector("input[type=checkbox]").checked = true; }
    // Atualiza só o contador do botão, sem redesenhar (mantém o foco no campo)
    const n = document.querySelectorAll("#fi-ncm [data-ncm] input[type=checkbox]:checked").length;
    const b = document.querySelector("[data-ncm-aplicar]");
    if (b) { b.disabled = !n; b.textContent = `Corrigir ${n} NCM${n === 1 ? "" : "s"}`; }
  });
  document.addEventListener("change", async (ev) => {
    const sel = ev.target.closest("#aba-fiscal [data-trocar]");
    if (!sel) return;
    const linha = sel.closest(".fi-prod");
    const id = Number(linha.dataset.id);
    linha.setAttribute("aria-busy", "true");
    try {
      const novo = await api(`/admin/produtos/${id}/perfil`, { method: "PUT", body: JSON.stringify({ perfil_id: sel.value || null }) });
      const t = dados.perfis.find((x) => x.id === novo.perfil_id);
      $("#fi-info").textContent = `"${novo.nome}" agora está no perfil ${t ? t.codigo + " – " + t.nome : "—"}.`;
      await recarregarProduto(id, novo);
    } catch (e) { alert(e.message); linha.removeAttribute("aria-busy"); }
  });

  document.addEventListener("submit", async (ev) => {
    const f = ev.target.closest(".fi-form");
    if (!f) return;
    ev.preventDefault();
    const b = {
      nome: f.nome.value, cfop: f.cfop.value.trim(), csosn: f.csosn.value, cst_pis: f.cst_pis.value.trim(), cst_cofins: f.cst_cofins.value.trim(),
      tem_st: f.tem_st.checked, exige_cest: f.exige_cest.checked, mercadoria: f.mercadoria.checked,
      egestor_grupo: f.egestor_grupo.value, observacao: f.observacao.value, a_confirmar: f.a_confirmar.value,
    };
    try {
      dados = await api("/admin/fiscal/perfis/" + f.dataset.perfil, { method: "PATCH", body: JSON.stringify(b) });
      produtos = await api("/admin/produtos");
      editando = null;
      $("#fi-info").textContent = "Perfil salvo. Os produtos dele já seguem os novos dados.";
      render();
    } catch (e) {
      const erro = f.querySelector(".fi-erro");
      erro.textContent = e.message;
      erro.hidden = false;
    }
  });

  $("#fi-busca").addEventListener("input", () => { aberto = null; render(); });

  return { carregar };
})();
