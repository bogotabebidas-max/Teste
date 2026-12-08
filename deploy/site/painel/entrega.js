// Módulo Entrega da central: bairros atendidos, taxa e tempo de cada um,
// pedido mínimo e o que fazer com bairro fora da lista.
window.Entrega = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const dinheiro = (v) => Number(v).toFixed(2).replace(".", ",");
  const lerDinheiro = (s) => Number(String(s).trim().replace(/[R$\s]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", "."));
  const normal = (s) => String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  let areas = [];
  let config = null;
  let podeEditar = false;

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

  async function carregar(admin) {
    podeEditar = Boolean(admin);
    try {
      const d = await api("/admin/entrega");
      areas = d.areas;
      config = d.config;
      render();
    } catch (e) {
      $("#ent-lista").innerHTML = `<tr><td colspan="6" class="erro">${esc(e.message)}</td></tr>`;
    }
  }

  function render() {
    const ro = podeEditar ? "" : " disabled";
    $("#ent-minimo").value = dinheiro(config.pedidoMinimo);
    $("#ent-fora").value = config.foraDaArea;
    $("#ent-minimo").disabled = $("#ent-fora").disabled = !podeEditar;
    $("#ent-nova").hidden = !podeEditar;
    const ativas = areas.filter((a) => a.ativa);
    const taxas = ativas.map((a) => Number(a.taxa));
    $("#ent-resumo").innerHTML = [
      ["Bairros atendidos", String(ativas.length)],
      ["Menor taxa", taxas.length ? brl(Math.min(...taxas)) : "–"],
      ["Maior taxa", taxas.length ? brl(Math.max(...taxas)) : "–"],
      ["Taxa média", taxas.length ? brl(taxas.reduce((s, t) => s + t, 0) / taxas.length) : "–"],
    ].map(([r, v]) => `<div class="indicador"><span>${r}</span><strong>${v}</strong></div>`).join("");

    const termo = normal($("#ent-busca").value.trim());
    const lista = areas.filter((a) => !termo || normal(a.nome).includes(termo));
    $("#ent-lista").innerHTML = lista.length ? lista.map((a) => `<tr data-id="${a.id}" class="${a.ativa ? "" : "inativo"}">
      <td><input type="checkbox" data-campo="ativa" ${a.ativa ? "checked" : ""}${ro} aria-label="Atende este bairro"></td>
      <td><input data-campo="nome" value="${esc(a.nome)}" maxlength="60"${ro}></td>
      <td class="num"><input data-campo="taxa" inputmode="decimal" value="${dinheiro(a.taxa)}"${ro}></td>
      <td class="num"><input data-campo="tempo" inputmode="numeric" value="${a.tempo}"${ro}></td>
      <td class="num">${a.pedidos}</td>
      <td>${podeEditar ? `<button type="button" class="ent-excluir" data-excluir="${a.id}" title="Excluir área">Excluir</button>` : ""}</td>
    </tr>`).join("") : `<tr><td colspan="6" class="nota">Nenhuma área encontrada.</td></tr>`;
    $("#ent-contagem").textContent = `${lista.length} de ${areas.length} áreas`;
  }

  function marcar(el, ok) {
    el.classList.remove("salvo", "falhou");
    void el.offsetWidth;
    el.classList.add(ok ? "salvo" : "falhou");
    if (ok) setTimeout(() => el.classList.remove("salvo"), 1500);
  }

  // Salva cada campo ao sair dele
  async function aoMudar(ev) {
    const el = ev.target.closest("[data-campo]");
    if (!el) return;
    const tr = el.closest("tr");
    const area = areas.find((a) => String(a.id) === tr.dataset.id);
    const campo = el.dataset.campo;
    let valor = el.type === "checkbox" ? el.checked : el.value.trim();
    if (campo === "taxa") valor = lerDinheiro(valor);
    if (campo === "tempo") valor = Number(valor);
    try {
      await api("/admin/entrega/areas/" + area.id, { method: "PATCH", body: JSON.stringify({ [campo]: valor }) });
      area[campo] = valor;
      if (campo === "taxa") el.value = dinheiro(valor);
      if (campo === "ativa") { tr.classList.toggle("inativo", !valor); render(); return; }
      marcar(el, true);
    } catch (e) {
      marcar(el, false);
      alert(e.message);
      el.value = campo === "taxa" ? dinheiro(area.taxa) : campo === "ativa" ? (el.checked = area.ativa) : area[campo];
    }
  }

  async function excluir(id) {
    const area = areas.find((a) => String(a.id) === String(id));
    const aviso = area.pedidos
      ? `Excluir "${area.nome}"? Os ${area.pedidos} pedidos antigos continuam com o bairro escrito. Se for só pausar, desmarque a caixinha em vez de excluir.`
      : `Excluir "${area.nome}"?`;
    if (!confirm(aviso)) return;
    try {
      await api("/admin/entrega/areas/" + area.id, { method: "DELETE" });
      areas = areas.filter((a) => a !== area);
      render();
    } catch (e) { alert(e.message); }
  }

  async function adicionar(ev) {
    ev.preventDefault();
    const f = ev.target;
    const erro = $("#ent-nova-erro");
    erro.hidden = true;
    try {
      await api("/admin/entrega/areas", { method: "POST", body: JSON.stringify({
        nome: f.nome.value, taxa: lerDinheiro(f.taxa.value), tempo: Number(f.tempo.value),
      }) });
      f.reset();
      f.tempo.value = 29;
      await carregar(podeEditar);
      f.nome.focus();
    } catch (e) {
      erro.textContent = e.message;
      erro.hidden = false;
    }
  }

  async function salvarConfig(ev) {
    const el = ev.target;
    const corpo = el.id === "ent-minimo" ? { pedidoMinimo: lerDinheiro(el.value || "0") } : { foraDaArea: el.value };
    try {
      config = await api("/admin/entrega/config", { method: "PUT", body: JSON.stringify(corpo) });
      if (el.id === "ent-minimo") el.value = dinheiro(config.pedidoMinimo);
      marcar(el, true);
    } catch (e) {
      marcar(el, false);
      alert(e.message);
    }
  }

  function iniciar() {
    $("#ent-lista").addEventListener("change", aoMudar);
    $("#ent-lista").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-excluir]");
      if (b) excluir(b.dataset.excluir);
    });
    $("#ent-nova").addEventListener("submit", adicionar);
    $("#ent-minimo").addEventListener("change", salvarConfig);
    $("#ent-fora").addEventListener("change", salvarConfig);
    $("#ent-busca").addEventListener("input", () => areas.length && render());
  }

  iniciar();
  return { carregar };
})();
