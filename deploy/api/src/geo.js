"use strict";
// Endereço no checkout: busca por CEP (ViaCEP, com BrasilAPI de reserva) e
// endereço a partir da localização do celular (OpenStreetMap / Nominatim).
// As consultas passam pela API para ter cache, tempo limite e um User-Agent
// identificado (exigência do Nominatim), e para já devolver a área de entrega.
const entrega = require("./entrega");

const VIACEP = (process.env.VIACEP_URL || "https://viacep.com.br/ws").replace(/\/$/, "");
const BRASILAPI = (process.env.BRASILAPI_URL || "https://brasilapi.com.br/api/cep/v1").replace(/\/$/, "");
const NOMINATIM = (process.env.NOMINATIM_URL || "https://nominatim.openstreetmap.org").replace(/\/$/, "");
const AGENTE = "BogotaBebidas-Delivery/1.0";

class ErroGeo extends Error { constructor(status, m) { super(m); this.status = status; } }

// Cache simples em memória (CEP não muda; localização arredondada a ~10 m)
const cache = new Map();
function lembrar(chave, valor) {
  if (cache.size > 2000) cache.delete(cache.keys().next().value);
  cache.set(chave, valor);
  return valor;
}

async function buscarJson(url) {
  const r = await fetch(url, { headers: { "User-Agent": AGENTE, Accept: "application/json" }, signal: AbortSignal.timeout(6000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error("HTTP " + r.status);
  return r.json();
}

// ------------------------------------------------- casar com as áreas
const ABREV = [[/\bn\.?\s*sra\.?\b/g, "nossa senhora"], [/\bsra\.?\b/g, "senhora"], [/\bpres\.?\b/g, "presidente"],
  [/\bdr\.?\b/g, "doutor"], [/\bsto\.?\b/g, "santo"], [/\bsta\.?\b/g, "santa"], [/\bvl\.?\b/g, "vila"], [/\bjd\.?\b/g, "jardim"]];
function normalizar(s) {
  let t = String(s || "").normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase();
  for (const [re, por] of ABREV) t = t.replace(re, por);
  return t.replace(/\b(bairro|vila|jardim|parque|loteamento|residencial|conjunto)\b/g, " ")
    .replace(/\b(de|da|do|das|dos|e)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
}

async function acharArea(...nomes) {
  const areas = await entrega.areas(true);
  const alvos = nomes.map(normalizar).filter(Boolean);
  for (const alvo of alvos) {
    const exata = areas.find((a) => normalizar(a.nome) === alvo);
    if (exata) return exata;
  }
  for (const alvo of alvos) {
    // "Camobi" casa com "Camobi - Base Aérea"? Só se for único, para não errar a taxa
    const parecidas = areas.filter((a) => { const n = normalizar(a.nome); return n.startsWith(alvo + " ") || alvo.startsWith(n + " "); });
    if (parecidas.length === 1) return parecidas[0];
  }
  return null;
}

// Só casa bairro de Santa Maria (evita "Centro Histórico" de Porto Alegre virar "Centro")
const daCidade = (b) => !b.cidade || normalizar(b.cidade) === "santa maria";
function resposta(base, area) {
  if (!daCidade(base)) area = null;
  return { ...base, areaId: area ? area.id : null, areaNome: area ? area.nome : "" };
}

// ------------------------------------------------------------- CEP
async function porCep(cepBruto) {
  const cep = String(cepBruto || "").replace(/\D/g, "");
  if (cep.length !== 8) throw new ErroGeo(400, "CEP inválido. Use 8 números.");
  let base = cache.get("cep:" + cep);
  if (!base) {
    let d = null, falhou = false;
    try {
      const v = await buscarJson(`${VIACEP}/${cep}/json/`);
      if (v && !v.erro) d = { rua: v.logradouro, bairro: v.bairro, cidade: v.localidade, uf: v.uf };
    } catch { falhou = true; }
    if (!d) {
      try {
        const v = await buscarJson(`${BRASILAPI}/${cep}`);
        if (v && v.city) d = { rua: v.street, bairro: v.neighborhood, cidade: v.city, uf: v.state };
        falhou = false;
      } catch { /* os dois serviços falharam */ }
    }
    if (!d) {
      if (falhou) throw new ErroGeo(503, "Não deu para consultar o CEP agora. Preencha o endereço à mão.");
      throw new ErroGeo(404, "CEP não encontrado. Confira os números ou preencha o endereço à mão.");
    }
    base = lembrar("cep:" + cep, { cep: cep.slice(0, 5) + "-" + cep.slice(5), rua: d.rua || "", numero: "", bairro: d.bairro || "", cidade: d.cidade || "", uf: d.uf || "" });
  }
  return resposta(base, await acharArea(base.bairro));
}

// ------------------------------------------------------- localização
// Nominatim pede no máximo 1 consulta por segundo: fila simples
let ultima = 0;
async function vez() {
  const espera = ultima + 1100 - Date.now();
  ultima = Math.max(Date.now(), ultima + 1100);
  if (espera > 0) await new Promise((ok) => setTimeout(ok, espera));
}

async function porLocal(lat, lng) {
  lat = Number(lat); lng = Number(lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) throw new ErroGeo(400, "Localização inválida.");
  const chave = `loc:${lat.toFixed(4)},${lng.toFixed(4)}`;
  let base = cache.get(chave);
  if (!base) {
    let d;
    try {
      await vez();
      d = await buscarJson(`${NOMINATIM}/reverse?format=jsonv2&addressdetails=1&zoom=18&accept-language=pt-BR&lat=${lat}&lon=${lng}`);
    } catch {
      throw new ErroGeo(503, "Não deu para achar o endereço agora. Preencha à mão.");
    }
    const a = (d && d.address) || {};
    if (!d || d.error || !a.road) throw new ErroGeo(404, "Não achamos uma rua nesse ponto. Preencha o endereço à mão.");
    const cep = String(a.postcode || "").replace(/\D/g, "");
    base = lembrar(chave, {
      cep: cep.length === 8 ? cep.slice(0, 5) + "-" + cep.slice(5) : "",
      rua: a.road || "",
      numero: a.house_number || "",
      bairro: a.suburb || a.neighbourhood || a.quarter || a.city_district || "",
      cidade: a.city || a.town || a.municipality || a.village || "",
      uf: "",
      // nomes alternativos para tentar casar com as áreas
      _outros: [a.neighbourhood, a.quarter, a.city_district, a.suburb].filter(Boolean),
    });
  }
  const { _outros, ...publico } = base;
  return resposta({ ...publico, lat, lng }, await acharArea(base.bairro, ..._outros));
}

module.exports = { porCep, porLocal, acharArea, normalizar, ErroGeo };
