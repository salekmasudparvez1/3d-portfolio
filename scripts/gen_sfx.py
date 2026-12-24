import math
import os
import wave
import numpy as np

OUT_DIR = "assets/audio"
os.makedirs(OUT_DIR, exist_ok=True)
SR = 44100


def save_wav(filename: str, samples: np.ndarray) -> None:
    samples = np.clip(samples, -1.0, 1.0)
    pcm = (samples * 32767.0).astype(np.int16)
    path = os.path.join(OUT_DIR, filename)
    with wave.open(path, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())
    print(f"Wrote {path} ({len(samples)/SR:.3f}s)")


def env_ad(t: np.ndarray, attack: float, decay: float) -> np.ndarray:
    e = np.where(t < attack, t / max(attack, 1e-6), np.exp(-(t - attack) / max(decay, 1e-6)))
    return np.clip(e, 0.0, 1.0)


def make_hover():
    dur = 0.085
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    freq = 980.0 + 420.0 * (t / dur)
    phase = 2.0 * np.pi * np.cumsum(freq) / SR
    sig = 0.55 * np.sin(phase) + 0.25 * np.sin(2.0 * phase)
    env = env_ad(t, 0.006, 0.024)
    save_wav("sfx_hover.wav", sig * env * 0.28)


def make_click():
    dur = 0.14
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    f1 = 520.0 * np.exp(-t * 18.0) + 260.0
    p1 = 2.0 * np.pi * np.cumsum(f1) / SR
    ping = np.sin(2.0 * np.pi * 1320.0 * t) * env_ad(t, 0.002, 0.025) * 0.4
    body = np.sin(p1) * env_ad(t, 0.002, 0.035) * 0.55
    save_wav("sfx_click.wav", (ping + body) * 0.42)


def make_whoosh():
    dur = 0.42
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    rng = np.random.default_rng(42)
    noise = rng.standard_normal(len(t))
    # Simple moving-average lowpass for airy whoosh
    kernel = np.ones(28) / 28.0
    smooth = np.convolve(noise, kernel, mode="same")
    sweep = np.sin(2.0 * np.pi * np.cumsum(180.0 + 520.0 * np.sin(np.pi * t / dur)) / SR)
    env = np.sin(np.pi * t / dur) ** 1.4
    sig = (smooth * 0.45 + sweep * 0.35) * env * 0.36
    save_wav("sfx_whoosh.wav", sig)


def make_open():
    dur = 0.32
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    # Crisp ascending cyan chime (C6 -> G6)
    s1 = np.sin(2.0 * np.pi * 1046.5 * t) * env_ad(t, 0.005, 0.09)
    t2 = np.maximum(0.0, t - 0.055)
    s2 = np.where(t >= 0.055, np.sin(2.0 * np.pi * 1568.0 * t2) * env_ad(t2, 0.005, 0.11), 0.0)
    save_wav("sfx_open.wav", (s1 * 0.45 + s2 * 0.45) * 0.4)


def make_success():
    dur = 0.55
    t = np.linspace(0, dur, int(SR * dur), endpoint=False)
    notes = [(0.0, 523.25), (0.07, 659.25), (0.14, 783.99), (0.21, 1046.5)]
    out = np.zeros_like(t)
    for start, freq in notes:
        dt = np.maximum(0.0, t - start)
        mask = (t >= start).astype(float)
        out += mask * (0.7 * np.sin(2.0 * np.pi * freq * dt) + 0.25 * np.sin(4.0 * np.pi * freq * dt)) * env_ad(dt, 0.008, 0.15)
    save_wav("sfx_success.wav", out * 0.28)


if __name__ == "__main__":
    make_hover()
    make_click()
    make_whoosh()
    make_open()
    make_success()
