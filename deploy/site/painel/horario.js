// Módulo Horário da central: status da loja, pausar pedidos / abrir agora,
// horário da semana e datas especiais (feriados).
window.Horario = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const FUSO = "America/Sao_Paulo";
  const hojeSP = () => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date());
  const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO });
  const dataLonga = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "2-digit", year: "numeric" });
  const ORDEM = [1, 2, 3, 4, 5, 6, 0];
  const NOMES = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];

  let semana = null;
  let excecoes = [];
  let status = null;
  let admin = false;
  let alterado = false;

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

  // ------------------------------------------------- status (menu lateral)
  function mostrarStatusMenu() {
    if (!status) return;
    const el = $("#loja-status");
    el.hidden = false;
    el.className = "loja-status " + (status.aberto ? "on" : "off");
    el.textContent = status.aberto ? "Loja aberta" : status.manual ? "Pedidos pausados" : "Loja fechada";
    el.title = status.texto;
  }
  function atualizarStatus(st) {
    status = st;
    mostrarStatusMenu();
    if (!$("#aba-horario").hidden) renderStatus();
  }
  async function buscarStatus() {
    try { atualizarStatus(await api("/loja")); } catch { /* tenta de novo depois */ }
  }

  // ---------------------------------------------------------- carregar
  async function carregar(ehAdmin) {
    admin = Boolean(ehAdmin);
    if (alterado && semana) { renderStatus(); return; } // não perde edição em andamento
    try {
      const d = await api("/admin/horario");
      semana = d.semana;
      excecoes = d.excecoes;
      status = d.status;
      alterado = false;
      render();
      mostrarStatusMenu();
    } catch (e) {
      $("#hor-status").innerHTML = `<p class="erro">${esc(e.message)}</p>`;
    }
  }

  // ------------------------------------------------------------- status
  function renderStatus() {
    const s = status;
    const botoes = s.manual
      ? `<button type="button" data-ajuste="limpar" class="hor-btn-principal">Voltar ao horário normal</button>`
      : s.aberto
        ? `<span class="nota">Pausar pedidos da loja online:</span>
           <button type="button" data-ajuste="fechado" data-min="30">30 min</button>
           <button type="button" data-ajuste="fechado" data-min="60">1 hora</button>
           <button type="button" data-ajuste="fechado" data-min="120">2 horas</button>
           ${s.fimDoTurno ? `<button type="button" data-ajuste="fechado" data-ate="fimDoTurno">Até o fim do turno (${hora(s.fimDoTurno)})</button>` : ""}`
        : `<span class="nota">Abrir fora do horário:</span>
           <button type="button" data-ajuste="aberto" data-min="60">Por 1 hora</button>
           <button type="button" data-ajuste="aberto" data-min="120">Por 2 horas</button>
           <button type="button" data-ajuste="aberto" data-min="240">Por 4 horas</button>`;
    const manual = s.manual
      ? `<p class="hor-manual">${s.manual.estado === "fechado" ? "Pedidos pausados" : "Aberta fora do horário"} até ${hora(s.manual.ate)}${s.manual.motivo ? ` · ${esc(s.manual.motivo)}` : ""}. Depois disso volta sozinha ao horário normal.</p>`
      : "";
    $("#hor-status").innerHTML = `
      <div class="hor-estado ${s.aberto ? "on" : "off"}">
        <span class="hor-luz" aria-hidden="true"></span>
        <div><strong>${s.aberto ? "Loja aberta" : "Loja fechada"}</strong><span>${esc(s.texto)}</span></div>
      </div>
      ${manual}
      <div class="hor-botoes">${botoes}</div>`;
  }

  async function ajustar(b) {
    const corpo = b.dataset.ajuste === "limpar" ? { limpar: true }
      : { estado: b.dataset.ajuste, ...(b.dataset.ate ? { ate: b.dataset.ate } : { minutos: Number(b.dataset.min) }) };
    if (corpo.estado === "fechado" && !confirm("Pausar os pedidos da loja online? Os clientes verão a loja como fechada.")) return;
    b.disabled = true;
    try {
      atualizarStatus(await api("/admin/horario/ajuste", { method: "POST", body: JSON.stringify(corpo) }));
    } catch (e) {
      alert(e.message);
      b.disabled = false;
    }
  }

  // ------------------------------------------------------------- semana
  const faixaHtml = (f, i, ro) => `<span class="hor-faixa" data-i="${i}">
      <input type="time" data-c="abre" value="${f.abre}"${ro}> às <input type="time" data-c="fecha" value="${f.fecha}"${ro}>
      ${ro ? "" : `<button type="button" class="hor-x" data-remover="${i}" title="Remover horário" aria-label="Remover horário">×</button>`}
    </span>`;

  function renderSemana() {
    const ro = admin ? "" : " disabled";
    $("#hor-semana").innerHTML = ORDEM.map((dia) => {
      const d = semana[dia];
      const vira = d.faixas.some((f) => f.fecha < f.abre && f.fecha !== "00:00");
      return `<div class="hor-dia${d.aberto ? "" : " fechado"}" data-dia="${dia}">
        <label class="hor-nome"><input type="checkbox" data-c="aberto" ${d.aberto ? "checked" : ""}${ro}> ${NOMES[dia]}</label>
        <div class="hor-faixas">
          ${d.aberto ? d.faixas.map((f, i) => faixaHtml(f, i, ro)).join("") : `<span class="nota">Fechado</span>`}
          ${admin && d.aberto && d.faixas.length < 3 ? `<button type="button" class="hor-mais" data-adicionar>+ horário</button>` : ""}
          ${vira ? `<small class="nota">passa da meia-noite</small>` : ""}
        </div>
        ${admin && d.aberto ? `<button type="button" class="hor-copiar" data-copiar title="Usar este horário em todos os dias abertos">Copiar para os outros dias</button>` : ""}
      </div>`;
    }).join("");
  }

  function renderExcecoes() {
    const hoje = hojeSP();
    const futuras = excecoes.filter((e) => e.data >= hoje);
    $("#hor-excecoes").innerHTML = futuras.length ? futuras.map((e) => `<li>
        <div><strong>${dataLonga(e.data)}</strong>${e.motivo ? ` · ${esc(e.motivo)}` : ""}</div>
        <span>${e.fechado ? "Fechado o dia todo" : e.faixas.map((f) => `${f.abre} às ${f.fecha}`).join(" e ")}</span>
        ${admin ? `<button type="button" class="hor-x" data-excluir-data="${e.data}" title="Remover" aria-label="Remover data">×</button>` : ""}
      </li>`).join("") : `<li class="nota">Nenhuma data especial marcada.</li>`;
    $("#hor-nova-data").hidden = !admin;
  }

  function render() {
    renderStatus();
    renderSemana();
    renderExcecoes();
    marcarAlterado(false);
  }

  function marcarAlterado(sim) {
    alterado = sim;
    $("#hor-salvar-barra").hidden = !admin || !sim;
  }

  // Lê os campos da tela de volta para "semana"
  function lerDia(el) {
    const linha = el.closest("[data-dia]");
    return { linha, d: semana[Number(linha.dataset.dia)] };
  }

  function aoMudarSemana(ev) {
    const el = ev.target;
    const { d } = lerDia(el);
    if (el.dataset.c === "aberto") {
      d.aberto = el.checked;
      if (d.aberto && !d.faixas.length) d.faixas = [{ abre: "17:00", fecha: "23:59" }];
      renderSemana();
    } else if (el.dataset.c) {
      const i = Number(el.closest("[data-i]").dataset.i);
      d.faixas[i][el.dataset.c] = el.value;
    }
    marcarAlterado(true);
  }

  function aoClicarSemana(ev) {
    const b = ev.target.closest("button");
    if (!b) return;
    const { d } = lerDia(b);
    if (b.dataset.remover !== undefined) {
      d.faixas.splice(Number(b.dataset.remover), 1);
      if (!d.faixas.length) d.aberto = false;
    } else if (b.dataset.adicionar !== undefined) {
      // Sugere um turno antes do primeiro (ex.: almoço) ou depois do último
      const prim = d.faixas[0], ult = d.faixas[d.faixas.length - 1];
      if (!prim) d.faixas.push({ abre: "17:00", fecha: "23:59" });
      else if (prim.abre >= "15:00") d.faixas.unshift({ abre: "11:00", fecha: "14:00" });
      else if (ult.fecha < "22:00" && ult.fecha > ult.abre) d.faixas.push({ abre: ult.fecha.replace(/^(\d\d)/, (h) => String(Math.min(23, Number(h) + 1)).padStart(2, "0")), fecha: "23:59" });
      else { alert("Não há espaço livre para outro horário neste dia. Ajuste os horários existentes."); return; }
    } else if (b.dataset.copiar !== undefined) {
      if (!confirm("Usar este horário em todos os outros dias que estão abertos?")) return;
      for (const outro of semana) if (outro !== d && outro.aberto) outro.faixas = d.faixas.map((f) => ({ ...f }));
    } else return;
    renderSemana();
    marcarAlterado(true);
  }

  // ------------------------------------------------------- datas especiais
  function adicionarData(ev) {
    ev.preventDefault();
    const f = ev.target;
    const erro = $("#hor-data-erro");
    erro.hidden = true;
    const data = f.data.value;
    const fechado = f.tipo.value === "fechado";
    try {
      if (!data) throw new Error("Escolha a data.");
      if (data < hojeSP()) throw new Error("Essa data já passou.");
      if (excecoes.some((e) => e.data === data)) throw new Error("Essa data já está na lista.");
      if (!fechado && (!f.abre.value || !f.fecha.value)) throw new Error("Informe o horário desse dia.");
      excecoes.push({ data, motivo: f.motivo.value.trim(), fechado, faixas: fechado ? [] : [{ abre: f.abre.value, fecha: f.fecha.value }] });
      excecoes.sort((a, b) => a.data.localeCompare(b.data));
      f.reset();
      alternarTipo();
      renderExcecoes();
      marcarAlterado(true);
    } catch (e) {
      erro.textContent = e.message;
      erro.hidden = false;
    }
  }
  function alternarTipo() {
    $("#hor-nova-horas").hidden = $("#hor-nova-data").tipo.value === "fechado";
  }

  async function salvar() {
    const b = $("#hor-salvar");
    const erro = $("#hor-salvar-erro");
    erro.hidden = true;
    b.disabled = true;
    try {
      atualizarStatus(await api("/admin/horario", { method: "PUT", body: JSON.stringify({ semana, excecoes }) }));
      alterado = false;
      await carregar(admin);
      $("#hor-salvo").hidden = false;
      setTimeout(() => { $("#hor-salvo").hidden = true; }, 2500);
    } catch (e) {
      erro.textContent = e.message;
      erro.hidden = false;
    } finally {
      b.disabled = false;
    }
  }

  function iniciar() {
    $("#hor-status").addEventListener("click", (ev) => { const b = ev.target.closest("[data-ajuste]"); if (b) ajustar(b); });
    $("#hor-semana").addEventListener("change", aoMudarSemana);
    $("#hor-semana").addEventListener("click", aoClicarSemana);
    $("#hor-excecoes").addEventListener("click", (ev) => {
      const b = ev.target.closest("[data-excluir-data]");
      if (!b) return;
      excecoes = excecoes.filter((e) => e.data !== b.dataset.excluirData);
      renderExcecoes();
      marcarAlterado(true);
    });
    $("#hor-nova-data").addEventListener("submit", adicionarData);
    $("#hor-nova-data").tipo.addEventListener("change", alternarTipo);
    $("#hor-nova-data").data.min = hojeSP();
    $("#hor-salvar").addEventListener("click", salvar);
    $("#hor-descartar").addEventListener("click", () => { alterado = false; carregar(admin); });
    window.addEventListener("beforeunload", (ev) => { if (alterado) { ev.preventDefault(); ev.returnValue = ""; } });
    alternarTipo();
    setInterval(buscarStatus, 60000); // abre/fecha pelo relógio
  }

  iniciar();
  return { carregar, atualizarStatus, buscarStatus };
})();
