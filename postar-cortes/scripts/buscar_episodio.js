#!/usr/bin/env node
/**
 * Escolhe o episódio mais recente ainda não publicado de um feed RSS.
 * Saída (stdout): JSON {guid, titulo, url, link}.
 * EPISODIO_URL força uma URL avulsa e ignora o histórico (dispatch manual).
 */
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { carregar, chaveEpisodio } from "./estado.js";

const { values: a } = parseArgs({
  options: {
    rss: { type: "string" },
    url: { type: "string" },
    titulo: { type: "string" },
    estado: { type: "string" },
  },
});

function desentidades(s) {
  return String(s || "")
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      try { return String.fromCodePoint(parseInt(h, 16)); } catch { return ""; }
    })
    .replace(/&#(\d+);/g, (_, n) => {
      try { return String.fromCodePoint(Number(n)); } catch { return ""; }
    })
    .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'");
}

export function extrairTag(xml, tag) {
  const m = String(xml).match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i"));
  return m ? desentidades(m[1]).replace(/<[^>]+>/g, "").trim() : "";
}

export function extrairEnclosure(xml) {
  const m = String(xml).match(/<enclosure\b([^>]*)>/i);
  if (!m) return null;
  const url = (m[1].match(/\burl\s*=\s*["']([^"']+)["']/i) || [])[1];
  const tipo = (m[1].match(/\btype\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
  if (!url) return null;
  if (!tipo && !/\.(mp3|m4a|aac|ogg|wav|mp4|m4v|webm)(\?|$)/i.test(url)) return null;
  if (tipo && !/^(audio|video)\//i.test(tipo)) return null;
  return { url: desentidades(url), tipo };
}

export function extrairItens(xml) {
  return String(xml).match(/<item\b[^>]*>[\s\S]*?<\/item>/gi) || [];
}

export function sanearTitulo(texto) {
  return desentidades(texto).replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim().slice(0, 120);
}

export function montarEpisodio(item) {
  const enclosure = extrairEnclosure(item);
  if (!enclosure) return null;
  const guid = extrairTag(item, "guid") || extrairTag(item, "link") || enclosure.url;
  const tituloBruto = extrairTag(item, "title");
  const titulo = sanearTitulo(tituloBruto) || "Episódio sem título";
  return { guid, titulo, url: enclosure.url, link: extrairTag(item, "link") || enclosure.url };
}

export function dataPublicacao(item) {
  const bruto = extrairTag(item, "pubDate") || extrairTag(item, "dc:date") || "";
  const timestamp = Date.parse(bruto);
  return Number.isFinite(timestamp) ? timestamp : 0;
}

export function escolherEpisodio(itens, vistos) {
  const vistosSet = new Set(vistos || []);
  const ordenados = [...(itens || [])].sort((a, b) => dataPublicacao(b) - dataPublicacao(a));
  for (const item of ordenados) {
    const episodio = montarEpisodio(item);
    if (!episodio) continue;
    if (vistosSet.has(chaveEpisodio(episodio.guid))) continue;
    return episodio;
  }
  return null;
}

async function buscarRSS(url) {
  const resp = await fetch(url, {
    headers: { "User-Agent": "rotinas-postar-cortes/1.0" },
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok) throw new Error(`RSS HTTP ${resp.status}`);
  return resp.text();
}

async function main() {
  const forcado = a.url || process.env.EPISODIO_URL;
  const url = forcado || a.rss || process.env.PODCAST_RSS_URL;
  if (!url) throw new Error("PODCAST_RSS_URL ou EPISODIO_URL não definido");

  let episodio;
  if (forcado) {
    const hash = crypto.createHash("sha256").update(url).digest("hex").slice(0, 16);
    episodio = {
      guid: `url-${hash}`,
      titulo: sanearTitulo(a.titulo || process.env.EPISODIO_TITULO || `Episódio ${hash}`),
      url,
      link: url,
    };
  } else {
    const xml = await buscarRSS(url);
    const vistos = carregar(a.estado);
    episodio = escolherEpisodio(extrairItens(xml), vistos);
    if (!episodio) throw new Error("nenhum episódio novo no RSS");
  }
  console.log(JSON.stringify(episodio));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ERRO: ${e.message}`); process.exit(3); });
}
