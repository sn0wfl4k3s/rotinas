#!/usr/bin/env node
/** Recorta o áudio/vídeo, gera SRT re-temporizado e renderiza o Short 9:16. */
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const MIN_DURACAO = 10;
export const MAX_DURACAO = 90;
const MAX_PALAVRAS = 6;
const MAX_CUE = 4.5;

export function tempoSrt(segundos) {
  const total = Math.max(0, Math.round(Number(segundos) * 1000));
  const h = Math.floor(total / 3_600_000);
  const m = Math.floor((total % 3_600_000) / 60_000);
  const s = Math.floor((total % 60_000) / 1000);
  const ms = total % 1000;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(ms).padStart(3, "0")}`;
}

export function validarCorte(corte, duracaoTotal) {
  const inicio = Number(corte?.inicio);
  const fim = Number(corte?.fim);
  if (!Number.isFinite(inicio) || !Number.isFinite(fim)) throw new Error("inicio/fim inválidos");
  if (inicio < 0 || fim <= inicio) throw new Error("intervalo de corte inválido");
  const duracao = fim - inicio;
  if (duracao < MIN_DURACAO || duracao > MAX_DURACAO) throw new Error("corte fora de 10-90s");
  const total = Number(duracaoTotal);
  if (Number.isFinite(total) && inicio >= total) throw new Error("início após o fim do episódio");
  if (Number.isFinite(total) && fim > total + 0.5) throw new Error("fim após o fim do episódio");
  return { inicio, fim, duracao };
}

export function montarLegendas(words, inicio, fim) {
  if (!Array.isArray(words)) throw new Error("palavras ausentes");
  const selecionadas = words.filter((w) => Number(w.end) > inicio && Number(w.start) < fim);
  const blocos = [];
  let atual = [];
  for (const w of selecionadas) {
    const longo = atual.length && Number(w.end) - Number(atual[0].start) > MAX_CUE;
    if (atual.length >= MAX_PALAVRAS || longo) {
      blocos.push(atual);
      atual = [];
    }
    atual.push(w);
  }
  if (atual.length) blocos.push(atual);

  return blocos.map((bloco) => ({
    inicio: Math.max(0, Number(bloco[0].start) - inicio),
    fim: Math.min(fim - inicio, Number(bloco.at(-1).end) - inicio),
    texto: bloco.map((w) => w.text).join(" ").replace(/\s+/g, " ").trim(),
  })).filter((c) => c.fim > c.inicio && c.texto).map((c, i) => ({ indice: i + 1, ...c }));
}

export function srtTexto(cues) {
  return cues.map((c) => `${c.indice}\n${tempoSrt(c.inicio)} --> ${tempoSrt(c.fim)}\n${c.texto}\n`).join("\n");
}

export function temVideo(ffprobeBin, arquivo) {
  const r = spawnSync(ffprobeBin, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=index", "-of", "csv=p=0", arquivo], { encoding: "utf-8" });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`ffprobe falhou: ${String(r.stderr || "").slice(-500)}`);
  return Boolean((r.stdout || "").trim());
}

export function montarArgs(arquivo, saida, inicio, duracao, comVideo) {
  const legenda = "subtitles=legenda.srt:force_style='FontName=DejaVu Sans,FontSize=44,PrimaryColour=&H00FFFFFF,OutlineColour=&H00000000,BorderStyle=1,Outline=2,Shadow=0,Alignment=2,MarginV=260'";
  const fim = Math.round((inicio + duracao) * 1000) / 1000;
  const comuns = [
    "-c:v", "libx264", "-preset", "veryfast", "-crf", "23", "-pix_fmt", "yuv420p",
    "-c:a", "aac", "-b:a", "128k", "-movflags", "+faststart", "-shortest", saida,
  ];
  if (comVideo) {
    const filtro = `[0:v]split[base][fg];[base]scale=1080:1920:force_original_aspect_ratio=increase,crop=1080:1920,boxblur=18:2[bg];[fg]scale=1080:-2[fore];[bg][fore]overlay=(W-w)/2:(H-h)/2,${legenda}`;
    return ["-y", "-loglevel", "error", "-ss", String(inicio), "-to", String(fim), "-i", arquivo, "-vf", filtro, "-map", "0:v:0", "-map", "0:a:0?", ...comuns];
  }
  const filtro = `[1:v]${legenda}`;
  return ["-y", "-loglevel", "error", "-ss", String(inicio), "-to", String(fim), "-i", arquivo,
    "-f", "lavfi", "-i", `color=c=0x0b0b0b:s=1080x1920:r=25:d=${duracao}`,
    "-vf", filtro, "-map", "1:v:0", "-map", "0:a:0?", ...comuns];
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      audio: { type: "string" },
      transcricao: { type: "string" },
      corte: { type: "string" },
      saida: { type: "string" },
      ffmpeg: { type: "string", default: "ffmpeg" },
      ffprobe: { type: "string", default: "ffprobe" },
    },
  });
  for (const k of ["audio", "transcricao", "corte", "saida"]) {
    if (!a[k]) throw new Error(`--${k} é obrigatório`);
  }
  const transcricao = JSON.parse(fs.readFileSync(a.transcricao, "utf-8"));
  const corte = JSON.parse(fs.readFileSync(a.corte, "utf-8"));
  const { inicio, fim, duracao } = validarCorte(corte, transcricao.duration);
  const cues = montarLegendas(transcricao.words, inicio, fim);
  if (!cues.length) throw new Error("nenhuma legenda dentro do corte");

  const audio = path.resolve(a.audio);
  const saida = path.resolve(a.saida);
  const dir = path.dirname(saida);
  fs.mkdirSync(dir, { recursive: true });
  const legendaPath = path.join(dir, "legenda.srt");
  fs.writeFileSync(legendaPath, srtTexto(cues), "utf-8");

  const comVideo = temVideo(a.ffprobe, audio);
  const args = montarArgs(audio, path.basename(saida), inicio, duracao, comVideo);
  const r = spawnSync(a.ffmpeg, args, { cwd: dir, encoding: "utf-8", maxBuffer: 8 * 1024 * 1024 });
  if (r.error) throw r.error;
  if (r.status !== 0) throw new Error(`ffmpeg falhou: ${String(r.stderr || "").slice(-1200)}`);
  if (!fs.existsSync(saida) || fs.statSync(saida).size === 0) throw new Error("ffmpeg não gerou vídeo");

  console.log(JSON.stringify({ video: saida, srt: legendaPath, inicio, fim, legendas: cues.length, comVideo }));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(`ERRO: ${e.message}`); process.exit(3); });
}
