// Módulo Pagamentos da central: configuração do Pix online do checkout.
window.Pagamentos = (function () {
  "use strict";

  const $ = (sel) => document.querySelector(sel);
  const form = $("#pix-form");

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

  function preencher(cfg) {
    form.ativo.checked = cfg.ativo;
    form.chave.value = cfg.chave;
    form.nome.value = cfg.nome;
    form.cidade.value = cfg.cidade;
    $("#pix-tipo").textContent = cfg.tipoChave ? "Tipo da chave: " + cfg.tipoChave : "";
  }

  async function carregar() {
    $("#pix-erro").hidden = true;
    try { preencher(await api("/admin/pix")); } catch (e) { mostrarErro(e.message); }
  }

  function mostrarErro(msg) {
    $("#pix-erro").textContent = msg;
    $("#pix-erro").hidden = false;
  }

  async function salvar(ev) {
    ev.preventDefault();
    $("#pix-erro").hidden = true;
    const botao = form.querySelector("[type=submit]");
    botao.disabled = true;
    try {
      preencher(await api("/admin/pix", { method: "PUT", body: JSON.stringify({
        ativo: form.ativo.checked, chave: form.chave.value, nome: form.nome.value, cidade: form.cidade.value, modo: "manual",
      }) }));
      $("#pix-salvo").hidden = false;
      setTimeout(() => { $("#pix-salvo").hidden = true; }, 2500);
    } catch (e) {
      mostrarErro(e.message);
    } finally {
      botao.disabled = false;
    }
  }

  async function testar() {
    $("#pix-erro").hidden = true;
    try {
      const { copiaECola } = await api("/admin/pix/teste");
      const qr = qrcode(0, "M");
      qr.addData(copiaECola);
      qr.make();
      $("#pix-teste-qr").innerHTML = qr.createSvgTag({ cellSize: 5, margin: 2, scalable: true });
      $("#pix-teste-codigo").value = copiaECola;
      $("#pix-teste").hidden = false;
    } catch (e) {
      mostrarErro(e.message);
    }
  }

  form.addEventListener("submit", salvar);
  $("#pix-testar").addEventListener("click", testar);
  return { carregar };
})();
