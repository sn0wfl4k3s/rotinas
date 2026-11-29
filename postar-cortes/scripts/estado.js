#!/usr/bin/env node
/** Histórico de episódios e cortes já publicados, em state/publicados.json. */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const STATE_FILE = process.env.ESTADO_FILE || path.join(__dirname, "..", "state", "publicados.json");
export const MAX_CHAVES = 200;

export function normalizar(texto) {
  return String(texto || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function carregar(file = STATE_FILE) {
  let bruto;
  try {
    bruto = fs.readFileSync(file, "utf-8");
  } catch (e) {
    if (e.code === "ENOENT") return [];
    throw e;
  }
  const dados = JSON.parse(bruto);
  return Array.isArray(dados.chaves) ? dados.chaves : [];
}

export function salvar(chaves, file = STATE_FILE) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporario = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(temporario, JSON.stringify({ chaves: chaves.slice(-MAX_CHAVES) }, null, 2));
  fs.renameSync(temporario, file);
}

export function chaveEpisodio(guid) {
  return `ep:${normalizar(guid)}`;
}

export function chaveCorte(guid, inicio) {
  return `corte:${normalizar(guid)}:${Math.round(Number(inicio) * 10)}`;
}

export function jaVisto(chaves, chave) {
  return (chaves || []).includes(chave);
}

export function adicionar(chaves, chave) {
  if (jaVisto(chaves, chave)) return [...chaves];
  return [...chaves, chave].slice(-MAX_CHAVES);
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      episodio: { type: "string" },
      corte: { type: "string" },
      inicio: { type: "string" },
      arquivo: { type: "string" },
    },
  });
  const file = a.arquivo || STATE_FILE;
  let chaves = carregar(file);
  const novas = [];
  if (a.episodio) {
    const chave = chaveEpisodio(a.episodio);
    if (!jaVisto(chaves, chave)) { chaves = adicionar(chaves, chave); novas.push(chave); }
  }
  if (a.corte) {
    if (a.inicio === undefined) throw new Error("--corte exige --inicio");
    const inicio = Number(a.inicio);
    if (!Number.isFinite(inicio)) throw new Error("--inicio inválido");
    const chave = chaveCorte(a.corte, inicio);
    if (!jaVisto(chaves, chave)) { chaves = adicionar(chaves, chave); novas.push(chave); }
  }
  if (!novas.length) throw new Error("nada para registrar: use --episodio ou --corte com --inicio");
  salvar(chaves, file);
  console.log(JSON.stringify({ adicionadas: novas, total: Math.min(chaves.length, MAX_CHAVES) }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ERRO: ${e.message}`); process.exit(3); });
}
