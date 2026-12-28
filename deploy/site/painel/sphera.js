// Revisão Sphera × site: liga cada produto da loja ao cadastro exportado do
// Sphera. As decisões ficam guardadas e só mudam o cadastro em "Aplicar".
window.Sphera = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = (v) => (v === null || v === undefined ? "—" : Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }));
  const normal = (s) => String(s || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
  const dataHora = (iso) => new Date(iso).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit" });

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
  let disputa = new Map();
  let filtro = "pendentes";
  const precoEscolhido = new Map(); // produto -> "site" | "sphera" (antes de confirmar)

  async function carregar() {
    try {
      dados = await api("/admin/sphera/revisao");
    } catch (e) {
      $("#sp-info").textContent = e.message;
      return;
    }
    render();
  }

  const precoDiferente = (i, s) => s && s.preco > 0 && Math.abs(Number(s.preco) - Number(i.preco)) >= 0.005;
  const alvoDe = (i) => (i.situacao === "confirmado" ? i.escolhido : i.sugestao);

  const FILTROS = {
    pendentes: { nome: "Para revisar", f: (i) => i.situacao === "pendente" },
    alta: { nome: "Confiança alta", f: (i) => i.situacao === "pendente" && i.faixa === "alta" },
    media: { nome: "Média", f: (i) => i.situacao === "pendente" && i.faixa === "media" },
    baixa: { nome: "Baixa", f: (i) => i.situacao === "pendente" && i.faixa === "baixa" },
    preco: { nome: "Preço diferente", f: (i) => i.situacao !== "sem_vinculo" && precoDiferente(i, alvoDe(i)) },
    confirmados: { nome: "Confirmados", f: (i) => i.situacao === "confirmado" },
    sem: { nome: "Sem ligação", f: (i) => i.situacao === "sem_vinculo" },
    todos: { nome: "Todos", f: () => true },
  };

  function render() {
    const temDados = !!(dados && dados.importacao);
    $("#sp-vazio").hidden = temDados;
    $("#sp-corpo").hidden = !temDados;
    if (!temDados) { $("#sp-info").textContent = ""; return; }
    const imp = dados.importacao, r = dados.resumo;
    $("#sp-info").textContent = `Exportação ${imp.arquivo ? `"${imp.arquivo}" ` : ""}enviada em ${dataHora(imp.em)}`
      + `${imp.por ? ` por ${imp.por}` : ""}: ${imp.ativos.toLocaleString("pt-BR")} produtos ativos no Sphera.`;

    const feitos = r.confirmados + r.semVinculo;
    $("#sp-barra").style.width = r.total ? `${(feitos / r.total) * 100}%` : "0";
    $("#sp-contagem").innerHTML = `<strong>${feitos} de ${r.total}</strong> produtos do site revisados · `
      + `<span class="chip chip-ok">${r.confirmados} ligados</span> <span class="chip">${r.semVinculo} sem ligação</span> `
      + `<span class="chip chip-alerta">${r.pendentes} para revisar</span>`;
    const altas = $("#sp-altas");
    altas.hidden = !r.altasPendentes;
    altas.textContent = `Confirmar as ${r.altasPendentes} de confiança alta`;
    const ap = $("#sp-aplicar");
    ap.disabled = !r.aAplicar;
    ap.textContent = r.aAplicar ? `Aplicar ${r.aAplicar} ${r.aAplicar === 1 ? "mudança" : "mudanças"} ao cadastro` : "Nada para aplicar";
    // mesma sugestão para mais de um produto do site ainda em revisão
    disputa = new Map();
    for (const i of dados.itens) if (i.situacao === "pendente" && i.sugestao) disputa.set(i.sugestao.codigo, (disputa.get(i.sugestao.codigo) || 0) + 1);

    $("#sp-filtros").innerHTML = Object.entries(FILTROS).map(([k, v]) => {
      const n = dados.itens.filter(v.f).length;
      return `<button type="button" data-f="${k}" class="${k === filtro ? "ativo" : ""}">${v.nome} <span>${n}</span></button>`;
    }).join("");

    const termo = normal($("#sp-busca").value.trim());
    const lista = dados.itens.filter(FILTROS[filtro].f).filter((i) => !termo ||
      normal(`${i.nome} ${i.descricao} ${i.sugestao ? i.sugestao.nome + " " + i.sugestao.codigo : ""} ${i.escolhido ? i.escolhido.nome + " " + i.escolhido.codigo : ""}`).includes(termo));
    lista.sort((a, b) => (filtro === "todos" || filtro === "confirmados" || filtro === "sem") ? a.nome.localeCompare(b.nome) : b.nota - a.nota || a.nome.localeCompare(b.nome));
    $("#sp-lista").innerHTML = lista.length ? lista.map(cartao).join("")
      : `<p class="sp-nada">${filtro === "pendentes" && !termo ? "Tudo revisado. Agora é só aplicar ao cadastro." : "Nenhum produto neste filtro."}</p>`;
  }

  const FAIXA = { alta: ["chip-ok", "Confiança alta"], media: ["chip-alerta", "Confiança média"], baixa: ["chip-erro", "Confiança baixa"] };

  function blocoSphera(i, s) {
    if (!s) return `<div class="sp-sphera sp-sem"><p>Nenhum produto parecido no Sphera.</p><small>Use "Trocar" para procurar pelo nome, código ou código de barras.</small></div>`;
    const ean = s.ean ? `<span class="chip">EAN ${esc(s.ean)}</span>` : `<span class="chip chip-alerta">Sem código de barras</span>`;
    const ncm = /^\d{8}$/.test(s.ncm || "") ? `<span class="chip">NCM ${esc(s.ncm)}</span>` : `<span class="chip chip-erro">NCM ${s.ncm ? "inválido: " + esc(s.ncm) : "vazio"}</span>`;
    const faixa = i.situacao === "pendente" ? `<span class="chip ${FAIXA[i.faixa][0]}" title="${esc(i.motivo)}">${FAIXA[i.faixa][1]}</span>` : "";
    let preco = `<span class="sp-preco">${brl(s.preco)}</span>`;
    if (precoDiferente(i, s)) {
      const atual = i.situacao === "confirmado" ? i.preco_de : (precoEscolhido.get(i.id) || "site");
      preco = `<fieldset class="sp-precos"><legend>Preços diferentes. Qual vale?</legend>
        <label><input type="radio" name="pr-${i.id}" value="site" ${atual === "site" ? "checked" : ""}> Site ${brl(i.preco)}</label>
        <label><input type="radio" name="pr-${i.id}" value="sphera" ${atual === "sphera" ? "checked" : ""}> Sphera ${brl(s.preco)}</label></fieldset>`;
    }
    return `<div class="sp-sphera">
      <div class="sp-nome"><span class="sp-cod">${s.codigo}</span>${esc(s.nome)}${s.ativo === false ? ` <span class="chip chip-erro">Inativo no Sphera</span>` : ""}</div>
      <div class="prod-meta">${faixa}${ean}${ncm}${s.grupo ? `<span class="chip">${esc(s.grupo)}</span>` : ""}</div>
      ${i.situacao === "pendente" && i.motivo ? `<small class="sp-motivo">${esc(i.motivo)}</small>` : ""}
      ${i.situacao === "pendente" && disputa.get(s.codigo) > 1 ? `<small class="sp-motivo sp-disputa">Também sugerido para outro produto do site: confira qual é o certo (ou se o site tem o produto repetido).</small>` : ""}
      ${preco}
    </div>`;
  }

  function cartao(i) {
    const s = alvoDe(i);
    const foto = i.imagem ? `<img src="${esc(i.imagem)}" alt="" loading="lazy">` : `<span class="prod-sem-foto">🍾</span>`;
    const desc = String(i.descricao || "").split("\n")[0];
    let botoes;
    if (i.situacao === "pendente") {
      botoes = `${s ? `<button type="button" class="sp-ok" data-acao="confirmar">Confirmar</button>` : ""}
        <button type="button" data-acao="trocar">${s ? "Trocar" : "Procurar"}</button>
        <button type="button" data-acao="sem">Sem ligação</button>`;
    } else {
      const quem = i.revisado_por ? ` por ${esc(i.revisado_por)}` : "";
      botoes = `<span class="sp-estado">${i.situacao === "confirmado" ? "✓ Ligado" : "Sem ligação"}${quem}${i.aplicar ? " · falta aplicar" : ""}</span>
        ${i.situacao === "confirmado" ? `<button type="button" data-acao="trocar">Trocar</button>` : ""}
        <button type="button" data-acao="desfazer">Desfazer</button>`;
    }
    return `<article class="sp-item sp-${i.situacao}" data-id="${i.id}">
      <div class="sp-site">${foto}<div>
        <div class="sp-nome">${esc(i.nome)}${desc ? ` <small>${esc(desc)}</small>` : ""}</div>
        <div class="prod-meta">${i.categoria ? `<span>${esc(i.categoria)}</span>` : ""}${i.ativo ? "" : `<span class="chip">Fora da loja</span>`}</div>
        <span class="sp-preco">${brl(i.preco)}</span>
      </div></div>
      <div class="sp-seta" aria-hidden="true">→</div>
      ${i.situacao === "sem_vinculo" ? `<div class="sp-sphera sp-sem"><p>Este produto não existe no Sphera.</p><small>Fica só na loja online.</small></div>` : blocoSphera(i, s)}
      <div class="sp-botoes">${botoes}</div>
      <div class="sp-troca" hidden>
        <input type="search" placeholder="Nome, código do Sphera ou código de barras" aria-label="Procurar no Sphera">
        <div class="sp-resultados"></div>
      </div>
    </article>`;
  }

  async function decidir(id, corpo) {
    const art = document.querySelector(`.sp-item[data-id="${id}"]`);
    if (art) art.setAttribute("aria-busy", "true");
    try {
      await api(`/admin/sphera/vinculo/${id}`, { method: "PUT", body: JSON.stringify(corpo) });
      precoEscolhido.delete(id);
      await carregar();
    } catch (e) {
      if (art) art.removeAttribute("aria-busy");
      alert(e.message);
    }
  }

  let buscaTimer = null;
  async function buscar(art, termo) {
    const caixa = art.querySelector(".sp-resultados");
    if (termo.trim().length < 2) { caixa.innerHTML = ""; return; }
    try {
      const res = await api("/admin/sphera/buscar?q=" + encodeURIComponent(termo.trim()));
      const id = Number(art.dataset.id);
      caixa.innerHTML = res.length ? res.map((s) => {
        const ocupado = s.ligado_a && !(dados.itens.find((i) => i.id === id)?.escolhido?.codigo === s.codigo);
        return `<button type="button" data-codigo="${s.codigo}" ${ocupado ? "disabled" : ""}>
          <span class="sp-cod">${s.codigo}</span><span>${esc(s.nome)}${s.ativo ? "" : " (inativo)"}
          <small>${s.ean ? "EAN " + esc(s.ean) + " · " : ""}${brl(s.preco)}${ocupado ? ` · já ligado a ${esc(s.ligado_a)}` : ""}</small></span></button>`;
      }).join("") : `<p class="nota">Nada encontrado.</p>`;
    } catch (e) {
      caixa.innerHTML = `<p class="nota">${esc(e.message)}</p>`;
    }
  }

  function precoDe(id) {
    const marcado = document.querySelector(`input[name="pr-${id}"]:checked`);
    return marcado ? marcado.value : "site";
  }

  function ligar() {
    $("#sp-filtros").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-f]");
      if (!b) return;
      filtro = b.dataset.f;
      render();
    });
    $("#sp-busca").addEventListener("input", () => render());

    $("#sp-lista").addEventListener("click", (ev) => {
      const art = ev.target.closest(".sp-item");
      if (!art) return;
      const id = Number(art.dataset.id);
      const item = dados.itens.find((i) => i.id === id);
      const res = ev.target.closest("[data-codigo]");
      if (res) {
        decidir(id, { situacao: "confirmado", codigo: Number(res.dataset.codigo), preco_de: "site" });
        return;
      }
      const b = ev.target.closest("[data-acao]");
      if (!b) return;
      const acao = b.dataset.acao;
      if (acao === "confirmar") decidir(id, { situacao: "confirmado", codigo: item.sugestao.codigo, preco_de: precoDe(id) });
      if (acao === "sem") decidir(id, { situacao: "sem_vinculo" });
      if (acao === "desfazer") decidir(id, { situacao: "pendente" });
      if (acao === "trocar") {
        const troca = art.querySelector(".sp-troca");
        troca.hidden = !troca.hidden;
        if (!troca.hidden) {
          const campo = troca.querySelector("input");
          if (!campo.value) campo.value = item.nome;
          campo.focus();
          campo.select();
          buscar(art, campo.value);
        }
      }
    });
    $("#sp-lista").addEventListener("input", (ev) => {
      if (!ev.target.matches(".sp-troca input")) return;
      const art = ev.target.closest(".sp-item");
      clearTimeout(buscaTimer);
      buscaTimer = setTimeout(() => buscar(art, ev.target.value), 250);
    });
    $("#sp-lista").addEventListener("change", (ev) => {
      const r = ev.target.closest('input[type="radio"][name^="pr-"]');
      if (!r) return;
      const id = Number(r.name.slice(3));
      const item = dados.itens.find((i) => i.id === id);
      if (item.situacao === "confirmado") decidir(id, { situacao: "confirmado", codigo: item.escolhido.codigo, preco_de: r.value });
      else precoEscolhido.set(id, r.value);
    });

    $("#sp-altas").addEventListener("click", async (ev) => {
      const b = ev.currentTarget;
      if (!confirm(`Confirmar as ${dados.resumo.altasPendentes} ligações de confiança alta? Dá para desfazer uma a uma depois.`)) return;
      b.disabled = true;
      try { await api("/admin/sphera/confirmar-altas", { method: "POST" }); await carregar(); }
      catch (e) { alert(e.message); }
      b.disabled = false;
    });

    $("#sp-aplicar").addEventListener("click", async (ev) => {
      const b = ev.currentTarget;
      if (!confirm("Gravar a revisão no cadastro dos produtos?\n\n• Cada produto ligado passa a ter o código do Sphera.\n"
        + "• Código de barras e NCM do Sphera entram só onde o produto ainda não tem.\n"
        + "• Onde você escolheu o preço do Sphera, o preço da loja muda.")) return;
      b.disabled = true;
      try {
        const r = await api("/admin/sphera/aplicar", { method: "POST" });
        const partes = [`${r.ligados} ${r.ligados === 1 ? "produto ligado" : "produtos ligados"}`];
        if (r.desligados) partes.push(`${r.desligados} desligado(s)`);
        partes.push(`${r.eans} código(s) de barras preenchido(s)`, `${r.ncms} NCM preenchido(s)`, `${r.precos} preço(s) alterado(s)`);
        $("#sp-resultado").textContent = "Cadastro atualizado: " + partes.join(", ") + ".";
        $("#sp-resultado").hidden = false;
        await carregar();
      } catch (e) {
        alert(e.message);
        b.disabled = false;
      }
    });

    $("#sp-arquivo").addEventListener("change", async (ev) => {
      const arq = ev.target.files[0];
      ev.target.value = "";
      if (!arq) return;
      if (arq.size > 3.5 * 1024 * 1024) { alert("Arquivo grande demais."); return; }
      const bytes = await arq.arrayBuffer();
      let texto;
      try { texto = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
      catch { texto = new TextDecoder("windows-1252").decode(bytes); }
      const rot = $("#sp-enviar");
      rot.setAttribute("aria-busy", "true");
      try {
        const r = await api("/admin/sphera/importar", { method: "POST", body: JSON.stringify({ arquivo: arq.name, csv: texto }) });
        $("#sp-resultado").textContent = `Exportação lida: ${r.total.toLocaleString("pt-BR")} produtos (${r.ativos.toLocaleString("pt-BR")} ativos). As sugestões foram atualizadas; o que você já revisou continua valendo.`;
        $("#sp-resultado").hidden = false;
        filtro = "pendentes";
        await carregar();
      } catch (e) {
        alert(e.message);
      }
      rot.removeAttribute("aria-busy");
    });
  }

  document.addEventListener("DOMContentLoaded", ligar);
  return { carregar };
})();
