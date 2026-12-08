// Aba Dashboard da central: indicadores, gráficos e rankings do período.
// Gráficos em SVG puro (sem bibliotecas). Uma série por gráfico, na cor da marca.
window.Dashboard = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const brl = (v) => Number(v).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const inteiro = (v) => Number(v).toLocaleString("pt-BR");
  const compacto = (v) => Number(v).toLocaleString("pt-BR", { notation: "compact", maximumFractionDigits: 1 });
  const pct = (v) => Math.round(v * 100) + "%";
  const SEMANA = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
  const SEMANA_CURTA = ["Dom", "Seg", "Ter", "Qua", "Qui", "Sex", "Sáb"];
  const NOME_TIPO = { entrega: "Entrega", retirada: "Retirada na loja" };
  const NOME_CANAL = { delivery: "Site (delivery)" };
  const NOME_ORC = { novo: "Novos", contato: "Em contato", enviado: "Orçamento enviado", fechado: "Fechados", perdido: "Perdidos" };
  const ETIQUETA_ORC = { novo: "Novo", contato: "Em contato", enviado: "Orçamento enviado", fechado: "Fechado" };

  const FUSO = "America/Sao_Paulo";
  const hojeSP = () => new Intl.DateTimeFormat("en-CA", { timeZone: FUSO }).format(new Date());
  const somarDias = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86400000).toISOString().slice(0, 10);
  const dataCurta = (iso) => { const [, m, d] = iso.split("-"); return `${d}/${m}`; };
  const dataLonga = (iso) => new Date(iso + "T12:00:00").toLocaleDateString("pt-BR", { weekday: "short", day: "2-digit", month: "2-digit" });
  const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit", timeZone: FUSO });

  let dados = null;
  let medida = "valor"; // "valor" (faturamento) ou "pedidos"
  let rapido = "30";
  let carregando = false;
  let pendente = false;

  // ------------------------------------------------------------ período
  function intervaloRapido(chave) {
    const hoje = hojeSP();
    if (chave === "hoje") return [hoje, hoje];
    if (chave === "7") return [somarDias(hoje, -6), hoje];
    if (chave === "30") return [somarDias(hoje, -29), hoje];
    if (chave === "90") return [somarDias(hoje, -89), hoje];
    if (chave === "mes") return [hoje.slice(0, 8) + "01", hoje];
    if (chave === "mesPassado") {
      const fim = somarDias(hoje.slice(0, 8) + "01", -1);
      return [fim.slice(0, 8) + "01", fim];
    }
    return null;
  }

  function nomeAnterior() {
    const p = dados.periodo;
    if (rapido === "hoje") return "ontem";
    if (rapido === "mes" || rapido === "mesPassado") return "mês anterior";
    return p.dias === 1 ? "dia anterior" : `${p.dias} dias anteriores`;
  }

  async function carregar() {
    if (carregando) { pendente = true; return; }
    carregando = true;
    const de = $("#dash-de").value, ate = $("#dash-ate").value;
    try {
      const r = await fetch(`/api/admin/dashboard?de=${de}&ate=${ate}`, { credentials: "same-origin" });
      const corpo = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(corpo.erro || "Erro " + r.status);
      dados = corpo;
      render();
      $("#dash-erro").hidden = true;
    } catch (e) {
      $("#dash-erro").textContent = "Não foi possível carregar o dashboard: " + e.message;
      $("#dash-erro").hidden = false;
    } finally {
      carregando = false;
      if (pendente) { pendente = false; carregar(); }
    }
  }

  // Chamado quando chega/muda um pedido: atualiza sem pesar (no máximo a cada 5 s)
  let timerAtualizar = null;
  function atualizarEmBreve() {
    if ($("#aba-dashboard").hidden || timerAtualizar) return;
    timerAtualizar = setTimeout(() => { timerAtualizar = null; carregar(); }, 5000);
  }

  // ---------------------------------------------------------- indicadores
  function variacao(atual, antes, subirEhBom = true) {
    if (!antes && !atual) return `<small class="dash-var">igual ao período anterior</small>`;
    if (!antes) return `<small class="dash-var">sem vendas no período anterior</small>`;
    const v = (atual - antes) / antes;
    if (Math.abs(v) < 0.005) return `<small class="dash-var">= ${nomeAnterior()}</small>`;
    const bom = (v > 0) === subirEhBom;
    return `<small class="dash-var ${bom ? "bom" : "ruim"}">${v > 0 ? "▲" : "▼"} ${pct(Math.abs(v))} <span>vs ${nomeAnterior()}</span></small>`;
  }

  function renderIndicadores() {
    const a = dados.resumo, b = dados.anterior;
    const cartoes = [
      ["Faturamento", brl(a.faturamento), variacao(a.faturamento, b.faturamento), "Soma dos pedidos não cancelados, com taxa de entrega"],
      ["Pedidos", inteiro(a.pedidos), variacao(a.pedidos, b.pedidos), "Pedidos não cancelados"],
      ["Ticket médio", brl(a.ticket), variacao(a.ticket, b.ticket), "Faturamento ÷ pedidos"],
      ["Clientes", inteiro(a.clientes), `<small class="dash-var">${inteiro(a.novosClientes)} ${a.novosClientes === 1 ? "novo" : "novos"} no período</small>`, "Clientes diferentes (pelo telefone). Novo = primeiro pedido feito neste período"],
      ["Taxas de entrega", brl(a.taxas), variacao(a.taxas, b.taxas), "Valor cobrado de entrega nos pedidos"],
      ["Cancelados", inteiro(a.cancelados), variacao(a.cancelados, b.cancelados, false), "Pedidos cancelados no período"],
    ];
    $("#dash-indicadores").innerHTML = cartoes.map(([rot, valor, extra, dica]) =>
      `<div class="indicador" title="${esc(dica)}"><span>${rot}</span><strong>${valor}</strong>${extra}</div>`).join("");
  }

  // ------------------------------------------------------------- gráficos
  const COR = "#003893";
  const fmtMedida = (v) => (medida === "valor" ? brl(v) : `${inteiro(v)} ${v === 1 ? "pedido" : "pedidos"}`);

  // Escala "redonda" para o eixo Y
  function escala(max) {
    if (max <= 0) return { topo: medida === "valor" ? 100 : 4, passo: medida === "valor" ? 25 : 1 };
    const bruto = max / 4;
    const mag = Math.pow(10, Math.floor(Math.log10(bruto)));
    let passo = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((p) => p >= bruto);
    if (medida === "pedidos") passo = Math.max(1, Math.ceil(passo));
    return { topo: Math.ceil(max / passo) * passo, passo };
  }
  const rotuloY = (v) => (medida === "valor" ? (v >= 10000 ? "R$ " + compacto(v) : "R$ " + inteiro(v)) : inteiro(v));

  function eixoY(svg, larg, alt, m, esc_) {
    let g = "";
    for (let v = 0; v <= esc_.topo + 1e-9; v += esc_.passo) {
      const y = m.t + (alt - m.t - m.b) * (1 - v / esc_.topo);
      g += `<line x1="${m.l}" x2="${larg - m.r}" y1="${y}" y2="${y}" class="grade"/>`
        + `<text x="${m.l - 8}" y="${y + 4}" text-anchor="end" class="eixo">${rotuloY(v)}</text>`;
    }
    return g;
  }

  // Linha com área (vendas por dia) + mira e dica ao passar o mouse
  function graficoLinha(caixa, pontos, rotulo, dica) {
    const larg = Math.max(caixa.clientWidth, 280), alt = 240;
    const m = { t: 14, r: 16, b: 28, l: medida === "valor" ? 64 : 36 };
    const valores = pontos.map((p) => p[medida]);
    const esc_ = escala(Math.max(...valores));
    const n = pontos.length;
    const x = (i) => m.l + (n === 1 ? (larg - m.l - m.r) / 2 : (i * (larg - m.l - m.r)) / (n - 1));
    const y = (v) => m.t + (alt - m.t - m.b) * (1 - v / esc_.topo);
    const linha = pontos.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p[medida]).toFixed(1)}`).join("");
    const area = `${linha}L${x(n - 1).toFixed(1)},${y(0)}L${x(0).toFixed(1)},${y(0)}Z`;
    // Rótulos do eixo X: no máximo ~8, sem encavalar
    const cada = Math.max(1, Math.ceil(n / Math.max(2, Math.floor((larg - m.l - m.r) / 70))));
    let rotX = "";
    pontos.forEach((p, i) => { if (i % cada === 0 || i === n - 1 && (n - 1) % cada > cada / 2) rotX += `<text x="${x(i)}" y="${alt - 8}" text-anchor="middle" class="eixo">${rotulo(p)}</text>`; });
    const iMax = valores.indexOf(Math.max(...valores));
    const destaque = valores[iMax] > 0
      ? `<text x="${Math.min(Math.max(x(iMax), m.l + 30), larg - m.r - 30)}" y="${y(valores[iMax]) - 10}" text-anchor="middle" class="rotulo-valor">${medida === "valor" ? brl(valores[iMax]) : inteiro(valores[iMax])}</text>` : "";
    caixa.innerHTML = `<svg viewBox="0 0 ${larg} ${alt}" width="${larg}" height="${alt}" role="img" aria-label="${esc($("#dash-titulo-dia").textContent)}">
      ${eixoY(null, larg, alt, m, esc_)}
      <line x1="${m.l}" x2="${larg - m.r}" y1="${y(0)}" y2="${y(0)}" class="base"/>
      <path d="${area}" fill="${COR}" fill-opacity=".1"/>
      <path d="${linha}" fill="none" stroke="${COR}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      ${n <= 45 ? pontos.map((p, i) => p[medida] > 0 ? `<circle cx="${x(i)}" cy="${y(p[medida])}" r="3" fill="${COR}" stroke="#fff" stroke-width="2"/>` : "").join("") : ""}
      ${destaque}${rotX}
      <line class="mira" x1="0" x2="0" y1="${m.t}" y2="${y(0)}" visibility="hidden"/>
      <circle class="mira-ponto" r="5" fill="${COR}" stroke="#fff" stroke-width="2" visibility="hidden"/>
      <rect x="${m.l}" y="0" width="${larg - m.l - m.r}" height="${alt}" fill="transparent" class="alvo"/>
    </svg><div class="dash-dica" hidden></div>`;
    const svg = caixa.querySelector("svg"), mira = svg.querySelector(".mira"), pt = svg.querySelector(".mira-ponto"), tip = caixa.querySelector(".dash-dica");
    const mostrar = (i) => {
      const p = pontos[i];
      mira.setAttribute("x1", x(i)); mira.setAttribute("x2", x(i)); mira.setAttribute("visibility", "visible");
      pt.setAttribute("cx", x(i)); pt.setAttribute("cy", y(p[medida])); pt.setAttribute("visibility", "visible");
      tip.innerHTML = dica(p);
      tip.hidden = false;
      const esquerda = x(i) + 12 + tip.offsetWidth > larg ? x(i) - 12 - tip.offsetWidth : x(i) + 12;
      tip.style.left = Math.max(0, esquerda) + "px";
      tip.style.top = "8px";
    };
    const esconder = () => { mira.setAttribute("visibility", "hidden"); pt.setAttribute("visibility", "hidden"); tip.hidden = true; };
    svg.querySelector(".alvo").addEventListener("pointermove", (ev) => {
      const r = svg.getBoundingClientRect();
      const px = ((ev.clientX - r.left) / r.width) * larg;
      const i = n === 1 ? 0 : Math.round(((px - m.l) / (larg - m.l - m.r)) * (n - 1));
      mostrar(Math.min(n - 1, Math.max(0, i)));
    });
    svg.querySelector(".alvo").addEventListener("pointerleave", esconder);
  }

  // Colunas (por horário / por dia da semana)
  function graficoColunas(caixa, pontos, rotulo, dica, rotuloCada = 1) {
    const larg = Math.max(caixa.clientWidth, 260), alt = 200;
    const m = { t: 14, r: 8, b: 26, l: medida === "valor" ? 60 : 32 };
    const valores = pontos.map((p) => p[medida]);
    const esc_ = escala(Math.max(...valores));
    const n = pontos.length, faixa = (larg - m.l - m.r) / n;
    const w = Math.min(24, Math.max(4, faixa - 2));
    rotuloCada = Math.max(rotuloCada, Math.ceil(34 / faixa));
    const y = (v) => m.t + (alt - m.t - m.b) * (1 - v / esc_.topo);
    const base = y(0);
    let barras = "", rot = "";
    pontos.forEach((p, i) => {
      const cx = m.l + faixa * i + faixa / 2, v = p[medida];
      const h = base - y(v), raio = Math.min(4, h, w / 2);
      if (v > 0) {
        // Ponta arredondada de 4px, base reta
        const x0 = cx - w / 2, x1 = cx + w / 2, yt = y(v);
        barras += `<path d="M${x0},${base}V${yt + raio}Q${x0},${yt} ${x0 + raio},${yt}H${x1 - raio}Q${x1},${yt} ${x1},${yt + raio}V${base}Z" fill="${COR}"/>`;
      }
      barras += `<rect x="${m.l + faixa * i}" y="${m.t}" width="${faixa}" height="${base - m.t}" fill="transparent" class="alvo" data-i="${i}"/>`;
      if (i % rotuloCada === 0) rot += `<text x="${cx}" y="${alt - 8}" text-anchor="middle" class="eixo">${rotulo(p)}</text>`;
    });
    caixa.innerHTML = `<svg viewBox="0 0 ${larg} ${alt}" width="${larg}" height="${alt}" role="img">
      ${eixoY(null, larg, alt, m, esc_)}
      <line x1="${m.l}" x2="${larg - m.r}" y1="${base}" y2="${base}" class="base"/>
      ${barras}${rot}</svg><div class="dash-dica" hidden></div>`;
    const svg = caixa.querySelector("svg"), tip = caixa.querySelector(".dash-dica");
    svg.addEventListener("pointermove", (ev) => {
      const alvo = ev.target.closest(".alvo");
      if (!alvo) { tip.hidden = true; return; }
      const i = Number(alvo.dataset.i);
      tip.innerHTML = dica(pontos[i]);
      tip.hidden = false;
      const cx = m.l + faixa * i + faixa / 2;
      tip.style.left = Math.max(0, cx + 12 + tip.offsetWidth > larg ? cx - 12 - tip.offsetWidth : cx + 12) + "px";
      tip.style.top = "8px";
    });
    svg.addEventListener("pointerleave", () => { tip.hidden = true; });
  }

  const dicaPadrao = (titulo, p) => `<strong>${titulo}</strong><br>${brl(p.valor)}<br>${inteiro(p.pedidos)} ${p.pedidos === 1 ? "pedido" : "pedidos"}`
    + (p.pedidos ? `<br><span>ticket ${brl(p.valor / p.pedidos)}</span>` : "");

  function renderGraficos() {
    const umDia = dados.periodo.dias === 1;
    $("#dash-card-dia").hidden = umDia;
    $("#dash-card-semana").hidden = dados.periodo.dias < 7;
    $("#dash-titulo-dia").textContent = medida === "valor" ? "Faturamento por dia" : "Pedidos por dia";
    $("#dash-titulo-hora").textContent = medida === "valor" ? "Faturamento por horário" : "Pedidos por horário";
    $("#dash-titulo-semana").textContent = medida === "valor" ? "Faturamento por dia da semana" : "Pedidos por dia da semana";
    if (!umDia) {
      graficoLinha($("#dash-g-dia"), dados.porDia, (p) => dataCurta(p.dia), (p) => dicaPadrao(dataLonga(p.dia), p));
      $("#dash-t-dia").innerHTML = `<table><thead><tr><th>Dia</th><th class="num">Pedidos</th><th class="num">Faturamento</th></tr></thead><tbody>`
        + dados.porDia.map((p) => `<tr><td>${dataLonga(p.dia)}</td><td class="num">${inteiro(p.pedidos)}</td><td class="num">${brl(p.valor)}</td></tr>`).join("")
        + `</tbody></table>`;
    }
    // Horário: mostra só a faixa com movimento (com 1 h de folga), mínimo 08h–23h
    const comVenda = dados.porHora.filter((h) => h.pedidos > 0).map((h) => h.hora);
    const ini = Math.min(8, comVenda.length ? Math.max(0, Math.min(...comVenda) - 1) : 8);
    const fim = Math.max(23, comVenda.length ? Math.max(...comVenda) : 23);
    const horas = dados.porHora.filter((h) => h.hora >= ini && h.hora <= fim);
    graficoColunas($("#dash-g-hora"), horas, (p) => String(p.hora).padStart(2, "0") + "h",
      (p) => dicaPadrao(`${String(p.hora).padStart(2, "0")}h às ${String(p.hora).padStart(2, "0")}h59`, p), horas.length > 12 ? 2 : 1);
    // Semana começando na segunda
    const semana = [1, 2, 3, 4, 5, 6, 0].map((d) => dados.porDiaSemana[d]);
    graficoColunas($("#dash-g-semana"), semana, (p) => SEMANA_CURTA[p.dia], (p) => dicaPadrao(SEMANA[p.dia], p));
  }

  // ------------------------------------------------------------- listas
  // Barras horizontais com o número na ponta (um número só)
  function listaBarras(itens, nome, valorFmt, valor, detalhe) {
    if (!itens.length) return `<p class="nota">Sem vendas no período.</p>`;
    const max = Math.max(...itens.map(valor)) || 1;
    return `<ol class="dash-barras">` + itens.map((it) => `
      <li title="${esc(detalhe(it))}">
        <div class="dash-barras-nome"><span>${nome(it)}</span><small>${esc(detalhe(it))}</small></div>
        <div class="dash-barras-linha"><i style="width:${Math.max(1, (valor(it) / max) * 100)}%"></i><b>${valorFmt(it)}</b></div>
      </li>`).join("") + `</ol>`;
  }

  function fatias(itens, nomes) {
    const total = itens.reduce((s, i) => s + i.valor, 0) || 1;
    return listaBarras(itens, (i) => esc(nomes[i.nome] || i.nome), (i) => pct(i.valor / total), (i) => i.valor,
      (i) => `${brl(i.valor)} · ${inteiro(i.pedidos)} ${i.pedidos === 1 ? "pedido" : "pedidos"}`);
  }

  function renderListas() {
    $("#dash-produtos").innerHTML = listaBarras(dados.produtos,
      (p) => esc(p.nome) + (p.descricao ? ` <em>${esc(p.descricao)}</em>` : ""),
      (p) => brl(p.valor), (p) => p.valor,
      (p) => `${inteiro(p.qtd)} ${p.qtd === 1 ? "unidade" : "unidades"} em ${inteiro(p.pedidos)} ${p.pedidos === 1 ? "pedido" : "pedidos"}`);

    $("#dash-clientes").innerHTML = dados.clientes.length ? `<table class="dash-tabela"><thead><tr><th>Cliente</th><th class="num">Pedidos</th><th class="num">Total</th><th>Último</th><th></th></tr></thead><tbody>`
      + dados.clientes.map((c) => {
        const fone = String(c.telefone).replace(/\D/g, "");
        const whats = fone.length >= 10 ? `<a class="dash-whats" target="_blank" rel="noopener" href="https://wa.me/55${fone.replace(/^55(?=\d{10,11}$)/, "")}" title="Abrir no WhatsApp">WhatsApp</a>` : "";
        return `<tr><td><strong>${esc(c.nome)}</strong><br><small>${esc(c.telefone)}</small></td><td class="num">${inteiro(c.pedidos)}</td><td class="num">${brl(c.valor)}</td>`
          + `<td><small>${new Date(c.ultimo).toLocaleDateString("pt-BR", { timeZone: FUSO })} ${hora(c.ultimo)}</small></td><td>${whats}</td></tr>`;
      }).join("") + `</tbody></table>` : `<p class="nota">Sem vendas no período.</p>`;

    $("#dash-pagamentos").innerHTML = fatias(dados.pagamentos, {});
    $("#dash-tipos").innerHTML = fatias(dados.tipos, NOME_TIPO);
    $("#dash-canais").innerHTML = fatias(dados.canais, NOME_CANAL);
    $("#dash-bairros").innerHTML = listaBarras(dados.bairros, (b) => esc(b.nome.replace(/ (D[aeo]s?|E) /g, (x) => x.toLowerCase())),
      (b) => inteiro(b.pedidos), (b) => b.pedidos,
      (b) => `${brl(b.valor)} · taxas ${brl(b.taxas)}`);

    const o = dados.orcamentos;
    const fechados = o.porStatus.fechado || 0;
    $("#dash-eventos").innerHTML = `
      <div class="dash-mini">
        <div><span>Pedidos de orçamento</span><strong>${inteiro(o.recebidos)}</strong></div>
        <div><span>Fechados</span><strong>${inteiro(fechados)}</strong></div>
        <div><span>Aproveitamento</span><strong>${o.recebidos ? pct(fechados / o.recebidos) : "–"}</strong></div>
      </div>
      ${o.recebidos ? `<p class="nota">${Object.entries(NOME_ORC).filter(([k]) => o.porStatus[k]).map(([k, n]) => `${n}: ${o.porStatus[k]}`).join(" · ")}</p>` : ""}
      <h4>Próximos eventos</h4>
      ${o.proximos.length ? `<ul class="dash-proximos">${o.proximos.map((e) => `<li><b>${dataLonga(e.data_evento)}</b> ${esc(e.tipo_evento)} · ${esc(e.nome)} · ${inteiro(e.convidados)} pessoas <span class="dash-st st-${e.status}">${ETIQUETA_ORC[e.status]}</span></li>`).join("")}</ul>`
        : `<p class="nota">Nenhum evento marcado.</p>`}`;
  }

  function render() {
    if (!dados) return;
    renderIndicadores();
    renderGraficos();
    renderListas();
    const p = dados.periodo;
    $("#dash-periodo").textContent = (p.de === p.ate ? `${dataLonga(p.de)}` : `${dataLonga(p.de)} a ${dataLonga(p.ate)} (${p.dias} dias)`)
      + ` · atualizado às ${hora(dados.atualizadoEm)}`;
  }

  // ------------------------------------------------------------- controles
  function aplicarRapido(chave) {
    rapido = chave;
    document.querySelectorAll("#dash-rapidos button").forEach((b) => b.classList.toggle("ativa", b.dataset.p === chave));
    const iv = intervaloRapido(chave);
    if (iv) { $("#dash-de").value = iv[0]; $("#dash-ate").value = iv[1]; }
  }

  function iniciar() {
    aplicarRapido("30");
    $("#dash-de").max = $("#dash-ate").max = hojeSP();
    $("#dash-rapidos").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-p]");
      if (!b) return;
      aplicarRapido(b.dataset.p);
      carregar();
    });
    for (const id of ["#dash-de", "#dash-ate"]) {
      $(id).addEventListener("change", () => {
        if (!$("#dash-de").value || !$("#dash-ate").value) return;
        aplicarRapido("");
        carregar();
      });
    }
    $("#dash-medida").addEventListener("click", (ev) => {
      const b = ev.target.closest("button[data-m]");
      if (!b) return;
      medida = b.dataset.m;
      document.querySelectorAll("#dash-medida button").forEach((x) => x.classList.toggle("ativa", x === b));
      renderGraficos();
    });
    let t = null;
    window.addEventListener("resize", () => { clearTimeout(t); t = setTimeout(() => { if (dados && !$("#aba-dashboard").hidden) renderGraficos(); }, 150); });
  }

  iniciar();
  return { carregar, atualizarEmBreve };
})();
