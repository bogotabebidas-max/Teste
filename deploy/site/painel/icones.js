// Ícone de sincronização com o eGestor: logo no meio e setas girando em volta.
// Uso: window.icoEgestor() devolve o SVG; a classe "girando" anima as setas.
(function () {
  "use strict";
  const defs = document.createElement("div");
  defs.innerHTML = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
    <symbol id="eg-logo" viewBox="40 70 320 260" stroke="none">
      <path fill="#e0262f" d="M265 88a112 112 0 1 0 101 160l-62-22a46 46 0 1 1 0-52h-58v40h120a112 112 0 0 0-101-126z"/>
      <path fill="#e0262f" d="M125 118h37v37h-37zM88 155h37v37H88zM125 192h37v37h-37z"/>
      <path fill="#d97500" d="M125 155h37v37h-37zM50 193h38v37z"/>
      <path fill="#fff" d="M162 118h37v37h-37zM162 155h18v74h-18z"/>
    </symbol>
  </defs></svg>`;
  document.body.prepend(defs.firstElementChild);

  window.icoEgestor = (classe = "") => `<svg class="ico-eg ${classe}" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
    <g class="ico-eg-setas" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"><path d="M6.33 15.76A19.5 19.5 0 0 1 41.67 15.76"/><path d="M35.27 12.68L41.67 15.76L43.43 8.87"/><path d="M41.67 32.24A19.5 19.5 0 0 1 6.33 32.24"/><path d="M12.73 35.32L6.33 32.24L4.57 39.13"/></g>
    <circle cx="24" cy="24" r="14.5" fill="#fff" stroke="none"/>
    <use href="#eg-logo" x="11" y="11" width="26" height="26" stroke="none"/>
  </svg>`;

  // Coloca o ícone em todo elemento marcado com data-ico-egestor
  window.aplicarIcoEgestor = (raiz = document) => {
    raiz.querySelectorAll("[data-ico-egestor]:not([data-ico-ok])").forEach((el) => {
      el.insertAdjacentHTML("afterbegin", window.icoEgestor(el.dataset.icoEgestor));
      el.dataset.icoOk = "1";
    });
  };
  window.aplicarIcoEgestor();
})();
