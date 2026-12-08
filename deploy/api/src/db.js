"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { Pool, types } = require("pg");
const { hashSenha } = require("./auth");

// NUMERIC vem como texto por padrão; converte para número.
types.setTypeParser(1700, (v) => (v === null ? null : Number(v)));
// DATE vem como texto "AAAA-MM-DD" (sem conversão de fuso).
types.setTypeParser(1082, (v) => v);

const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 10 });

async function esperarBanco(tentativas = 30) {
  for (let i = 1; i <= tentativas; i++) {
    try {
      await pool.query("SELECT 1");
      return;
    } catch (e) {
      if (i === tentativas) throw e;
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

async function migrar() {
  const sql = fs.readFileSync(path.join(__dirname, "schema.sql"), "utf8");
  await pool.query(sql);
}

// Primeira carga: catálogo atual do site (só se o banco estiver vazio).
async function semearProdutos() {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM produtos");
  if (rows[0].n > 0) return;
  const arquivo = path.join(__dirname, "..", "seed", "produtos.json");
  if (!fs.existsSync(arquivo)) return;
  const dados = JSON.parse(fs.readFileSync(arquivo, "utf8"));
  const cliente = await pool.connect();
  try {
    await cliente.query("BEGIN");
    const ids = new Map();
    for (const [i, nome] of dados.categorias.entries()) {
      const r = await cliente.query(
        "INSERT INTO categorias (nome, ordem) VALUES ($1, $2) ON CONFLICT (nome) DO UPDATE SET ordem = EXCLUDED.ordem RETURNING id",
        [nome, i]
      );
      ids.set(nome, r.rows[0].id);
    }
    for (const p of dados.produtos) {
      await cliente.query(
        `INSERT INTO produtos (codigo_origem, nome, descricao, categoria_id, preco, gelada, imagem)
         VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT (codigo_origem) DO NOTHING`,
        [p.id, p.nome, p.descricao, ids.get(p.categoria), p.preco, p.gelada, p.imagem]
      );
    }
    await cliente.query("COMMIT");
    console.log(`Catálogo inicial carregado: ${dados.produtos.length} produtos.`);
  } catch (e) {
    await cliente.query("ROLLBACK");
    throw e;
  } finally {
    cliente.release();
  }
}

// Primeiro usuário: vem das variáveis ADMIN_LOGIN / ADMIN_SENHA.
async function criarAdmin() {
  const { rows } = await pool.query("SELECT count(*)::int AS n FROM usuarios");
  if (rows[0].n > 0) return;
  const login = (process.env.ADMIN_LOGIN || "admin").trim().toLowerCase();
  const senha = process.env.ADMIN_SENHA;
  if (!senha) {
    console.warn("ADMIN_SENHA não definida: nenhum usuário criado.");
    return;
  }
  await pool.query(
    "INSERT INTO usuarios (login, nome, senha_hash, papel) VALUES ($1, $2, $3, 'admin')",
    [login, "Administrador", await hashSenha(senha)]
  );
  console.log(`Usuário administrador "${login}" criado.`);
}

async function iniciar() {
  await esperarBanco();
  await migrar();
  await semearProdutos();
  await criarAdmin();
}

module.exports = { pool, iniciar };
