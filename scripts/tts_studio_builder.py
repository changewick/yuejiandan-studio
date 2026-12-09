#!/usr/bin/env python3
"""
《越简单越难》开源 Kokoro-82M-v1.1-zh 音色潜空间调制与深夜女播客合成引擎
- 解耦音色向量 [:128] 与韵律表现力向量 [128:]，融合调制 4 款专属中文女声：
  1. voice_linche  (林澈 · 清醒现实派女主播 · 清冷松弛御姐音)
  2. voice_suwei   (苏微 · 感性共情派女主播 · 温润治愈深夜电台嗓)
  3. voice_xialan  (夏岚 · 灵动轻快备选女主播 · 鲜活明快邻家音)
  4. voice_jm      (虚拟 JM · 剧内专属“夜晚的雅典娜” · 微毒舌傲娇 × 近场耳机声波)
- 内置原创深夜电台暖调电钢琴片头/片尾、轻微演播室空气底噪衔接与 -16 LUFS 播客母带级混音
"""

import argparse
import json
import os
import re
import subprocess
import time
from pathlib import Path

import numpy as np
import soundfile as sf
from kokoro_onnx import Kokoro
from misaki import zh
from mutagen.mp3 import MP3

SAMPLE_RATE = 24000


def split_zh_sentences(text: str) -> list[str]:
    """将中文长段落按句末标点切分为自然呼吸短句，并把故事常见英文缩写转为自然中文读法。"""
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
    cleaned = (
        cleaned.replace("“", "")
        .replace("”", "")
        .replace("‘", "")
        .replace("’", "")
        .replace("——", "，")
        .replace("…", "。")
        .strip()
    )
    parts = re.split(r"([。！？；!?]+)", cleaned)
    sentences: list[str] = []
    buf = ""
    for p in parts:
        if not p:
            continue
        buf += p
        if re.fullmatch(r"[。！？；!?]+", p):
            if buf.strip():
                sentences.append(buf.strip())
            buf = ""
    if buf.strip():
        sentences.append(buf.strip())

    # 对超过 65 字的超长分句按逗号做二次呼吸切分
    final_chunks: list[str] = []
    for s in sentences:
        if len(s) <= 68:
            final_chunks.append(s)
        else:
            sub = re.split(r"([，,、]+)", s)
            cur = ""
            for token in sub:
                cur += token
                if len(cur) >= 42 and re.search(r"[，,、]$", cur):
                    final_chunks.append(cur.strip())
                    cur = ""
            if cur.strip():
                final_chunks.append(cur.strip())
    return [c for c in final_chunks if c]


def make_room_pause(duration_sec: float, rng: np.random.Generator, level: float = 0.00045) -> np.ndarray:
    """生成带极微弱暖调演播室空气底噪的停顿，消除纯数字零静音的突兀断层感。"""
    n = max(1, int(duration_sec * SAMPLE_RATE))
    white = rng.normal(0.0, level, n).astype(np.float32)
    # 简易一阶低通滤波变成柔和暖底噪
    kernel = np.ones(12, dtype=np.float32) / 12.0
    warm = np.convolve(white, kernel, mode="same")
    fade = min(240, n // 4)
    if fade > 1:
        env = np.linspace(0.0, 1.0, fade, dtype=np.float32)
        warm[:fade] *= env
        warm[-fade:] *= env[::-1]
    return warm


def synth_rhodes_chord(freqs: list[float], dur: float, amp: float = 0.055) -> np.ndarray:
    """用纯 NumPy 合成温暖的深夜电台 Lo-Fi 电钢琴和弦（无版权风险）。"""
    t = np.linspace(0, dur, int(SAMPLE_RATE * dur), endpoint=False, dtype=np.float32)
    sig = np.zeros_like(t)
    for idx, f in enumerate(freqs):
        detune = 1.0 + (idx - 1.5) * 0.0007
        fundamental = np.sin(2 * np.pi * f * detune * t)
        overtone2 = 0.22 * np.sin(2 * np.pi * (2.0 * f) * t) * np.exp(-3.2 * t)
        overtone3 = 0.07 * np.sin(2 * np.pi * (3.0 * f) * t) * np.exp(-5.5 * t)
        note_env = (1.0 - np.exp(-35.0 * t)) * np.exp(-1.15 * t)
        sig += (fundamental + overtone2 + overtone3) * note_env
    # 轻柔颤音 (Tremolo)
    trem = 0.90 + 0.10 * np.sin(2 * np.pi * 3.2 * t)
    sig = sig * trem * (amp / max(1, len(freqs)) * 2.4)
    fade_out = int(0.45 * SAMPLE_RATE)
    if fade_out < len(sig):
        sig[-fade_out:] *= np.linspace(1.0, 0.0, fade_out, dtype=np.float32)
    return sig.astype(np.float32)


def make_podcast_intro() -> np.ndarray:
    """3.1 秒深夜播客暖调电钢琴片头（Fmaj9 -> Em7 -> Dm9 柔和过渡）。"""
    c1 = synth_rhodes_chord([174.61, 261.63, 329.63, 392.00], 1.05, amp=0.052)
    c2 = synth_rhodes_chord([164.81, 246.94, 293.66, 392.00], 1.00, amp=0.048)
    c3 = synth_rhodes_chord([146.83, 220.00, 261.63, 329.63], 1.35, amp=0.045)
    # 轻微交叉叠化
    ov = int(0.18 * SAMPLE_RATE)
    total = len(c1) + len(c2) + len(c3) - 2 * ov
    out = np.zeros(total, dtype=np.float32)
    p = 0
    out[p : p + len(c1)] += c1
    p += len(c1) - ov
    out[p : p + len(c2)] += c2
    p += len(c2) - ov
    out[p : p + len(c3)] += c3
    return out


def make_podcast_outro() -> np.ndarray:
    """2.3 秒深夜电台收尾暖和弦。"""
    c1 = synth_rhodes_chord([146.83, 220.00, 261.63, 329.63], 0.95, amp=0.042)
    c2 = synth_rhodes_chord([174.61, 261.63, 329.63, 440.00], 1.55, amp=0.045)
    ov = int(0.20 * SAMPLE_RATE)
    out = np.zeros(len(c1) + len(c2) - ov, dtype=np.float32)
    out[: len(c1)] += c1
    out[len(c1) - ov :] += c2
    return out


def build_custom_female_voices(kokoro: Kokoro, out_npz: Path) -> dict[str, dict]:
    """
    从 Kokoro-82M-v1.1-zh 的中文女声潜向量池 (zf_*) 中按解耦音色 [:128] 与韵律 [128:]
    进行多样性聚类与加权潜空间融合，调制出 4 款高辨识度定制女声。
    """
    all_keys = sorted(list(kokoro.voices.files))
    zf_keys = [k for k in all_keys if k.startswith("zf_")]
    if len(zf_keys) < 4:
        raise RuntimeError(f"Expected multiple zf_* Chinese female voices, found: {zf_keys}")

    print(f"[VoiceLab] Found {len(zf_keys)} native Mandarin female base voices in Kokoro-v1.1-zh: {zf_keys[:10]} ...")

    # 取句长中位数行 (row 120) 计算各女声音色子空间 [:128] 与韵律子空间 [128:] 特征，挑选声学差异最大的代表基底
    timbre_vecs = np.stack([kokoro.get_voice_style(k)[120, 0, :128] for k in zf_keys])
    prosody_vecs = np.stack([kokoro.get_voice_style(k)[120, 0, 128:] for k in zf_keys])

    # 用确定性最远点采样 (Farthest Point Sampling) 选出 8 个声学辨识度拉开的中文女声锚点
    norms = timbre_vecs / (np.linalg.norm(timbre_vecs, axis=1, keepdims=True) + 1e-8)
    selected_idx = [0]
    while len(selected_idx) < min(8, len(zf_keys)):
        sims = norms @ norms[selected_idx].T  # (N, K)
        max_sim_to_chosen = sims.max(axis=1)
        next_i = int(np.argmin(max_sim_to_chosen))
        if next_i in selected_idx:
            break
        selected_idx.append(next_i)

    anchors = [zf_keys[i] for i in selected_idx]
    while len(anchors) < 8:
        anchors.append(zf_keys[len(anchors) % len(zf_keys)])

    # 按韵律活跃度（方差）给锚点排序，确保清冷御姐、温润治愈、轻快灵动、微傲娇 JM 各自拥有鲜明性格
    prosody_energy = [float(np.std(prosody_vecs[zf_keys.index(k)])) for k in anchors]
    ranked = [k for _, k in sorted(zip(prosody_energy, anchors), key=lambda x: x[0])]
    print(f"[VoiceLab] Acoustic-diverse female anchors (calm -> lively): {ranked}")

    def get_v(name: str) -> np.ndarray:
        return kokoro.get_voice_style(name).astype(np.float32)

    has_sol = "af_sol" in all_keys
    has_maple = "af_maple" in all_keys
    has_vale = "bf_vale" in all_keys

    def fuse_disentangled(
        timbre_mix: list[tuple[str, float]],
        prosody_mix: list[tuple[str, float]],
    ) -> np.ndarray:
        t_out = np.zeros((510, 1, 128), dtype=np.float32)
        p_out = np.zeros((510, 1, 128), dtype=np.float32)
        t_w = sum(w for _, w in timbre_mix)
        p_w = sum(w for _, w in prosody_mix)
        for k, w in timbre_mix:
            t_out += get_v(k)[:, :, :128] * (w / t_w)
        for k, w in prosody_mix:
            p_out += get_v(k)[:, :, 128:] * (w / p_w)
        return np.concatenate([t_out, p_out], axis=-1).astype(np.float32)

    # 1. 林澈 (清冷松弛御姐音：沉稳中低女声音色 + 利落松弛韵律)
    v_linche = fuse_disentangled(
        timbre_mix=[(ranked[0], 0.65), (ranked[2], 0.27)] + ([("af_sol", 0.08)] if has_sol else []),
        prosody_mix=[(ranked[1], 0.62), (ranked[3], 0.30)] + ([("af_sol", 0.08)] if has_sol else []),
    )

    # 2. 苏微 (温润治愈深夜电台嗓：温暖柔和女声音色 + 细腻共情韵律)
    v_suwei = fuse_disentangled(
        timbre_mix=[(ranked[1], 0.60), (ranked[4], 0.32)] + ([("af_maple", 0.08)] if has_maple else []),
        prosody_mix=[(ranked[2], 0.58), (ranked[5], 0.34)] + ([("af_maple", 0.08)] if has_maple else []),
    )

    # 3. 夏岚 (鲜活明快邻家音：明亮清脆女声音色 + 高灵动对话韵律)
    v_xialan = fuse_disentangled(
        timbre_mix=[(ranked[-2], 0.62), (ranked[-3], 0.38)],
        prosody_mix=[(ranked[-1], 0.68), (ranked[-2], 0.32)],
    )

    # 4. 虚拟 JM / 佳美滤镜版 (清脆微傲娇 × 深夜柔软共鸣)
    v_jm = fuse_disentangled(
        timbre_mix=[(ranked[-1], 0.54), (ranked[3], 0.38)] + ([("bf_vale", 0.08)] if has_vale else []),
        prosody_mix=[(ranked[-2], 0.55), (ranked[0], 0.37)] + ([("af_maple", 0.08)] if has_maple else []),
    )

    out_npz.parent.mkdir(parents=True, exist_ok=True)
    np.savez_compressed(
        out_npz,
        voice_linche=v_linche,
        voice_suwei=v_suwei,
        voice_xialan=v_xialan,
        voice_jm=v_jm,
    )

    profiles = {
        "voice_linche": {
            "tensor": v_linche,
            "speed": 1.03,
            "eq": "highpass=f=75,equalizer=f=185:t=q:w=1.1:g=2.2,equalizer=f=3200:t=q:w=1.2:g=1.4,equalizer=f=6800:t=q:w=1.5:g=-1.8",
            "recipe": f"Timbre({ranked[0]}·65% + {ranked[2]}·27% + sol·8%) × Prosody({ranked[1]}·62% + {ranked[3]}·30%)",
        },
        "voice_suwei": {
            "tensor": v_suwei,
            "speed": 0.97,
            "eq": "highpass=f=75,equalizer=f=210:t=q:w=1.1:g=2.4,equalizer=f=3500:t=q:w=1.2:g=1.8,equalizer=f=6700:t=q:w=1.5:g=-2.0",
            "recipe": f"Timbre({ranked[1]}·60% + {ranked[4]}·32% + maple·8%) × Prosody({ranked[2]}·58% + {ranked[5]}·34%)",
        },
        "voice_xialan": {
            "tensor": v_xialan,
            "speed": 1.05,
            "eq": "highpass=f=80,equalizer=f=230:t=q:w=1.2:g=1.6,equalizer=f=3800:t=q:w=1.2:g=2.0,equalizer=f=7000:t=q:w=1.5:g=-1.6",
            "recipe": f"Timbre({ranked[-2]}·62% + {ranked[-3]}·38%) × Prosody({ranked[-1]}·68% + {ranked[-2]}·32%)",
        },
        "voice_jm": {
            "tensor": v_jm,
            "speed": 1.00,
            "eq": "highpass=f=78,equalizer=f=205:t=q:w=1.1:g=2.0,equalizer=f=3600:t=q:w=1.1:g=2.1,aecho=0.8:0.86:16:0.11",
            "recipe": f"Timbre({ranked[-1]}·54% + {ranked[3]}·38% + vale·8%) × Near-Field Headphone Air",
        },
    }
    return profiles


def synth_turn_wav(
    text: str,
    profile: dict,
    kokoro: Kokoro,
    g2p: zh.ZHG2P,
    rng: np.random.Generator,
    out_mp3: Path,
) -> float:
    """将单轮对话切句合成，加入句间自然呼吸底噪，并用 ffmpeg 做人声暖调 EQ 与响度标准化。"""
    chunks = split_zh_sentences(text)
    pieces: list[np.ndarray] = []

    for i, ch in enumerate(chunks):
        # 将中文逗号转为空格分隔，帮助音素切分产生更自然的微气口
        norm_ch = re.sub(r"[，、,]+", ", ", ch)
        phonemes, _ = g2p(norm_ch)
        phonemes = (phonemes or "").strip()
        if not phonemes:
            continue
        samples, _ = kokoro.create(
            phonemes,
            voice=profile["tensor"],
            speed=profile["speed"],
            is_phonemes=True,
            trim=True,
        )
        samples = np.asarray(samples, dtype=np.float32)
        # 首尾 12ms 微淡入淡出消除切点咔哒声
        fade = min(280, len(samples) // 6)
        if fade > 2:
            env = np.linspace(0.0, 1.0, fade, dtype=np.float32)
            samples[:fade] *= env
            samples[-fade:] *= env[::-1]
        pieces.append(samples)
        if i < len(chunks) - 1:
            pause_s = float(rng.uniform(0.17, 0.27))
            pieces.append(make_room_pause(pause_s, rng))

    if not pieces:
        pieces.append(make_room_pause(0.4, rng))

    raw_wav = out_mp3.with_suffix(".raw.wav")
    full = np.concatenate(pieces)
    sf.write(str(raw_wav), full, SAMPLE_RATE)

    af_chain = f"{profile['eq']},alimiter=limit=0.93,loudnorm=I=-16:TP=-1.5:LRA=11"
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(raw_wav),
            "-af",
            af_chain,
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
    raw_wav.unlink(missing_ok=True)
    return float(MP3(str(out_mp3)).info.length)


def encode_aux_mp3(samples: np.ndarray, out_mp3: Path) -> float:
    raw_wav = out_mp3.with_suffix(".raw.wav")
    sf.write(str(raw_wav), samples, SAMPLE_RATE)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-i",
            str(raw_wav),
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
    raw_wav.unlink(missing_ok=True)
    return float(MP3(str(out_mp3)).info.length)


def resolve_voice_id(line: dict, host_a_voice: str, host_b_voice: str, profiles: dict) -> str:
    explicit = line.get("voice", "")
    if explicit in profiles:
        return explicit
    spk = line.get("speaker", "")
    role = line.get("role", "")
    if "夏岚" in spk:
        return "voice_xialan"
    if "JM" in spk or "佳美" in spk:
        return "voice_jm"
    if "苏微" in spk or "共情" in role or "温度" in role:
        return host_b_voice
    if "林澈" in spk or "清醒" in role or "考据" in role or "挑刺" in role:
        return host_a_voice
    return host_a_voice


def synthesize_episode(
    ep_obj: dict,
    out_mp3: Path,
    audio_rel_url: str,
    profiles: dict,
    kokoro: Kokoro,
    g2p: zh.ZHG2P,
    host_a_voice: str = "voice_linche",
    host_b_voice: str = "voice_suwei",
) -> dict:
    rng = np.random.default_rng(20261209)
    tmp_dir = Path("/tmp/kokoro_ep_build") / ep_obj["id"]
    tmp_dir.mkdir(parents=True, exist_ok=True)

    intro_mp3 = tmp_dir / "00_intro.mp3"
    intro_dur = encode_aux_mp3(make_podcast_intro(), intro_mp3)

    lead_gap_mp3 = tmp_dir / "00_lead_gap.mp3"
    lead_gap_dur = encode_aux_mp3(make_room_pause(0.32, rng), lead_gap_mp3)

    outro_mp3 = tmp_dir / "99_outro.mp3"
    encode_aux_mp3(make_podcast_outro(), outro_mp3)

    concat_files: list[Path] = [intro_mp3, lead_gap_mp3]
    cursor = intro_dur + lead_gap_dur
    timed_lines = []

    lines = ep_obj.get("lines", [])
    for idx, line in enumerate(lines):
        vid = resolve_voice_id(line, host_a_voice, host_b_voice, profiles)
        turn_mp3 = tmp_dir / f"turn_{idx:03d}.mp3"
        print(f"  -> Synthesizing turn {idx + 1}/{len(lines)} [{line.get('speaker')} / {vid}] ...")
        dur = synth_turn_wav(line["text"], profiles[vid], kokoro, g2p, rng, turn_mp3)
        start = round(cursor, 3)
        end = round(cursor + dur, 3)
        timed_lines.append(
            {
                **line,
                "voice": vid,
                "start": start,
                "end": end,
                "duration": round(dur, 3),
            }
        )
        concat_files.append(turn_mp3)
        cursor += dur

        gap_sec = float(rng.uniform(0.24, 0.38)) if idx < len(lines) - 1 else 0.45
        gap_mp3 = tmp_dir / f"gap_{idx:03d}.mp3"
        gap_dur = encode_aux_mp3(make_room_pause(gap_sec, rng), gap_mp3)
        concat_files.append(gap_mp3)
        cursor += gap_dur

    concat_files.append(outro_mp3)

    list_txt = tmp_dir / "concat.txt"
    list_txt.write_text("\n".join(f"file '{p}'" for p in concat_files), encoding="utf-8")

    out_mp3.parent.mkdir(parents=True, exist_ok=True)
    subprocess.run(
        [
            "ffmpeg",
            "-y",
            "-f",
            "concat",
            "-safe",
            "0",
            "-i",
            str(list_txt),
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
    final_dur = round(float(MP3(str(out_mp3)).info.length), 2)
    print(f"[Episode Ready] {out_mp3} ({final_dur}s, {out_mp3.stat().st_size // 1024} KB)")

    return {
        **ep_obj,
        "hasPrebuiltAudio": True,
        "audioUrl": audio_rel_url,
        "ttsEngine": "Kokoro-82M-v1.1-zh 开源潜向量定制女声",
        "duration": final_dur,
        "lines": timed_lines,
    }


def extract_json_from_text(raw: str) -> dict:
    # 优先匹配 ```json ... ``` 代码块
    fenced = re.search(r"```(?:json)?\s*(\{[\s\S]*?\})\s*```", raw)
    if fenced:
        return json.loads(fenced.group(1))
    brace = re.search(r"\{[\s\S]*\}", raw)
    if not brace:
        raise ValueError("未在提交内容中找到合法的 JSON 对象")
    return json.loads(brace.group(0))


def main() -> None:
    parser = argparse.ArgumentParser()
    parser.add_argument("--mode", choices=["init_all", "build_issue"], required=True)
    parser.add_argument("--model-dir", default="/tmp/kokoro_models")
    parser.add_argument("--data-json", default="data/ep01_girls_night.json")
    parser.add_argument("--site-dir", required=True)
    parser.add_argument("--issue-file", default="")
    parser.add_argument("--issue-number", default="0")
    parser.add_argument("--summary-out", default="/tmp/tts_summary.md")
    args = parser.parse_args()

    model_dir = Path(args.model_dir)
    site_dir = Path(args.site_dir)
    kokoro = Kokoro(
        str(model_dir / "kokoro-v1.1-zh.onnx"),
        str(model_dir / "voices-v1.1-zh.bin"),
        vocab_config=str(model_dir / "config.json"),
    )
    g2p = zh.ZHG2P(version="1.1")

    profiles = build_custom_female_voices(
        kokoro, site_dir / "audio" / "voices" / "custom_voices_4pack.npz"
    )
    rng = np.random.default_rng(42)

    if args.mode == "init_all":
        bundle = json.loads(Path(args.data_json).read_text(encoding="utf-8"))

        # 1. 合成 4 款女声试音卡
        voices_meta = []
        for v in bundle["voices"]:
            vid = v["id"]
            out_v = site_dir / "audio" / "voices" / f"{vid}.mp3"
            out_v.parent.mkdir(parents=True, exist_ok=True)
            print(f"[Audition] Synthesizing {v['name']} ({vid}) ...")
            dur = synth_turn_wav(v["sampleText"], profiles[vid], kokoro, g2p, rng, out_v)
            voices_meta.append(
                {
                    **v,
                    "audioUrl": f"./audio/voices/{vid}.mp3",
                    "duration": round(dur, 2),
                    "recipe": profiles[vid]["recipe"],
                }
            )

        # 2. 合成 2 段“JM 深夜语音匣”原声剧场
        jm_box_meta = []
        for item in bundle["jmVoiceBox"]:
            vid = item.get("voice", "voice_jm")
            out_j = site_dir / "audio" / "jm_box" / f"{item['id']}.mp3"
            out_j.parent.mkdir(parents=True, exist_ok=True)
            print(f"[JM Box] Synthesizing {item['title']} ...")
            dur = synth_turn_wav(item["text"], profiles[vid], kokoro, g2p, rng, out_j)
            jm_box_meta.append(
                {
                    **item,
                    "audioUrl": f"./audio/jm_box/{item['id']}.mp3",
                    "duration": round(dur, 2),
                }
            )

        (site_dir / "voices_meta.json").write_text(
            json.dumps(
                {
                    "engine": "Kokoro-82M-v1.1-zh (Apache-2.0 Open-Source Disentangled Style-Vector Blend)",
                    "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "voices": voices_meta,
                    "jmVoiceBox": jm_box_meta,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        # 3. 合成全新双女深夜漫谈 EP01
        ep01_built = synthesize_episode(
            bundle["ep01"],
            site_dir / "audio" / "ep01_girls_night.mp3",
            "./audio/ep01_girls_night.mp3",
            profiles,
            kokoro,
            g2p,
            host_a_voice="voice_linche",
            host_b_voice="voice_suwei",
        )

        cloud_path = site_dir / "episodes_cloud.json"
        existing_eps = []
        if cloud_path.is_file():
            try:
                old = json.loads(cloud_path.read_text(encoding="utf-8"))
                existing_eps = [e for e in old.get("episodes", []) if e.get("id") != "ep01"]
            except Exception:
                existing_eps = []

        cloud_path.write_text(
            json.dumps(
                {
                    "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "episodes": [ep01_built, *existing_eps],
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )
        Path(args.summary_out).write_text(
            f"✅ 已完成 4 款开源定制女声、2 段 JM 深夜语音匣与 EP01 双女漫谈合成（全长 {ep01_built['duration']} 秒）。\n",
            encoding="utf-8",
        )

    elif args.mode == "build_issue":
        raw_issue = Path(args.issue_file).read_text(encoding="utf-8")
        obj = extract_json_from_text(raw_issue)
        if not isinstance(obj.get("lines"), list) or not obj["lines"]:
            raise ValueError("JSON 中缺少有效的 lines 对谈台词列表")

        ep_id = obj.get("id") or f"ep_cloud_{args.issue_number}_{int(time.time())}"
        obj["id"] = ep_id
        obj["title"] = obj.get("title") or f"云端合成期 #{args.issue_number}"
        obj["topic"] = obj.get("topic") or "双女深夜漫谈 · 开源 Kokoro 定制女声合成"

        pair = obj.get("voicePair", ["voice_linche", "voice_suwei"])
        host_a = pair[0] if len(pair) > 0 and pair[0] in profiles else "voice_linche"
        host_b = pair[1] if len(pair) > 1 and pair[1] in profiles else "voice_suwei"

        rel_mp3 = f"./audio/{ep_id}.mp3"
        built_ep = synthesize_episode(
            obj,
            site_dir / "audio" / f"{ep_id}.mp3",
            rel_mp3,
            profiles,
            kokoro,
            g2p,
            host_a_voice=host_a,
            host_b_voice=host_b,
        )

        cloud_path = site_dir / "episodes_cloud.json"
        episodes_list = []
        if cloud_path.is_file():
            try:
                episodes_list = json.loads(cloud_path.read_text(encoding="utf-8")).get("episodes", [])
            except Exception:
                episodes_list = []

        # 保持 ep01 在首位，其余新期数按顺序追加或覆盖同 ID
        filtered = [e for e in episodes_list if e.get("id") != ep_id]
        filtered.append(built_ep)

        cloud_path.write_text(
            json.dumps(
                {
                    "updatedAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
                    "episodes": filtered,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

        Path(args.summary_out).write_text(
            f"🎉 **《{built_ep['title']}》双女声播客合成完毕！**\n\n"
            f"- **开源语音模型**：`Kokoro-82M-v1.1-zh` 潜空间定制女声（`{host_a}` × `{host_b}`）\n"
            f"- **音频时长**：`{built_ep['duration']} 秒`（含深夜电台暖调电钢琴片头与 `-16 LUFS` 混音）\n"
            f"- **收听方式**：回到你的 iPhone 桌面 App **《越简单越难》**，点一下顶部的 **「刷新云端」**（或重新打开 App）即可直接戴耳机收听！\n"
            f"- **直达链接**：https://changewick.github.io/yuejiandan-studio/\n",
            encoding="utf-8",
        )


if __name__ == "__main__":
    main()
