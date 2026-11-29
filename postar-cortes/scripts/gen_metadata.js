#!/usr/bin/env node
/** Gera título viral, descrição e tags do corte via LLM (API OpenAI-compatível). */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chamarLLM } from "./llm.js";

export function montarMetadados(bruto, gancho) {
  const texto = String(bruto || "").replace(/^```(?:json)?/m, "").replace(/```$/m, "").trim();
  const meta = JSON.parse(texto);
  meta.title = String(meta.title || gancho || "Corte de podcast").replace(/\s+/g, " ").trim();
  meta.description = String(meta.description || "");
  meta.tags = Array.isArray(meta.tags)
    ? meta.tags.filter((t) => typeof t === "string" && t.trim()).map((t) => t.trim()).slice(0, 12)
    : [];
  if (meta.title.toLowerCase().includes("#shorts")) {
    meta.title = meta.title.slice(0, 100);
  } else {
    meta.title = `${meta.title.slice(0, 40).trimEnd()} #Shorts`.slice(0, 100);
  }
  if (!/#[A-Za-zÀ-ÿ0-9]+/.test(meta.description)) {
    meta.description = `${meta.description}\n\n#podcast #corte #shorts`.trim();
  }
  return meta;
}

export function montarPrompt(tituloEpisodio, gancho, trecho) {
  return `Você cria metadados de corte viral para um YouTube Short em pt-BR, a partir de um corte real de podcast.
Episódio: ${tituloEpisodio || "(sem título)"}
Gancho do corte: ${gancho || "(não informado)"}
Fala exata do trecho (use só isso como verdade): ${trecho || "(não informado)"}

Responda APENAS com um JSON válido, sem markdown:
{"title": "...", "description": "...", "tags": ["...", "..."]}

Regras:
- title: até 40 caracteres antes de #Shorts; promessa cumprida pelo trecho, sem clickbait enganoso.
- description: 2 a 4 linhas, comece com o gancho e termine com 3 a 5 hashtags.
- tags: 8 a 12 palavras-chave, sem #.
- tom: curiosidade, surpresa ou tensão; nunca ofensivo.`;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      "titulo-episodio": { type: "string", default: "" },
      gancho: { type: "string", default: "" },
      trecho: { type: "string", default: "" },
    },
  });
  const bruto = await chamarLLM(montarPrompt(a["titulo-episodio"], a.gancho, a.trecho), { temperature: 0.8 });
  console.log(JSON.stringify(montarMetadados(bruto, a.gancho)));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ERRO: ${e.message}`); process.exit(3); });
}
