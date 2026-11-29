import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizar, carregar, salvar, chaveEpisodio, chaveCorte, jaVisto, adicionar,
} from "../scripts/estado.js";
import {
  extrairTag, extrairEnclosure, extrairItens, montarEpisodio, escolherEpisodio, sanearTitulo,
} from "../scripts/buscar_episodio.js";
import {
  montarCandidatos, extrairEscolha, sanearGancho, montarPrompt as promptCorte, MAX_CANDIDATOS,
} from "../scripts/escolher_corte.js";
import {
  tempoSrt, montarLegendas, srtTexto, validarCorte, montarArgs,
} from "../scripts/cortar.js";
import { montarMetadados, montarPrompt as promptMeta } from "../scripts/gen_metadata.js";
import { chamarLLM } from "../scripts/llm.js";
import { conferirCanal } from "../scripts/verificar_token.js";

const PALAVRAS = [
  { start: 10.0, end: 10.4, text: "Olha" },
  { start: 10.5, end: 10.9, text: "isso" },
  { start: 11.0, end: 11.6, text: "nunca" },
  { start: 12.0, end: 12.5, text: "aconteceu" },
  { start: 30.0, end: 30.6, text: "antes" },
  { start: 31.0, end: 31.8, text: "né" },
];

test("estado: normalizar ignora caixa, acento e espaço", () => {
  assert.equal(normalizar("  EPISÓDIO  Do  Pod  "), "episodio do pod");
});

test("estado: chaves de episódio e corte são estáveis", () => {
  assert.equal(chaveEpisodio("ABC-123"), "ep:abc-123");
  assert.equal(chaveCorte("ABC-123", 12.34), "corte:abc-123:123");
});

test("estado: ida e volta e dedupe", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortes-estado-"));
  const file = path.join(dir, "publicados.json");
  assert.deepEqual(carregar(file), []);
  const chave = chaveEpisodio("e1");
  const uma = adicionar([], chave);
  assert.deepEqual(adicionar(uma, chave), uma);
  assert.equal(jaVisto(uma, chave), true);
  salvar(uma, file);
  assert.deepEqual(carregar(file), uma);
});

test("rss: extrairTag lê CDATA e entidades", () => {
  const xml = "<item><title><![CDATA[Episódio &amp; Cia]]></title><guid>abc</guid></item>";
  assert.equal(extrairTag(xml, "title"), "Episódio & Cia");
  assert.equal(extrairTag(xml, "guid"), "abc");
});

test("rss: enclosure aceita audio/video e rejeita imagem", () => {
  assert.equal(extrairEnclosure('<enclosure url="https://x/a.mp3" type="audio/mpeg" />').url, "https://x/a.mp3");
  assert.equal(extrairEnclosure('<enclosure url="https://x/c.jpg" type="image/jpeg" />'), null);
});

test("rss: escolherEpisodio pula o já publicado", () => {
  const itens = [
    '<item><title>A</title><guid>a</guid><enclosure url="https://x/a.mp3" type="audio/mpeg"/></item>',
    '<item><title>B</title><guid>b</guid><enclosure url="https://x/b.mp3" type="audio/mpeg"/></item>',
  ];
  assert.equal(escolherEpisodio(extrairItens(itens.join("")), []).guid, "a");
  assert.equal(escolherEpisodio(extrairItens(itens.join("")), [chaveEpisodio("a")]).guid, "b");
});

test("rss: título com quebra de linha é saneado", () => {
  const item = '<item><title>linha1\nlinha2</title><guid>x</guid><enclosure url="https://x/a.mp3" type="audio/mpeg"/></item>';
  assert.equal(montarEpisodio(extrairItens(item)[0]).titulo, "linha1 linha2");
  assert.equal(sanearTitulo("  Um   título  "), "Um título");
});

test("rss: escolhe o mais recente por pubDate", () => {
  const itens = [
    '<item><title>Velho</title><guid>a</guid><pubDate>Tue, 01 Jan 2019 00:00:00 GMT</pubDate><enclosure url="https://x/a.mp3" type="audio/mpeg"/></item>',
    '<item><title>Novo</title><guid>b</guid><pubDate>Tue, 01 Jan 2025 00:00:00 GMT</pubDate><enclosure url="https://x/b.mp3" type="audio/mpeg"/></item>',
  ];
  assert.equal(escolherEpisodio(extrairItens(itens.join("")), []).guid, "b");
});

test("rss: enclosure sem type só passa com extensão de mídia", () => {
  assert.equal(extrairEnclosure('<enclosure url="https://x/a.mp3" />').url, "https://x/a.mp3");
  assert.equal(extrairEnclosure('<enclosure url="https://x/c.jpg" />'), null);
});

test("estado: JSON corrompido falha em vez de zerar o histórico", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cortes-corrompido-"));
  const file = path.join(dir, "publicados.json");
  fs.writeFileSync(file, "{ quebrado");
  assert.throws(() => carregar(file), /JSON|Unexpected|Expected/);
});

test("corte: candidatos respeitam 20-60s e limite de 12", () => {
  const words = Array.from({ length: 500 }, (_, i) => ({ start: i * 2, end: i * 2 + 1.5, text: `p${i}` }));
  const candidatos = montarCandidatos(words);
  assert.ok(candidatos.length <= MAX_CANDIDATOS);
  for (const c of candidatos) {
    assert.ok(c.fim - c.inicio >= 20 - 0.01);
    assert.ok(c.fim - c.inicio <= 60 + 0.01);
  }
  assert.ok(candidatos[0].inicio < 60);
  assert.ok(candidatos.at(-1).inicio > 800);
});

test("corte: janela no fim do episódio volta para caber 20s", () => {
  const words = Array.from({ length: 30 }, (_, i) => ({ start: i * 2, end: i * 2 + 1.5, text: `p${i}` }));
  const candidatos = montarCandidatos(words);
  const ultimo = candidatos.at(-1);
  assert.ok(ultimo.fim <= 60);
  assert.ok(ultimo.fim - ultimo.inicio >= 20);
  assert.ok(ultimo.inicio > 0);
});

test("corte: episódio curto demais não gera candidato", () => {
  const curto = Array.from({ length: 5 }, (_, i) => ({ start: i * 2, end: i * 2 + 1, text: `p${i}` }));
  assert.throws(() => montarCandidatos(curto), /curto demais/);
});

test("corte: extrairEscolha aceita cercas e valida índice", () => {
  const cs = [{ indice: 0, inicio: 10, fim: 40, texto: "fala" }];
  assert.deepEqual(extrairEscolha('```json\n{"indice":0,"gancho":"Olha isso"}\n```', cs), {
    inicio: 10, fim: 40, gancho: "Olha isso", trecho: "fala",
  });
  assert.throws(() => extrairEscolha('{"indice":9}', cs), /índice/);
});

test("corte: gancho vira linha única", () => {
  assert.equal(sanearGancho("  uma\nfrase   grande "), "uma frase grande");
});

test("corte: prompt pede decisão e não inventa contexto", () => {
  const p = promptCorte("Ep", [{ indice: 0, inicio: 1, fim: 30, texto: "fala" }]);
  assert.match(p, /Episódio: Ep/);
  assert.match(p, /\[0\] 1s-30s: fala/);
  assert.match(p, /não invente contexto/);
  assert.match(p, /"indice": 0/);
});

test("legendas: SRT re-temporizado e agrupado", () => {
  const cues = montarLegendas(PALAVRAS, 10, 32);
  assert.equal(cues.length, 2);
  assert.equal(cues[0].texto, "Olha isso nunca aconteceu");
  assert.equal(cues[0].inicio, 0);
  assert.equal(cues[1].inicio, 20);
  assert.equal(tempoSrt(1.234), "00:00:01,234");
  const srt = srtTexto(cues);
  assert.match(srt, /^1\n00:00:00,000 --> /);
  assert.match(srt, /2\n00:00:20,000 --> /);
});

test("legendas: corte inválido falha antes do ffmpeg", () => {
  assert.throws(() => validarCorte({ inicio: 5, fim: 6 }, 100), /10-90s/);
  assert.throws(() => validarCorte({ inicio: -1, fim: 20 }, 100), /intervalo/);
  assert.throws(() => validarCorte({ inicio: 90, fim: 110 }, 100), /após o fim/);
  assert.deepEqual(validarCorte({ inicio: 10, fim: 40 }, 100), { inicio: 10, fim: 40, duracao: 30 });
});

test("ffmpeg: args com vídeo usam blur; sem vídeo usam cor", () => {
  const comVideo = montarArgs("/tmp/a.mp4", "corte.mp4", 10, 30, true);
  assert.deepEqual(comVideo.slice(0, 4), ["-y", "-loglevel", "error", "-ss"]);
  assert.match(comVideo.join(" "), /boxblur/);
  assert.match(comVideo.join(" "), /subtitles=legenda\.srt/);
  const semVideo = montarArgs("/tmp/a.mp3", "corte.mp4", 10, 30, false);
  assert.match(semVideo.join(" "), /color=c=0x0b0b0b/);
  assert.match(semVideo.join(" "), /-map 1:v:0/);
  for (const args of [comVideo, semVideo]) {
    assert.equal(Array.isArray(args), true);
    assert.equal(args.some((x) => /\$\(|`/.test(String(x))), false);
  }
});

test("metadados: força #Shorts e hashtags", () => {
  const meta = montarMetadados('{"title":"Isso mudou tudo","description":"gancho","tags":["a"]}', "gancho");
  assert.equal(meta.title, "Isso mudou tudo #Shorts");
  assert.match(meta.description, /#podcast/);
  const ja = montarMetadados('{"title":"Já tem #Shorts","description":"#corte","tags":[]}', "gancho");
  assert.equal(ja.title, "Já tem #Shorts");
  const longo = montarMetadados(`{"title":"${"a".repeat(150)}","description":"d","tags":[]}`, "gancho");
  assert.ok(longo.title.length <= 100);
  assert.match(longo.title, /#Shorts$/);
});

test("metadados: prompt foca viral sem clickbait enganoso", () => {
  const p = promptMeta("Episódio X", "Gancho", "fala exata");
  assert.match(p, /viral/);
  assert.match(p, /Episódio: Episódio X/);
  assert.match(p, /Gancho do corte: Gancho/);
  assert.match(p, /sem clickbait enganoso/);
  assert.match(p, /use só isso como verdade/);
});

function comLLM(fn) {
  const antes = process.env;
  process.env = { ...antes, LLM_API_KEY: "k" };
  return Promise.resolve(fn()).finally(() => { process.env = antes; });
}

test("llm: 503 tenta de novo e envia timeout", async () => {
  await comLLM(async () => {
    let chamadas = 0;
    const conteudo = await chamarLLM("oi", {
      fetchImpl: async (_url, opts) => {
        chamadas += 1;
        assert.ok(opts.signal);
        if (chamadas === 1) return new Response("ocupado", { status: 503 });
        return new Response(JSON.stringify({ choices: [{ message: { content: "ok" } }] }), { status: 200 });
      },
      sleep: async () => {},
    });
    assert.equal(conteudo, "ok");
    assert.equal(chamadas, 2);
  });
});

test("llm: sem chave falha antes da rede", async () => {
  const antes = process.env;
  process.env = { ...antes };
  delete process.env.LLM_API_KEY;
  try {
    await assert.rejects(
      () => chamarLLM("oi", { fetchImpl: () => { throw new Error("rede não devia ser chamada"); } }),
      /LLM_API_KEY/,
    );
  } finally {
    process.env = antes;
  }
});

test("token: confere canal com acento e caixa", () => {
  const canais = [
    { id: "UC1", snippet: { title: "Refúgio 43" } },
    { id: "UC2", snippet: { title: "REFUGIO DO SENHOR" } },
  ];
  assert.equal(conferirCanal(canais, "Refúgio do Senhor").id, "UC2");
  assert.equal(conferirCanal(canais, "Inexistente"), null);
});
