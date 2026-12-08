"use strict";
// Horário de funcionamento: semana, datas especiais (feriados) e ajuste manual
// ("pausar pedidos" / "abrir agora"). Tudo no fuso de Santa Maria.
// Um horário que fecha "antes" de abrir (ex.: 18:00 às 02:00) passa da meia-noite.
const { pool } = require("./db");

const FUSO = "America/Sao_Paulo";
const DIAS = ["domingo", "segunda", "terça", "quarta", "quinta", "sexta", "sábado"];
const DIAS_TITULO = ["Domingo", "Segunda", "Terça", "Quarta", "Quinta", "Sexta", "Sábado"];
const MAX_FAIXAS = 3;

// Horário que a loja usava no Delivery VIP
const PADRAO = {
  semana: [0, 1, 2, 3, 4, 5, 6].map((dia) => ({
    dia,
    aberto: true,
    faixas: [dia === 0 || dia === 6 ? { abre: "10:30", fecha: "23:59" } : { abre: "17:00", fecha: "23:59" }],
  })),
  excecoes: [], // { data: "AAAA-MM-DD", motivo, fechado: bool, faixas: [] }
  manual: null, // { estado: "aberto" | "fechado", ate: ISO, motivo }
};

class ErroValidacao extends Error { constructor(m) { super(m); this.status = 400; } }

// ------------------------------------------------------------ tempo local
const DIA_MS = 86400000;
const idxDia = (iso) => Math.round(Date.parse(iso + "T00:00:00Z") / DIA_MS);
const isoDoIdx = (n) => new Date(n * DIA_MS).toISOString().slice(0, 10);
const paraMin = (hhmm) => { const [h, m] = hhmm.split(":").map(Number); return h * 60 + m; };
const hhmm = (min) => `${String(Math.floor(min / 60) % 24).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

// Instante -> "minuto absoluto" no relógio de Santa Maria (dias desde 1970 * 1440 + minuto do dia)
function minutoLocal(data = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", {
    timeZone: FUSO, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(data).map((x) => [x.type, x.value]));
  return idxDia(`${p.year}-${p.month}-${p.day}`) * 1440 + Number(p.hour) * 60 + Number(p.minute);
}
// "Minuto absoluto" local -> instante (Brasil sem horário de verão desde 2019: UTC-3)
const instanteDe = (absMin) => new Date((absMin + 180) * 60000);

// ---------------------------------------------------------------- config
async function config() {
  const { rows } = await pool.query("SELECT valor FROM configuracoes WHERE chave = 'horario'");
  const v = rows[0] ? rows[0].valor : {};
  return {
    semana: Array.isArray(v.semana) && v.semana.length === 7 ? v.semana : PADRAO.semana,
    excecoes: Array.isArray(v.excecoes) ? v.excecoes : [],
    manual: v.manual || null,
  };
}

async function gravar(cfg) {
  await pool.query(
    `INSERT INTO configuracoes (chave, valor, atualizado_em) VALUES ('horario', $1, now())
     ON CONFLICT (chave) DO UPDATE SET valor = EXCLUDED.valor, atualizado_em = now()`, [cfg]);
}

// ------------------------------------------------------------- validação
const HORA = /^([01]\d|2[0-3]):[0-5]\d$/;
function lerFaixas(lista, onde) {
  if (!Array.isArray(lista)) throw new ErroValidacao(`Horários inválidos (${onde}).`);
  if (lista.length > MAX_FAIXAS) throw new ErroValidacao(`No máximo ${MAX_FAIXAS} horários por dia (${onde}).`);
  const faixas = lista.map((f) => {
    if (!f || !HORA.test(f.abre) || !HORA.test(f.fecha)) throw new ErroValidacao(`Use horas no formato 00:00 (${onde}).`);
    if (f.abre === f.fecha) throw new ErroValidacao(`Abre e fecha no mesmo horário (${onde}).`);
    return { abre: f.abre, fecha: f.fecha };
  }).sort((a, b) => a.abre.localeCompare(b.abre));
  const fimDe = (f) => { const i = paraMin(f.abre); let fim = f.fecha === "23:59" ? 1440 : paraMin(f.fecha); if (fim <= i) fim += 1440; return fim; };
  for (let i = 1; i < faixas.length; i++) {
    if (paraMin(faixas[i].abre) < fimDe(faixas[i - 1])) throw new ErroValidacao(`Os horários se sobrepõem (${onde}): ${faixas[i - 1].abre}–${faixas[i - 1].fecha} e ${faixas[i].abre}–${faixas[i].fecha}.`);
  }
  if (faixas.length > 1 && fimDe(faixas[faixas.length - 1]) > 1440 + paraMin(faixas[0].abre)) throw new ErroValidacao(`Os horários se sobrepõem (${onde}).`);
  return faixas;
}

function validar(b) {
  if (!Array.isArray(b.semana) || b.semana.length !== 7) throw new ErroValidacao("Informe os 7 dias da semana.");
  const semana = [0, 1, 2, 3, 4, 5, 6].map((dia) => {
    const d = b.semana.find((x) => Number(x.dia) === dia);
    if (!d) throw new ErroValidacao("Falta um dia da semana.");
    const faixas = lerFaixas(d.faixas || [], DIAS[dia]);
    const aberto = Boolean(d.aberto) && faixas.length > 0;
    return { dia, aberto, faixas };
  });
  const lista = Array.isArray(b.excecoes) ? b.excecoes : [];
  if (lista.length > 100) throw new ErroValidacao("Datas especiais demais.");
  const vistas = new Set();
  const excecoes = lista.map((e) => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(e.data || "") || Number.isNaN(Date.parse(e.data))) throw new ErroValidacao("Data especial inválida.");
    if (vistas.has(e.data)) throw new ErroValidacao(`A data ${e.data.split("-").reverse().join("/")} está repetida.`);
    vistas.add(e.data);
    const motivo = String(e.motivo || "").trim().slice(0, 60);
    const fechado = Boolean(e.fechado);
    const faixas = fechado ? [] : lerFaixas(e.faixas || [], e.data.split("-").reverse().join("/"));
    if (!fechado && !faixas.length) throw new ErroValidacao("Data especial aberta precisa de horário.");
    return { data: e.data, motivo, fechado, faixas };
  }).sort((a, b) => a.data.localeCompare(b.data));
  return { semana, excecoes };
}

// ---------------------------------------------------------------- cálculo
function faixasDoDia(cfg, iDia) {
  const data = isoDoIdx(iDia);
  const ex = cfg.excecoes.find((e) => e.data === data);
  if (ex) return ex.fechado ? [] : ex.faixas;
  const d = cfg.semana[new Date(iDia * DIA_MS).getUTCDay()];
  return d && d.aberto ? d.faixas : [];
}

// Intervalos abertos (minuto absoluto, fim exclusivo) do dia iDia
function intervalos(cfg, iDia) {
  return faixasDoDia(cfg, iDia).map((f) => {
    const ini = paraMin(f.abre);
    let fim = f.fecha === "23:59" ? 1440 : paraMin(f.fecha);
    if (fim <= ini) fim += 1440; // passa da meia-noite
    return { ini: iDia * 1440 + ini, fim: iDia * 1440 + fim, fecha: f.fecha };
  });
}

function textoQuando(absMin, agora) {
  const dias = Math.floor(absMin / 1440) - Math.floor(agora / 1440);
  const hora = hhmm(absMin % 1440);
  if (dias === 0) return `hoje às ${hora}`;
  if (dias === 1) return `amanhã às ${hora}`;
  if (dias < 7) return `${DIAS[new Date(Math.floor(absMin / 1440) * DIA_MS).getUTCDay()]} às ${hora}`;
  return `dia ${isoDoIdx(Math.floor(absMin / 1440)).split("-").reverse().slice(0, 2).join("/")} às ${hora}`;
}

function calcular(cfg, data = new Date()) {
  const agora = minutoLocal(data);
  const hoje = Math.floor(agora / 1440);
  const todos = [];
  for (let d = hoje - 1; d <= hoje + 14; d++) todos.push(...intervalos(cfg, d));
  todos.sort((a, b) => a.ini - b.ini);
  // Junta horários encostados (ex.: 18:00–23:59 e 00:00–02:00 do dia seguinte)
  const juntos = [];
  for (const i of todos) {
    const ult = juntos[juntos.length - 1];
    if (ult && i.ini <= ult.fim) { if (i.fim > ult.fim) { ult.fim = i.fim; ult.fecha = i.fecha; } } else juntos.push({ ...i });
  }
  const atual = juntos.find((i) => i.ini <= agora && agora < i.fim);
  const proxima = (depois) => juntos.find((i) => i.ini > depois) || null;

  // Ajuste manual vale até "ate"
  const m = cfg.manual && Date.parse(cfg.manual.ate) > data.getTime() ? cfg.manual : null;
  const fimManual = m ? minutoLocal(new Date(m.ate)) : null;
  const resp = { aberto: false, texto: "", manual: m ? { estado: m.estado, ate: m.ate, motivo: m.motivo || "" } : null };

  const contemFim = m ? juntos.find((i) => i.ini <= fimManual && fimManual < i.fim) : null;
  if (m && m.estado === "fechado") {
    const volta = contemFim ? fimManual : (proxima(fimManual) || {}).ini;
    resp.texto = volta ? `Fechado no momento · volta ${textoQuando(volta, agora)}` : "Fechado no momento";
    resp.abreEm = volta ? instanteDe(volta).toISOString() : null;
  } else if (m && m.estado === "aberto") {
    resp.aberto = true;
    const fim = contemFim ? contemFim.fim : fimManual;
    resp.texto = `Aberto agora · até ${fim % 1440 === 0 ? "23:59" : hhmm(fim % 1440)}`;
    resp.fechaEm = instanteDe(fim).toISOString();
  } else if (atual) {
    resp.aberto = true;
    resp.texto = `Aberto agora · até ${atual.fecha}`;
    resp.fechaEm = instanteDe(atual.fim).toISOString();
  } else {
    const p = proxima(agora);
    resp.texto = p ? `Fechado · abre ${textoQuando(p.ini, agora)}` : "Fechado";
    resp.abreEm = p ? instanteDe(p.ini).toISOString() : null;
  }
  // Fim do horário normal em andamento (para "fechar até a próxima abertura")
  resp.fimDoTurno = atual ? instanteDe(atual.fim).toISOString() : null;
  return resp;
}

// Texto da semana agrupando dias iguais: "Segunda a sexta: 17:00 às 23:59"
function resumoSemana(cfg) {
  const texto = (d) => (d.aberto && d.faixas.length ? d.faixas.map((f) => `${f.abre} às ${f.fecha}`).join(" e ") : "Fechado");
  const ordem = [1, 2, 3, 4, 5, 6, 0].map((i) => cfg.semana[i]);
  const grupos = [];
  for (const d of ordem) {
    const t = texto(d);
    const g = grupos[grupos.length - 1];
    if (g && g.horario === t) g.fim = d.dia; else grupos.push({ ini: d.dia, fim: d.dia, horario: t });
  }
  return grupos.map((g) => {
    const n = (i) => DIAS_TITULO[i];
    const posI = [1, 2, 3, 4, 5, 6, 0].indexOf(g.ini), posF = [1, 2, 3, 4, 5, 6, 0].indexOf(g.fim);
    const dias = g.ini === g.fim ? n(g.ini) : posF - posI === 1 ? `${n(g.ini)} e ${n(g.fim).toLowerCase()}` : `${n(g.ini)} a ${n(g.fim).toLowerCase()}`;
    return { dias, horario: g.horario };
  });
}

function proximasExcecoes(cfg, dias = 45) {
  const hoje = Math.floor(minutoLocal() / 1440);
  return cfg.excecoes.filter((e) => idxDia(e.data) >= hoje && idxDia(e.data) <= hoje + dias)
    .map((e) => ({ data: e.data, motivo: e.motivo, horario: e.fechado ? "Fechado" : e.faixas.map((f) => `${f.abre} às ${f.fecha}`).join(" e ") }));
}

// ------------------------------------------------------------------ uso
async function status() {
  return calcular(await config());
}

async function publico() {
  const cfg = await config();
  return { ...calcular(cfg), semana: resumoSemana(cfg), especiais: proximasExcecoes(cfg) };
}

async function salvar(b) {
  const atual = await config();
  const novo = { ...validar(b), manual: atual.manual };
  await gravar(novo);
  return novo;
}

// { estado: "fechado"|"aberto", minutos } ou { estado: "fechado", ate: "fimDoTurno" } ou { limpar: true }
async function ajustar(b, quem) {
  const cfg = await config();
  if (b.limpar) {
    cfg.manual = null;
  } else {
    if (!["aberto", "fechado"].includes(b.estado)) throw new ErroValidacao("Ajuste inválido.");
    let ate;
    if (b.ate === "fimDoTurno") {
      const s = calcular(cfg);
      if (!s.fimDoTurno) throw new ErroValidacao("A loja já está fora do horário.");
      ate = new Date(s.fimDoTurno);
    } else {
      const min = Number(b.minutos);
      if (!Number.isInteger(min) || min < 5 || min > 24 * 60) throw new ErroValidacao("Tempo inválido.");
      ate = new Date(Date.now() + min * 60000);
    }
    cfg.manual = { estado: b.estado, ate: ate.toISOString(), motivo: String(b.motivo || "").trim().slice(0, 80), por: quem };
  }
  await gravar(cfg);
  return calcular(cfg);
}

module.exports = { config, status, publico, salvar, ajustar, calcular, resumoSemana, ErroValidacao, _teste: { minutoLocal, instanteDe } };
