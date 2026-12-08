// Protótipo da central da loja: lê os pedidos do localStorage
// (gravados pela loja no mesmo navegador) e mostra o catálogo.
(function () {
  "use strict";

  const CHAVE_PEDIDOS = "bogota_pedidos";
  const $ = (sel) => document.querySelector(sel);
  const brl = (v) => v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
  const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const normal = (s) => s.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();

  const ETAPAS = [
    { id: "novo", nome: "Novos", proxima: "preparo", acao: "Aceitar" },
    { id: "preparo", nome: "Em preparo", proxima: "saiu", acao: "Saiu p/ entrega" },
    { id: "saiu", nome: "Saiu para entrega", proxima: "entregue", acao: "Entregue" },
    { id: "entregue", nome: "Concluídos", proxima: null },
  ];

  const carregar = () => { try { return JSON.parse(localStorage.getItem(CHAVE_PEDIDOS)) || []; } catch { return []; } };
  const salvar = (p) => localStorage.setItem(CHAVE_PEDIDOS, JSON.stringify(p));
  const hoje = (iso) => new Date(iso).toDateString() === new Date().toDateString();
  const hora = (iso) => new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });

  function cartaoPedido(p, etapa) {
    const end = p.endereco ? `${esc(p.endereco.rua)}, ${esc(p.endereco.bairro)}${p.endereco.complemento ? " · " + esc(p.endereco.complemento) : ""}` : "Retirada na loja";
    const proxima = etapa.proxima && p.tipo === "retirada" && etapa.proxima === "saiu"
      ? { para: "entregue", texto: "Retirado" }
      : etapa.proxima ? { para: etapa.proxima, texto: etapa.acao } : null;
    return `<div class="pedido">
      <div class="pedido-topo"><span>#${p.numero}</span><span>${brl(p.total)}</span></div>
      <small>${hora(p.criadoEm)} · ${esc(p.cliente.nome)} · ${esc(p.cliente.telefone)}</small>
      <ul>${p.itens.map((i) => `<li>${i.qtd}× ${esc(i.nome)}${i.descricao ? ` <small>(${esc(i.descricao)})</small>` : ""}</li>`).join("")}</ul>
      <small>📍 ${end}</small><br>
      <small>💳 ${esc(p.pagamento)}${p.troco ? " · troco para " + esc(p.troco) : ""}</small>
      ${p.obs ? `<br><small>📝 ${esc(p.obs)}</small>` : ""}
      ${proxima || etapa.id !== "entregue" ? `<div class="acoes">
        ${proxima ? `<button type="button" data-num="${p.numero}" data-para="${proxima.para}">${proxima.texto}</button>` : ""}
        ${etapa.id !== "entregue" ? `<button type="button" class="cancelar" data-num="${p.numero}" data-para="cancelado" title="Cancelar">✕</button>` : ""}
      </div>` : ""}
    </div>`;
  }

  function renderPedidos() {
    const pedidos = carregar();
    const doDia = pedidos.filter((p) => hoje(p.criadoEm) && p.status !== "cancelado");
    const fat = doDia.reduce((s, p) => s + p.total, 0);
    $("#i-qtd").textContent = doDia.length;
    $("#i-fat").textContent = brl(fat);
    $("#i-ticket").textContent = brl(doDia.length ? fat / doDia.length : 0);
    $("#i-aberto").textContent = pedidos.filter((p) => ["novo", "preparo", "saiu"].includes(p.status)).length;

    $("#colunas").innerHTML = ETAPAS.map((e) => {
      const lista = pedidos.filter((p) => p.status === e.id && (e.id !== "entregue" || hoje(p.criadoEm))).sort((a, b) => b.numero - a.numero);
      return `<div class="coluna"><h3><span>${e.nome}</span><span>${lista.length}</span></h3>
        ${lista.map((p) => cartaoPedido(p, e)).join("") || `<p class="nota" style="text-align:center">Nenhum pedido</p>`}
      </div>`;
    }).join("");
  }

  document.addEventListener("click", (ev) => {
    const b = ev.target.closest("[data-para]");
    if (b) {
      if (b.dataset.para === "cancelado" && !confirm("Cancelar o pedido #" + b.dataset.num + "?")) return;
      const pedidos = carregar();
      const p = pedidos.find((x) => String(x.numero) === b.dataset.num);
      if (p) { p.status = b.dataset.para; salvar(pedidos); renderPedidos(); }
      return;
    }
    const aba = ev.target.closest("[data-aba]");
    if (aba) {
      document.querySelectorAll("[data-aba]").forEach((x) => x.classList.toggle("ativa", x === aba));
      $("#aba-pedidos").hidden = aba.dataset.aba !== "pedidos";
      $("#aba-produtos").hidden = aba.dataset.aba !== "produtos";
    }
  });

  // Atualiza quando a loja (outra aba) grava um pedido
  window.addEventListener("storage", (e) => { if (e.key === CHAVE_PEDIDOS) renderPedidos(); });
  setInterval(renderPedidos, 30000);
  renderPedidos();

  // ---------- Produtos ----------
  let produtos = [];
  function renderProdutos() {
    const termo = normal($("#p-busca").value.trim());
    const cat = $("#p-cat").value;
    const lista = produtos.filter((p) => (!cat || p.categoria === cat) && (!termo || normal(p.nome + " " + p.descricao).includes(termo)));
    const pend = `<td class="pend">pendente</td>`;
    $("#p-lista").innerHTML = lista.map((p) => `<tr>
      <td>${esc(p.id)}</td>
      <td>${esc(p.nome)}${p.descricao ? ` <small class="nota">${esc(p.descricao)}</small>` : ""}</td>
      <td>${esc(p.categoria)}</td>
      <td class="num">${brl(p.preco)}</td>${pend}${pend}${pend}${pend}
    </tr>`).join("");
    $("#p-contagem").textContent = `${lista.length} de ${produtos.length} produtos`;
  }
  fetch("/dados/produtos.json").then((r) => r.json()).then((d) => {
    produtos = d.produtos;
    $("#p-cat").innerHTML += d.categorias.map((c) => `<option>${esc(c)}</option>`).join("");
    renderProdutos();
  });
  $("#p-busca").addEventListener("input", renderProdutos);
  $("#p-cat").addEventListener("change", renderProdutos);
})();
