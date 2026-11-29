#!/usr/bin/env python3
"""Transcreve audio com faster-whisper (CPU/int8) e grava JSON de palavras."""
import argparse
import json
import os
import sys

from faster_whisper import WhisperModel


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--audio", required=True)
    p.add_argument("--json", dest="saida", required=True)
    p.add_argument("--model", default=os.getenv("WHISPER_MODEL", "small"))
    p.add_argument("--language", default="pt")
    p.add_argument("--beam-size", type=int, default=5)
    a = p.parse_args()

    try:
        threads = int(os.getenv("OMP_NUM_THREADS", "4"))
        if threads < 1:
            raise ValueError
    except ValueError:
        raise SystemExit("ERRO: OMP_NUM_THREADS deve ser um inteiro positivo")

    modelo = WhisperModel(a.model, device="cpu", compute_type="int8", cpu_threads=threads)
    segmentos, info = modelo.transcribe(
        a.audio,
        language=a.language,
        beam_size=a.beam_size,
        word_timestamps=True,
        vad_filter=True,
    )

    palavras = []
    debug = []
    for s in segmentos:
        debug.append({"start": round(s.start, 3), "end": round(s.end, 3), "text": s.text.strip()})
        for w in (s.words or []):
            texto = (w.word or "").strip()
            if texto:
                palavras.append({"start": round(w.start, 3), "end": round(w.end, 3), "text": texto})

    if not palavras:
        raise SystemExit("ERRO: transcricao vazia")

    palavras.sort(key=lambda w: w["start"])
    duracao = round(info.duration or palavras[-1]["end"], 3)
    with open(a.saida, "w", encoding="utf-8") as f:
        json.dump({"language": info.language, "duration": duracao, "words": palavras, "segments": debug}, f, ensure_ascii=False)

    print(f"[whisper] {info.language} {duracao}s {len(palavras)} palavras -> {a.saida}", file=sys.stderr)


if __name__ == "__main__":
    main()
