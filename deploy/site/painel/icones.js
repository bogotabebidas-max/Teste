// Ícone de sincronização com o eGestor: o "e" do eGestor no centro e as
// setas de sincronização em volta (as setas giram enquanto sincroniza).
// O logo foi redesenhado em vetor a partir das medidas da marca.
(function () {
  "use strict";
  const defs = document.createElement("div");
  defs.innerHTML = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><defs>
    <symbol id="eg-logo" viewBox="47 84 310 231">
      <path fill="#de2930" d="M347.3 162.7A112.5 112.5 0 0 0 162.9 118.5H199.5V153.44A62 62 0 0 1 280.4 151.6L238.5 193.5H316.5Z"/>
      <path fill="#de2930" d="M162 156.5H196.8A62 62 0 1 0 294.1 231.5H348.85A112.5 112.5 0 0 1 133.15 231.5H162Z"/>
      <path fill="#de2930" d="M125 118.5h37v38h-37zM87 156.5h37.5v37H87z"/>
      <path fill="#db7300" d="M124.5 156.5H162v37h-37.5zM49.5 193.5h37v37z"/>
    </symbol>
  </defs></svg>`;
  document.body.prepend(defs.firstElementChild);

  window.icoEgestor = (classe = "") => `<svg class="ico-eg ${classe}" viewBox="0 0 48 48" aria-hidden="true" focusable="false">
    <g class="ico-eg-setas"><path d="M7.45 11.07A21 21 0 0 1 39.24 9.56" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M42.13 13.38L41.72 6.32L35.96 9.92Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/><path d="M40.55 36.93A21 21 0 0 1 8.76 38.44" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/><path d="M5.87 34.62L6.28 41.68L12.04 38.08Z" fill="currentColor" stroke="currentColor" stroke-width="1" stroke-linejoin="round"/></g>
    <use href="#eg-logo" x="0.22" y="9.84" width="38" height="28.32" stroke="none"/>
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
