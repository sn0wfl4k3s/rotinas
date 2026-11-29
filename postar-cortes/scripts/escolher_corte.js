#!/usr/bin/env node
/** Escolhe, via LLM, o trecho com maior potencial viral dentro da transcrição. */
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chamarLLM } from "./llm.js";
import { carregar, chaveCorte } from "./estado.js";

export const MIN_DURACAO = 20;
export const MAX_DURACAO = 60;
export const ALVO_DURACAO = 45;
export const MAX_CANDIDATOS = 12;

const arredondar = (n) => Math.round(Number(n) * 100) / 100;

export function sanearGancho(texto) {
  return String(texto || "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 140);
}

function linhaUnica(texto, limite = 120) {
  return String(texto || "").replace(/\s+/g, " ").trim().slice(0, limite);
}

function janelaEm(words, indice) {
  const inicioAlvo = Number(words[indice].start);
  let fimIndice = indice;
  while (fimIndice + 1 < words.length && Number(words[fimIndice + 1].end) - inicioAlvo < ALVO_DURACAO) {
    fimIndice += 1;
  }
  let inicioIndice = indice;
  while (
    inicioIndice > 0 &&
    Number(words[fimIndice].end) - Number(words[inicioIndice].start) < MIN_DURACAO
  ) {
    inicioIndice -= 1;
  }
  const inicio = Number(words[inicioIndice].start);
  const fim = Number(words[fimIndice].end);
  if (!Number.isFinite(inicio) || !Number.isFinite(fim)) return null;
  if (fim - inicio < MIN_DURACAO || fim - inicio > MAX_DURACAO) return null;
  return { inicioIndice, fimIndice, inicio, fim };
}

export function montarCandidatos(words) {
  if (!Array.isArray(words) || !words.length) throw new Error("transcrição sem palavras");
  const candidatos = [];
  const usados = new Set();
  const quantidade = Math.min(MAX_CANDIDATOS, words.length);
  for (let k = 0; k < quantidade; k += 1) {
    const indice = Math.floor((k * (words.length - 1)) / Math.max(1, quantidade - 1));
    const janela = janelaEm(words, indice);
    if (!janela) continue;
    const inicio = arredondar(janela.inicio);
    if (usados.has(inicio)) continue;
    usados.add(inicio);
    const texto = words
      .slice(janela.inicioIndice, janela.fimIndice + 1)
      .map((w) => w.text).join(" ").replace(/\s+/g, " ").trim().slice(0, 700);
    candidatos.push({
      indice: candidatos.length,
      inicio,
      fim: arredondar(janela.fim),
      texto,
    });
  }
  if (!candidatos.length) throw new Error("episódio curto demais para um corte de 20s");
  return candidatos;
}

export function extrairEscolha(bruto, candidatos) {
  const texto = String(bruto || "").replace(/^```(?:json)?/m, "").replace(/```$/m, "").trim();
  const dados = JSON.parse(texto);
  const indice = Number(dados.indice);
  if (!Number.isInteger(indice) || indice < 0 || indice >= candidatos.length) {
    throw new Error("LLM devolveu índice de corte inválido");
  }
  const c = candidatos[indice];
  const gancho = sanearGancho(dados.gancho || c.texto);
  if (!gancho) throw new Error("LLM devolveu gancho vazio");
  return { inicio: c.inicio, fim: c.fim, gancho, trecho: c.texto };
}

export function montarPrompt(tituloEpisodio, candidatos) {
  const lista = candidatos
    .map((c) => `[${c.indice}] ${c.inicio}s-${c.fim}s: ${c.texto}`)
    .join("\n");
  return `Você edita cortes virais de podcast para YouTube Shorts em pt-BR.
Episódio: ${tituloEpisodio || "(sem título)"}

Trechos candidatos (índice, tempo e fala exata):
${lista}

Escolha UM trecho com maior potencial de prender quem está passando: revelação, contradição, emoção, número surpreendente ou opinião forte. Use só o que está na fala; não invente contexto.

Responda APENAS com JSON válido, sem markdown:
{"indice": 0, "gancho": "frase curta de 8 a 15 palavras que resume o impacto"}`;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      transcricao: { type: "string" },
      titulo: { type: "string", default: "" },
      guid: { type: "string", default: "" },
      estado: { type: "string" },
    },
  });
  if (!a.transcricao) throw new Error("--transcricao é obrigatório");
  const transcricao = JSON.parse(fs.readFileSync(a.transcricao, "utf-8"));
  const vistos = a.estado ? carregar(a.estado) : carregar();
  const disponiveis = montarCandidatos(transcricao.words)
    .filter((c) => !a.guid || !vistos.includes(chaveCorte(a.guid, c.inicio)))
    .map((c, i) => ({ ...c, indice: i }));
  if (!disponiveis.length) throw new Error("todos os cortes deste episódio já foram publicados");
  const bruto = await chamarLLM(montarPrompt(a.titulo, disponiveis), { temperature: 0.9 });
  const escolha = extrairEscolha(bruto, disponiveis);
  console.log(JSON.stringify({ ...escolha, tituloEpisodio: linhaUnica(a.titulo), guid: a.guid }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ERRO: ${e.message}`); process.exit(3); });
}
