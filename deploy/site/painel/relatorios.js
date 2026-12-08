// Aba Relatórios da central: pedidos, produtos, clientes e eventos por período,
// com tabela ordenável e planilha para Excel.
window.Relatorios = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const FUSO = "America/Sao_Paulo";
  const hojeSP = () => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date());
  const somarDias = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const POR_PAGINA = 200;

  const STATUS = {
    pedidos: [["validos", "Todos, menos cancelados"], ["todos", "Todos, com cancelados"], ["novo", "Novos"], ["preparo", "Em preparo"],
      ["saiu", "Saiu para entrega"], ["entregue", "Entregues"], ["cancelado", "Cancelados"]],
    eventos: [["", "Todos os status"], ["novo", "Novos"], ["contato", "Em contato"], ["enviado", "Orçamento enviado"], ["fechado", "Fechados"], ["perdido", "Perdidos"]],
  };
  const BUSCA = {
    pedidos: "Buscar por cliente, telefone, bairro ou nº do pedido",
    produtos: "Buscar produto ou categoria",
    clientes: "Buscar por nome ou telefone",
    eventos: "Buscar por cliente, local ou tipo de evento",
  };

  let tipo = "pedidos";
  let rel = null;
  let ordem = null; // { chave, dir }
  let mostrando = POR_PAGINA;
  let req = 0;

  const fmt = {
    brl: (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" }),
    int: (v) => Number(v).toLocaleString("pt-BR"),
    pct: (v) => (Number(v) * 100).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + "%",
    datahora: (v) => { const d = new Date(v); return d.toLocaleDateString("pt-BR", { timeZone: FUSO }) + " " + d.toLocaleTimeString("pt-BR", { timeZone: FUSO, hour: "2-digit", minute: "2-digit" }); },
    data: (v) => new Date(v).toLocaleDateString("pt-BR", { timeZone: FUSO }),
    dia: (v) => { const [a, m, d] = String(v).split("-"); return `${d}/${m}/${a}`; },
  };
  const NUMERICO = new Set(["brl", "int", "pct"]);
  const formatar = (v, t) => (v === null || v === undefined || v === "" ? "" : fmt[t] ? fmt[t](v) : String(v));

  // ------------------------------------------------------------- período
  function intervaloRapido(chave) {
    const hoje = hojeSP();
    if (chave === "hoje") return [hoje, hoje];
    if (chave === "7") return [somarDias(hoje, -6), hoje];
    if (chave === "30") return [somarDias(hoje, -29), hoje];
    if (chave === "mes") return [hoje.slice(0, 8) + "01", hoje];
    if (chave === "ano") return [hoje.slice(0, 5) + "01-01", hoje];
    if (chave === "mesPassado") { const fim = somarDias(hoje.slice(0, 8) + "01", -1); return [fim.slice(0, 8) + "01", fim]; }
    return null;
  }
  function aplicarRapido(chave) {
    document.querySelectorAll("#rel-rapidos button").forEach((b) => b.classList.toggle("ativa", b.dataset.p === chave));
    const iv = intervaloRapido(chave);
    if (iv) { $("#rel-de").value = iv[0]; $("#rel-ate").value = iv[1]; }
  }

  function parametros() {
    const q = new URLSearchParams({ de: $("#rel-de").value, ate: $("#rel-ate").value });
    const busca = $("#rel-busca").value.trim();
    if (busca) q.set("busca", busca);
    if (STATUS[tipo] && $("#rel-status").value) q.set("status", $("#rel-status").value);
    return q;
  }

  function atualizarLinkExcel() {
    const q = parametros();
    q.set("formato", "csv");
    $("#rel-excel").href = `/api/admin/relatorios/${tipo}?${q}`;
  }

  async function carregar() {
    atualizarLinkExcel();
    const meu = ++req;
    $("#rel-contagem").textContent = "Carregando...";
    try {
      const r = await fetch(`/api/admin/relatorios/${tipo}?${parametros()}`, { credentials: "same-origin" });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || "Erro " + r.status);
      if (meu !== req) return; // chegou resposta de um filtro antigo
      rel = corpo;
      mostrando = POR_PAGINA;
      $("#rel-erro").hidden = true;
      render();
    } catch (e) {
      if (meu !== req) return;
      $("#rel-erro").textContent = "Não foi possível carregar o relatório: " + e.message;
      $("#rel-erro").hidden = false;
      $("#rel-contagem").textContent = "";
    }
  }

  // --------------------------------------------------------------- tela
  function linhasOrdenadas() {
    if (!ordem) return rel.linhas;
    const c = rel.colunas.find((x) => x.chave === ordem.chave);
    const num = c && NUMERICO.has(c.tipo);
    const data = c && ["datahora", "data", "dia"].includes(c.tipo);
    return [...rel.linhas].sort((a, b) => {
      const va = a[ordem.chave], vb = b[ordem.chave];
      let r;
      if (num) r = Number(va) - Number(vb);
      else if (data) r = String(va || "").localeCompare(String(vb || ""));
      else r = String(va ?? "").localeCompare(String(vb ?? ""), "pt-BR", { sensitivity: "base", numeric: true });
      return ordem.dir === "asc" ? r : -r;
    });
  }

  const colunasTela = () => rel.colunas.filter((c) => !c.soPlanilha);

  function render() {
    $("#rel-resumo").innerHTML = rel.resumo.map((r) =>
      `<div class="indicador"><span>${esc(r.rotulo)}</span><strong>${esc(formatar(r.valor, r.tipo))}</strong></div>`).join("");
    const colunas = colunasTela();
    $("#rel-cabeca").innerHTML = "<tr>" + colunas.map((c) => {
      const sort = ordem && ordem.chave === c.chave ? ` aria-sort="${ordem.dir === "asc" ? "ascending" : "descending"}"` : "";
      return `<th data-chave="${c.chave}" class="${NUMERICO.has(c.tipo) ? "num" : ""}"${sort} title="Ordenar">${esc(c.titulo.replace(" (R$)", ""))}</th>`;
    }).join("") + "</tr>";
    const linhas = linhasOrdenadas();
    const visiveis = linhas.slice(0, mostrando);
    $("#rel-lista").innerHTML = visiveis.length
      ? visiveis.map((l) => `<tr${l.status === "Cancelado" && tipo === "pedidos" ? ' class="cancelado"' : ""}${l.produtos ? ` title="${esc(l.produtos)}"` : ""}>` + colunas.map((c) => {
        const v = esc(formatar(l[c.chave], c.tipo));
        const cls = NUMERICO.has(c.tipo) ? "num" : c.tipo === "longo" ? "longo" : ["datahora", "data", "dia", "fone"].includes(c.tipo) || c.chave === "telefone" ? "nw" : "";
        return `<td class="${cls}"${c.tipo === "longo" && v.length > 120 ? ` title="${v}"` : ""}>${c.tipo === "longo" && v.length > 160 ? v.slice(0, 157) + "…" : v}</td>`;
      }).join("") + "</tr>").join("")
      : `<tr><td colspan="${colunas.length}" class="nota">Nada encontrado neste período.</td></tr>`;
    const p = rel.periodo;
    $("#rel-contagem").textContent = `${linhas.length.toLocaleString("pt-BR")} ${linhas.length === 1 ? "linha" : "linhas"}`
      + (linhas.length > visiveis.length ? ` (mostrando ${visiveis.length})` : "")
      + ` · ${fmt.dia(p.de)} a ${fmt.dia(p.ate)}`
      + (rel.cortado ? " · limite de 5.000 pedidos atingido: diminua o período" : "")
      + " · a planilha traz todas as linhas";
    $("#rel-mais").hidden = linhas.length <= visiveis.length;
  }

  function trocarTipo(novo) {
    tipo = novo;
    ordem = null;
    document.querySelectorAll("#rel-tipos button").forEach((b) => b.classList.toggle("ativa", b.dataset.r === novo));
    const st = STATUS[tipo];
    $("#rel-status").hidden = !st;
    $("#rel-status").innerHTML = st ? st.map(([v, n]) => `<option value="${v}">${n}</option>`).join("") : "";
    $("#rel-busca").placeholder = BUSCA[tipo];
    $("#rel-busca").value = "";
  }

  function iniciar() {
    $("#rel-de").max = $("#rel-ate").max = hojeSP();
    aplicarRapido("mes");
    trocarTipo("pedidos");
    $("#rel-tipos").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-r]");
      if (!b || b.dataset.r === tipo) return;
      trocarTipo(b.dataset.r);
      carregar();
    });
    $("#rel-rapidos").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-p]");
      if (!b) return;
      aplicarRapido(b.dataset.p);
      carregar();
    });
    for (const id of ["#rel-de", "#rel-ate"]) {
      $(id).addEventListener("change", () => {
        if (!$("#rel-de").value || !$("#rel-ate").value) return;
        aplicarRapido("");
        carregar();
      });
    }
    $("#rel-status").addEventListener("change", carregar);
    let t = null;
    $("#rel-busca").addEventListener("input", () => { clearTimeout(t); t = setTimeout(carregar, 350); });
    $("#rel-cabeca").addEventListener("click", (ev) => {
      const th = ev.target.closest("th[data-chave]");
      if (!th || !rel) return;
      const c = rel.colunas.find((x) => x.chave === th.dataset.chave);
      const inicial = c && (NUMERICO.has(c.tipo) || ["datahora", "data", "dia"].includes(c.tipo)) ? "desc" : "asc";
      ordem = ordem && ordem.chave === th.dataset.chave
        ? { chave: ordem.chave, dir: ordem.dir === "asc" ? "desc" : "asc" }
        : { chave: th.dataset.chave, dir: inicial };
      render();
    });
    $("#rel-mais").addEventListener("click", () => { mostrando += POR_PAGINA * 2; render(); });
  }

  iniciar();
  return { carregar };
})();
