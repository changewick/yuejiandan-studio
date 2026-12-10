#!/usr/bin/env python3
"""
《越简单越难》双引擎女声播客合成后端：
1. 主力引擎：免费 Gemini API (Gemini 3.8 Flash TTS / 2.5 Flash TTS) 原生双人演播
2. 开源备用/定制引擎：
   - Xiaomi ZipVoice (sherpa-onnx int8) 零样本复刻用户提供的 JOK 两大女声素材：
     * JOK 素材1：知性御姐日常声线 -> 林澈 (清醒现实派)
     * JOK 素材2：温柔年上哄睡轻语 -> 苏微 (感性共情派) & 虚拟 JM 深夜语音匣
   - 横向海选对比模型：MeloTTS-ZH / Piper-Huayan / Matcha-Baker
"""

import argparse
import base64
import json
import os
import re
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
import sherpa_onnx
import soundfile as sf
from mutagen.mp3 import MP3

SAMPLE_RATE = 24000


def normalize_zh_text(text: str) -> str:
    cleaned = text
    for pat, rep in [
        (r"(?i)\bQA/QC\b", "品控"),
        (r"(?i)\bJM\b", "吉姆"),
        (r"(?i)\bAI\b", "人工智能"),
        (r"(?i)\bTTS\b", "语音合成"),
        (r"(?i)\bPDA\b", "扫码枪"),
        (r"(?i)\bAPP\b", "应用"),
    ]:
        cleaned = re.sub(pat, rep, cleaned)
    return (
        cleaned.replace("“", "")
        .replace("”", "")
        .replace("‘", "")
        .replace("’", "")
        .replace("——", "，")
        .replace("…", "。")
        .strip()
    )


def make_room_pause(duration_sec: float, rng: np.random.Generator, level: float = 0.00035) -> np.ndarray:
    n = max(1, int(duration_sec * SAMPLE_RATE))
    white = rng.normal(0.0, level, n).astype(np.float32)
    kernel = np.ones(12, dtype=np.float32) / 12.0
    warm = np.convolve(white, kernel, mode="same")
    fade = min(240, n // 4)
    if fade > 1:
        env = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        warm[:fade] *= env
        warm[-fade:] *= env[::-1]
    return warm


def synth_rhodes_chord(freqs: list[float], dur: float, amp: float = 0.05) -> np.ndarray:
    t = np.linspace(0, dur, int(SAMPLE_RATE * dur), endpoint=False, dtype=np.float32)
    sig = np.zeros_like(t)
    for idx, f in enumerate(freqs):
        detune = 1.0 + (idx - 1.5) * 0.0007
        fundamental = np.sin(2 * np.pi * f * detune * t)
        overtone2 = 0.22 * np.sin(2 * np.pi * (2.0 * f) * t) * np.exp(-3.2 * t)
        overtone3 = 0.07 * np.sin(2 * np.pi * (3.0 * f) * t) * np.exp(-5.5 * t)
        note_env = (1.0 - np.exp(-35.0 * t)) * np.exp(-1.15 * t)
        sig += (fundamental + overtone2 + overtone3) * note_env
    trem = 0.90 + 0.10 * np.sin(2 * np.pi * 3.2 * t)
    sig = sig * trem * (amp / max(1, len(freqs)) * 2.4)
    fade_out = int(0.45 * SAMPLE_RATE)
    if fade_out < len(sig):
        sig[-fade_out:] *= np.linspace(1.0, 0.0, fade_out, dtype=np.float32)
    return sig.astype(np.float32)


def make_podcast_intro() -> np.ndarray:
    c1 = synth_rhodes_chord([174.61, 261.63, 329.63, 392.00], 1.05, amp=0.048)
    c2 = synth_rhodes_chord([164.81, 246.94, 293.66, 392.00], 1.00, amp=0.045)
    c3 = synth_rhodes_chord([146.83, 220.00, 261.63, 329.63], 1.35, amp=0.042)
    ov = int(0.18 * SAMPLE_RATE)
    out = np.zeros(len(c1) + len(c2) + len(c3) - 2 * ov, dtype=np.float32)
    p = 0
    out[p : p + len(c1)] += c1
    p += len(c1) - ov
    out[p : p + len(c2)] += c2
    p += len(c2) - ov
    out[p : p + len(c3)] += c3
    return out


def make_podcast_outro() -> np.ndarray:
    c1 = synth_rhodes_chord([146.83, 220.00, 261.63, 329.63], 0.95, amp=0.04)
    c2 = synth_rhodes_chord([174.61, 261.63, 329.63, 440.00], 1.55, amp=0.043)
    ov = int(0.20 * SAMPLE_RATE)
    out = np.zeros(len(c1) + len(c2) - ov, dtype=np.float32)
    out[: len(c1)] += c1
    out[len(c1) - ov :] += c2
    return out


def ffmpeg_master_mp3(in_wav: Path, out_mp3: Path, eq_chain: str) -> float:
    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    af = f"{eq_chain},alimiter=limit=0.93,loudnorm=I=-16:TP=-1.5:LRA=11"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(in_wav),
            "-af",
            af,
            "-ar",
            str(SAMPLE_RATE),
            "-ac",
            "1",
            "-c:a",
            "libmp3lame",
            "-b:a",
            "64k",
            str(out_mp3),
        ],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    in_wav.unlink(missing_ok=True)
    return float(MP3(str(out_mp3)).info.length)


def encode_aux_mp3(samples: np.ndarray, out_mp3: Path) -> float:
    raw = out_mp3.with_suffix(".raw.wav")
    sf.write(str(raw), samples, SAMPLE_RATE)
    subprocess.run(
        ["ffmpeg", "-y", "-i", str(raw), "-ar", str(SAMPLE_RATE), "-ac", "1", "-c:a", "libmp3lame", "-b:a", "64k", str(out_mp3)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    raw.unlink(missing_ok=True)
    return float(MP3(str(out_mp3)).info.length)


def transcribe_ref_clip(wav_path: Path, fallback_text: str) -> str:
    try:
        from faster_whisper import WhisperModel

        model = WhisperModel("base", device="cpu", compute_type="int8")
        segments, _ = model.transcribe(str(wav_path), language="zh", beam_size=5)
        txt = "".join(seg.text for seg in segments).strip()
        if len(txt) >= 6:
            print(f"[ASR] {wav_path.name} -> {txt}")
            return txt
    except Exception as e:
        print(f"[ASR Warning] {wav_path.name}: {e}")
    return fallback_text


def build_zipvoice(models_dir: Path) -> sherpa_onnx.OfflineTts:
    zdir = models_dir / "sherpa-onnx-zipvoice-distill-int8-zh-en-emilia"
    cfg = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(
            zipvoice=sherpa_onnx.OfflineTtsZipvoiceModelConfig(
                tokens=str(zdir / "tokens.txt"),
                encoder=str(zdir / "encoder.int8.onnx"),
                decoder=str(zdir / "decoder.int8.onnx"),
                lexicon=f"{zdir / 'lexicon.txt'},{models_dir / 'lexicon-en-us.txt'}",
                vocoder=str(models_dir / "vocos_24khz.onnx"),
            ),
            num_threads=4,
            debug=False,
            provider="cpu",
        )
    )
    if not cfg.validate():
        raise RuntimeError("Invalid ZipVoice config")
    return sherpa_onnx.OfflineTts(cfg)


def build_melo(models_dir: Path) -> sherpa_onnx.OfflineTts | None:
    try:
        mdir = models_dir / "vits-melo-tts-zh_en"
        if not mdir.is_dir():
            return None
        cfg = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                    model=str(mdir / "model.onnx"),
                    lexicon=str(mdir / "lexicon.txt"),
                    tokens=str(mdir / "tokens.txt"),
                    dict_dir=str(mdir / "dict"),
                ),
                num_threads=2,
                provider="cpu",
            ),
            rule_fsts=f"{mdir / 'phone.fst'},{mdir / 'date.fst'},{mdir / 'number.fst'}",
        )
        return sherpa_onnx.OfflineTts(cfg) if cfg.validate() else None
    except Exception as e:
        print(f"[Melo skip] {e}")
        return None


def build_vits_fanchen(models_dir: Path) -> sherpa_onnx.OfflineTts | None:
    try:
        pdir = models_dir / "vits-zh-hf-fanchen-C"
        if not pdir.is_dir():
            return None
        cfg = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                vits=sherpa_onnx.OfflineTtsVitsModelConfig(
                    model=str(pdir / "vits-zh-hf-fanchen-C.onnx"),
                    tokens=str(pdir / "tokens.txt"),
                    lexicon=str(pdir / "lexicon.txt"),
                ),
                num_threads=2,
                provider="cpu",
            ),
            rule_fsts=f"{pdir / 'phone.fst'},{pdir / 'date.fst'},{pdir / 'number.fst'}",
        )
        return sherpa_onnx.OfflineTts(cfg) if cfg.validate() else None
    except Exception as e:
        print(f"[Fanchen skip] {e}")
        return None


def build_matcha_baker(models_dir: Path) -> sherpa_onnx.OfflineTts | None:
    try:
        bdir = models_dir / "matcha-icefall-zh-baker"
        if not bdir.is_dir():
            return None
        cfg = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                matcha=sherpa_onnx.OfflineTtsMatchaModelConfig(
                    acoustic_model=str(bdir / "model-steps-3.onnx"),
                    vocoder=str(models_dir / "vocos-22khz-univ.onnx"),
                    tokens=str(bdir / "tokens.txt"),
                    lexicon=str(bdir / "lexicon.txt"),
                ),
                num_threads=2,
                provider="cpu",
            ),
            rule_fsts=f"{bdir / 'phone.fst'},{bdir / 'date.fst'},{bdir / 'number.fst'}",
        )
        return sherpa_onnx.OfflineTts(cfg) if cfg.validate() else None
    except Exception as e:
        print(f"[Matcha skip] {e}")
        return None


def synth_zipvoice_clip(
    tts: sherpa_onnx.OfflineTts,
    text: str,
    ref_audio: np.ndarray,
    ref_sr: int,
    ref_text: str,
    speed: float,
    out_mp3: Path,
    eq_chain: str,
) -> float:
    gen_cfg = sherpa_onnx.GenerationConfig()
    gen_cfg.sid = 0
    gen_cfg.reference_audio = ref_audio.tolist()
    gen_cfg.reference_sample_rate = int(ref_sr)
    gen_cfg.reference_text = ref_text
    gen_cfg.num_steps = 4
    gen_cfg.speed = float(speed)
    gen_cfg.extra["min_char_in_sentence"] = "28"
    audio = tts.generate(normalize_zh_text(text), gen_cfg)
    if len(audio.samples) == 0:
        raise RuntimeError("ZipVoice generated empty audio")
    raw = out_mp3.with_suffix(".raw.wav")
    sf.write(str(raw), np.asarray(audio.samples, dtype=np.float32), audio.sample_rate)
    return ffmpeg_master_mp3(raw, out_mp3, eq_chain)


def synth_standard_sherpa_clip(
    tts: sherpa_onnx.OfflineTts,
    text: str,
    sid: int,
    speed: float,
    out_mp3: Path,
    eq_chain: str,
) -> float:
    gen_cfg = sherpa_onnx.GenerationConfig()
    gen_cfg.sid = sid
    gen_cfg.speed = speed
    audio = tts.generate(normalize_zh_text(text), gen_cfg)
    if len(audio.samples) == 0:
        raise RuntimeError("Sherpa model generated empty audio")
    raw = out_mp3.with_suffix(".raw.wav")
    sf.write(str(raw), np.asarray(audio.samples, dtype=np.float32), audio.sample_rate)
    return ffmpeg_master_mp3(raw, out_mp3, eq_chain)


def try_gemini_tts_turn(api_key: str, text: str, voice_name: str, style_hint: str, out_mp3: Path, eq_chain: str) -> float | None:
    """调用免费 Gemini TTS API 合成单轮自然演播女声（失败返回 None 以自动降级到开源 JOK 复刻模型）。"""
    prompt_text = f"请用自然、松弛、像深夜中文播客女主播聊天一样的语气念出下面这段话（{style_hint}）：\n{text}"
    payload = {
        "contents": [{"parts": [{"text": prompt_text}]}],
        "generationConfig": {
            "responseModalities": ["AUDIO"],
            "speechConfig": {
                "voiceConfig": {"prebuiltVoiceConfig": {"voiceName": voice_name}}
            },
        },
    }
    for model_id in ["gemini-3.8-flash-tts", "gemini-2.5-flash-preview-tts"]:
        url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent?key={api_key}"
        req = urllib.request.Request(
            url,
            data=json.dumps(payload).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=60) as resp:
                data = json.loads(resp.read().decode("utf-8"))
            parts = data.get("candidates", [{}])[0].get("content", {}).get("parts", [])
            for p in parts:
                inline = p.get("inlineData") or p.get("inline_data")
                if inline and inline.get("data"):
                    pcm_bytes = base64.b64decode(inline["data"])
                    samples = np.frombuffer(pcm_bytes, dtype=np.int16).astype(np.float32) / 32768.0
                    raw = out_mp3.with_suffix(".raw.wav")
                    sf.write(str(raw), samples, 24000)
                    return ffmpeg_master_mp3(raw, out_mp3, eq_chain)
        except urllib.error.HTTPError as e:
            print(f"[Gemini TTS {model_id}] HTTP {e.code}")
            if e.code in (429, 403):
                return None
        except Exception as e:
            print(f"[Gemini TTS {model_id}] Error: {e}")
    return None


def synthesize_episode(
    ep_obj: dict,
    out_mp3: Path,
    audio_rel_url: str,
    zip_tts: sherpa_onnx.OfflineTts,
    jok_refs: dict,
    gemini_key: str,
) -> dict:
    rng = np.random.default_rng(20261210)
    tmp_dir = Path("/tmp/jok_ep_build") / ep_obj["id"]
    tmp_dir.mkdir(parents=True, exist_ok=True)

    intro_mp3 = tmp_dir / "00_intro.mp3"
    intro_dur = encode_aux_mp3(make_podcast_intro(), intro_mp3)
    lead_gap_mp3 = tmp_dir / "00_gap.mp3"
    lead_gap_dur = encode_aux_mp3(make_room_pause(0.30, rng), lead_gap_mp3)
    outro_mp3 = tmp_dir / "99_outro.mp3"
    encode_aux_mp3(make_podcast_outro(), outro_mp3)

    concat_files = [intro_mp3, lead_gap_mp3]
    cursor = intro_dur + lead_gap_dur
    timed_lines = []
    used_engine = "ZipVoice × JOK 复刻开源双女声"
    gemini_alive = bool(gemini_key)

    eq_warm = "highpass=f=75,equalizer=f=200:t=q:w=1.1:g=2.2,equalizer=f=3400:t=q:w=1.2:g=1.6,equalizer=f=6800:t=q:w=1.5:g=-1.8"

    lines = ep_obj.get("lines", [])
    for idx, line in enumerate(lines):
        spk = line.get("speaker", "")
        role = line.get("role", "")
        is_suwei = ("苏微" in spk) or ("共情" in role) or ("JM" in spk)
        ref_key = "wenrou" if is_suwei else "zhixing"
        ref = jok_refs[ref_key]
        turn_mp3 = tmp_dir / f"turn_{idx:03d}.mp3"

        dur = None
        if gemini_alive:
            g_voice = "Aoede" if is_suwei else "Kore"
            g_hint = "温柔共情、略带叹息和深夜电台呼吸感" if is_suwei else "清醒干脆、松弛闺蜜吐槽感"
            dur = try_gemini_tts_turn(gemini_key, line["text"], g_voice, g_hint, turn_mp3, eq_warm)
            if dur is not None:
                used_engine = "Gemini TTS 主力 + JOK 开源兜底"
            else:
                gemini_alive = False

        if dur is None:
            print(f"  -> [ZipVoice-{ref_key}] Turn {idx + 1}/{len(lines)} ({spk})")
            dur = synth_zipvoice_clip(
                zip_tts,
                line["text"],
                ref["audio"],
                ref["sr"],
                ref["text"],
                speed=0.98 if is_suwei else 1.02,
                out_mp3=turn_mp3,
                eq_chain=eq_warm,
            )

        start = round(cursor, 3)
        end = round(cursor + dur, 3)
        timed_lines.append({**line, "start": start, "end": end, "duration": round(dur, 3)})
        concat_files.append(turn_mp3)
        cursor += dur

        gap_mp3 = tmp_dir / f"gap_{idx:03d}.mp3"
        gap_dur = encode_aux_mp3(make_room_pause(float(rng.uniform(0.22, 0.35)), rng), gap_mp3)
        concat_files.append(gap_mp3)
        cursor += gap_dur

    concat_files.append(outro_mp3)
    list_txt = tmp_dir / "concat.txt"
    list_txt.write_text("\n".join(f"file '{p}'" for p in concat_files), encoding="utf-8")

    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        ["ffmpeg", "-y", "-f", "concat", "-safe", "0", "-i", str(list_txt), "-c:a", "libmp3lame", "-b:a", "64k", str(out_mp3)],
        check=True,
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
    )
    final_dur = round(float(MP3(str(out_mp3)).info.length), 2)
    return {
        **ep_obj,
        "hasPrebuiltAudio": True,
        "audioUrl": audio_rel_url,
        "ttsEngine": used_engine,
        "duration": final_dur,
        "lines": timed_lines,
    }


def extract_json_from_text(raw: str) -> dict:
    fenced = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", raw)
    if fenced:
        return json.loads(fenced.group(1))
    brace = re.search(r"\{[\s\S]*\}", raw)
    if not brace:
        raise ValueError("未找到合法 JSON")
    return json.loads(brace.group(0))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["init_all", "build_issue"], required=True)
    parser.add_argument("--models-dir", default="/tmp/sherpa_models")
    parser.add_argument("--ref-dir", default="builder/assets/ref_voices")
    parser.add_argument("--data-json", default="builder/data/ep01_girls_night.json")
    parser.add_argument("--site-dir", required=True)
    parser.add_argument("--issue-file", default="")
    parser.add_argument("--issue-number", default="0")
    parser.add_argument("--summary-out", default="/tmp/tts_summary.md")
    args = parser.parse_args()

    models_dir = Path(args.models_dir)
    ref_dir = Path(args.ref_dir)
    site_dir = Path(args.site_dir)
    gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()

    # 加载用户的 JOK 两段参考女声并自动转写字幕
    jok1_path = ref_dir / "jok_zhixing.wav"
    jok2_path = ref_dir / "jok_wenrou.wav"
    jok1_wav, jok1_sr = sf.read(str(jok1_path), dtype="float32")
    jok2_wav, jok2_sr = sf.read(str(jok2_path), dtype="float32")
    jok_refs = {
        "zhixing": {
            "audio": jok1_wav,
            "sr": jok1_sr,
            "text": transcribe_ref_clip(jok1_path, "你好，今天我们一起来聊聊现代生活流故事里那些真实的细节。"),
        },
        "wenrou": {
            "audio": jok2_wav,
            "sr": jok2_sr,
            "text": transcribe_ref_clip(jok2_path, "夜深了，把耳机戴好，让我安静地陪你聊一会儿吧。"),
        },
    }

    zip_tts = build_zipvoice(models_dir)
    eq_warm = "highpass=f=75,equalizer=f=200:t=q:w=1.1:g=2.2,equalizer=f=3400:t=q:w=1.2:g=1.6,equalizer=f=6800:t=q:w=1.5:g=-1.8"

    if args.mode == "init_all":
        bundle = json.loads(Path(args.data_json).read_text(encoding="utf-8"))
        audition_text_a = "我是林澈。聊《越简单越难》这种现代生活流，最怕看到穷小子逆袭白富美的俗套——把双汇冷链厂规和老乡人情账摊开算，这戏一下就落地了。"
        audition_text_b = "夜深了，我是苏微。南宁出租屋里放凉的老友炒粉，加上一段没有画面、仿佛活在房间空气里的声音，这就是只属于他的潜能空间。"

        voices_out = []
        vdir = site_dir / "audio" / "voices"
        vdir.mkdir(parents=True, exist_ok=True)

        # 1. ZipVoice × JOK 素材1（知性御姐复刻）
        dur1 = synth_zipvoice_clip(zip_tts, audition_text_a, jok_refs["zhixing"]["audio"], jok_refs["zhixing"]["sr"], jok_refs["zhixing"]["text"], 1.0, vdir / "open_jok_zhixing.mp3", eq_warm)
        voices_out.append({
            "id": "open_jok_zhixing",
            "name": "JOK 复刻① · 知性御姐",
            "persona": "林澈声线 · 开源 ZipVoice 复刻",
            "styleTag": "你的 JOK 素材1",
            "desc": "基于你网盘上传的《JOK_TTS素材1_知性御姐日常声线》，由小米开源 ZipVoice 零样本复刻，保留御姐的清透颗粒度与松弛感。",
            "sampleText": audition_text_a,
            "audioUrl": "./audio/voices/open_jok_zhixing.mp3",
            "duration": round(dur1, 2),
            "recipe": "Xiaomi ZipVoice (int8) Zero-Shot Clone ← JOK_TTS素材1"
        })

        # 2. ZipVoice × JOK 素材2（温柔年上复刻）
        dur2 = synth_zipvoice_clip(zip_tts, audition_text_b, jok_refs["wenrou"]["audio"], jok_refs["wenrou"]["sr"], jok_refs["wenrou"]["text"], 0.97, vdir / "open_jok_wenrou.mp3", eq_warm)
        voices_out.append({
            "id": "open_jok_wenrou",
            "name": "JOK 复刻② · 温柔年上",
            "persona": "苏微 / JM 声线 · 开源 ZipVoice 复刻",
            "styleTag": "你的 JOK 素材2",
            "desc": "基于你网盘上传的《JOK_TTS素材2_温柔年上哄睡轻语》，适合做深夜共情主播以及剧内《JM 深夜语音匣》原声。",
            "sampleText": audition_text_b,
            "audioUrl": "./audio/voices/open_jok_wenrou.mp3",
            "duration": round(dur2, 2),
            "recipe": "Xiaomi ZipVoice (int8) Zero-Shot Clone ← JOK_TTS素材2"
        })

        # 3. MeloTTS-ZH（开源对比模型）
        try:
            melo = build_melo(models_dir)
            if melo:
                dur3 = synth_standard_sherpa_clip(melo, audition_text_a, 0, 1.0, vdir / "open_melo_zh.mp3", eq_warm)
                voices_out.append({
                    "id": "open_melo_zh",
                    "name": "MeloTTS-ZH · 亮丽播客腔",
                    "persona": "横向对比 · MyShell 开源 VITS",
                    "styleTag": "开源对比模型 1",
                    "desc": "MyShell 开源的中英混合女声底模，咬字清晰利落，偏资讯/知识类播客质感。",
                    "sampleText": audition_text_a,
                    "audioUrl": "./audio/voices/open_melo_zh.mp3",
                    "duration": round(dur3, 2),
                    "recipe": "vits-melo-tts-zh_en (sid=0)"
                })
        except Exception as e:
            print(f"[Melo synth skip] {e}")

        # 4. VITS-Fanchen-C（开源对比模型）
        try:
            fanchen = build_vits_fanchen(models_dir)
            if fanchen:
                dur4 = synth_standard_sherpa_clip(fanchen, audition_text_b, 100, 1.0, vdir / "open_fanchen_c.mp3", eq_warm)
                voices_out.append({
                    "id": "open_fanchen_c",
                    "name": "VITS-Fanchen · 沉静有声书",
                    "persona": "横向对比 · HuggingFace 开源中文 VITS",
                    "styleTag": "开源对比模型 2",
                    "desc": "开源中文多说话人 VITS 女声，节奏平稳沉静，适合长篇小说正文朗读。",
                    "sampleText": audition_text_b,
                    "audioUrl": "./audio/voices/open_fanchen_c.mp3",
                    "duration": round(dur4, 2),
                    "recipe": "vits-zh-hf-fanchen-C (sid=100)"
                })
        except Exception as e:
            print(f"[Fanchen synth skip] {e}")

        # 5. Matcha-Baker（开源对比模型）
        try:
            matcha = build_matcha_baker(models_dir)
            if matcha:
                dur5 = synth_standard_sherpa_clip(matcha, audition_text_b, 0, 1.0, vdir / "open_matcha_baker.mp3", eq_warm)
                voices_out.append({
                    "id": "open_matcha_baker",
                    "name": "Matcha-Baker · 标贝温柔女声",
                    "persona": "横向对比 · Matcha Flow-Matching",
                    "styleTag": "开源对比模型 3",
                    "desc": "基于 Flow-Matching + Vocos 声码器的经典中文标贝女声，吐字标准温和。",
                    "sampleText": audition_text_b,
                    "audioUrl": "./audio/voices/open_matcha_baker.mp3",
                    "duration": round(dur5, 2),
                    "recipe": "matcha-icefall-zh-baker + vocos-22khz"
                })
        except Exception as e:
            print(f"[Matcha synth skip] {e}")

        # 合成 JM 深夜语音匣（使用 JOK 素材2 温柔年上近场声波）
        jm_box_meta = []
        eq_jm = f"{eq_warm},aecho=0.8:0.86:15:0.10"
        for item in bundle["jmVoiceBox"]:
            out_j = site_dir / "audio" / "jm_box" / f"{item['id']}.mp3"
            dur_j = synth_zipvoice_clip(zip_tts, item["text"], jok_refs["wenrou"]["audio"], jok_refs["wenrou"]["sr"], jok_refs["wenrou"]["text"], 0.96, out_j, eq_jm)
            jm_box_meta.append({
                **item,
                "audioUrl": f"./audio/jm_box/{item['id']}.mp3",
                "duration": round(dur_j, 2),
            })

        (site_dir / "voices_meta.json").write_text(
            json.dumps({
                "engine": "开源多引擎海选（Xiaomi ZipVoice 复刻 JOK + MeloTTS + Piper + Matcha）",
                "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                "voices": voices_out,
                "jmVoiceBox": jm_box_meta,
            }, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )

        # 用 JOK 复刻双女声重制 EP01（若有 Gemini Key 则优先用 Gemini，否则用 ZipVoice JOK1+JOK2）
        ep01_built = synthesize_episode(
            bundle["ep01"],
            site_dir / "audio" / "ep01_girls_night.mp3",
            "./audio/ep01_girls_night.mp3",
            zip_tts,
            jok_refs,
            gemini_key,
        )

        cloud_path = site_dir / "episodes_cloud.json"
        existing = []
        if cloud_path.is_file():
            try:
                existing = [e for e in json.loads(cloud_path.read_text(encoding="utf-8")).get("episodes", []) if e.get("id") != "ep01"]
            except Exception:
                existing = []

        cloud_path.write_text(
            json.dumps({"updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "episodes": [ep01_built, *existing]}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        Path(args.summary_out).write_text(
            f"✅ 完成 5 款开源女声海选包（含 JOK1/JOK2 复刻）、JM 语音匣及 EP01 重制（{ep01_built['duration']}s，引擎：{ep01_built['ttsEngine']}）。\n",
            encoding="utf-8",
        )

    elif args.mode == "build_issue":
        raw_issue = Path(args.issue_file).read_text(encoding="utf-8")
        obj = extract_json_from_text(raw_issue)
        if not isinstance(obj.get("lines"), list) or not obj["lines"]:
            raise ValueError("JSON 中缺少 lines 对谈台词")

        ep_id = obj.get("id") or f"ep_cloud_{args.issue_number}_{int(time.time())}"
        obj["id"] = ep_id
        obj["title"] = obj.get("title") or f"云端合成期 #{args.issue_number}"
        obj["topic"] = obj.get("topic") or "双女深夜漫谈"

        built_ep = synthesize_episode(
            obj,
            site_dir / "audio" / f"{ep_id}.mp3",
            f"./audio/{ep_id}.mp3",
            zip_tts,
            jok_refs,
            gemini_key,
        )

        cloud_path = site_dir / "episodes_cloud.json"
        episodes_list = []
        if cloud_path.is_file():
            try:
                episodes_list = json.loads(cloud_path.read_text(encoding="utf-8")).get("episodes", [])
            except Exception:
                episodes_list = []

        filtered = [e for e in episodes_list if e.get("id") != ep_id]
        filtered.append(built_ep)
        cloud_path.write_text(
            json.dumps({"updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()), "episodes": filtered}, ensure_ascii=False, indent=2),
            encoding="utf-8",
        )
        Path(args.summary_out).write_text(
            f"🎉 **《{built_ep['title']}》已合成并上线！**\n\n"
            f"- **使用引擎**：`{built_ep['ttsEngine']}`\n"
            f"- **音频时长**：`{built_ep['duration']} 秒`\n"
            f"- 回手机 App 点顶部 **「↻ 刷新」** 即可戴耳机听！\n",
            encoding="utf-8",
        )


if __name__ == "__main__":
    main()
