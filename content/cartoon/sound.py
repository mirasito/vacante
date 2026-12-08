"""Музыка и звуки мультика дня: всё синтезируется кодом (без сэмплов и платных сервисов).

python content/cartoon/sound.py DIR   → DIR/audio.wav (стерео 44,1 кГц) из DIR/timeline.json, DIR/sfx.json и DIR/voice.wav
До поворота сюжета (timeline.turn) — «крадущееся» пиццикато ре минор, с поворота — весёлый грув до мажор,
финальный аккорд на концовке (timeline.end). Звуки сцен — sfx.json (cartoon.js window.sfx), музыка и эффекты
приглушаются под голосом. Инструменты и эффекты взяты из мультика «Рядом с домом» (cartoons/ryadom-s-domom/audio.py).
"""
import json
import sys
import wave
from pathlib import Path

import numpy as np
from scipy.signal import butter, resample_poly, sosfilt

SR = 44100
RNG = np.random.default_rng(3)
BPM = 128
SPB = 60 / BPM


def mtof(m):
    return 440.0 * 2 ** ((m - 69) / 12)


def tt(dur):
    return np.arange(int(dur * SR)) / SR


def bp(x, lo, hi, order=2):
    return sosfilt(butter(order, [lo, hi], btype='band', fs=SR, output='sos'), x)


def hp(x, f, order=2):
    return sosfilt(butter(order, f, btype='high', fs=SR, output='sos'), x)


def lp(x, f, order=2):
    return sosfilt(butter(order, f, btype='low', fs=SR, output='sos'), x)


def noise(dur):
    return RNG.uniform(-1, 1, int(dur * SR))


def env_ad(n, a, d):
    t = np.arange(n) / SR
    e = np.minimum(1, t / max(a, 1e-4)) * np.exp(-np.maximum(0, t - a) / max(d, 1e-4))
    return e


def sweep(f0, f1, dur, shape='exp'):
    t = tt(dur)
    if shape == 'exp':
        f = f0 * (f1 / f0) ** (t / dur)
    else:
        f = f0 + (f1 - f0) * (t / dur)
    return np.sin(2 * np.pi * np.cumsum(f) / SR)


# ---------- инструменты ----------
def ks(freq, dur, decay=0.995, bright=0.6, seed=0):
    """Карплус–Стронг: щипок струны (пиццикато, укулеле)."""
    n = int(dur * SR)
    N = max(2, int(SR / freq))
    rng = np.random.default_rng(seed)
    buf = rng.uniform(-1, 1, N)
    buf = bright * buf + (1 - bright) * 0.5 * (buf + np.roll(buf, 1))
    out = np.zeros(n + N)
    k = 0
    while k < n:
        out[k:k + N] = buf
        buf = decay * 0.5 * (buf + np.roll(buf, -1))
        k += N
    out = out[:n]
    return out - np.mean(out)


def marimba(freq, dur=0.5):
    t = tt(dur)
    x = np.sin(2 * np.pi * freq * t) * np.exp(-t * 9)
    x += 0.35 * np.sin(2 * np.pi * freq * 3.93 * t) * np.exp(-t * 30)
    x += 0.12 * np.sin(2 * np.pi * freq * 9.2 * t) * np.exp(-t * 70)
    return x * np.minimum(1, t / 0.002)


def glock(freq, dur=1.2, decay=1.0):
    t = tt(dur)
    x = np.sin(2 * np.pi * freq * t) * np.exp(-t * 3.2 / decay)
    x += 0.45 * np.sin(2 * np.pi * freq * 2.756 * t) * np.exp(-t * 7 / decay)
    x += 0.22 * np.sin(2 * np.pi * freq * 5.404 * t) * np.exp(-t * 14 / decay)
    return x * np.minimum(1, t / 0.0015)


def kick(dur=0.45, g=1.0):
    t = tt(dur)
    f = 48 + 110 * np.exp(-t * 32)
    x = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 7.5)
    x += 0.25 * hp(noise(dur), 2000) * np.exp(-t * 300)
    return np.tanh(1.6 * x) * g


def clap(dur=0.25):
    n = noise(dur)
    t = tt(dur)
    e = np.zeros_like(t)
    for off in (0, 0.011, 0.022):
        e += (t >= off) * np.exp(-np.maximum(0, t - off) * (90 if off < 0.02 else 18))
    return bp(n, 900, 3200) * e * 0.9


def hat(dur=0.06, d=0.025):
    t = tt(dur)
    return hp(noise(dur), 7000) * np.exp(-t / d) * 0.5


def shaker(dur=0.08):
    t = tt(dur)
    return bp(noise(dur), 4500, 9500) * np.minimum(1, t / 0.012) * np.exp(-t / 0.03) * 0.35


def crash(dur=1.8):
    t = tt(dur)
    return hp(noise(dur), 3500) * np.exp(-t / 0.5) * 0.4


def bass(freq, dur=0.35):
    t = tt(dur)
    x = np.sin(2 * np.pi * freq * t) + 0.35 * np.sin(2 * np.pi * 2 * freq * t) + 0.12 * np.sin(2 * np.pi * 3 * freq * t)
    e = np.minimum(1, t / 0.004) * np.exp(-t / 0.18)
    return np.tanh(1.4 * x * e) * 0.8


# ---------- микшер ----------
class Bus:
    def __init__(self, dur):
        self.L = np.zeros(int(dur * SR) + SR)
        self.R = np.zeros_like(self.L)

    def add(self, t, x, g=1.0, pan=0.0):
        i = round(t * SR)
        if i < 0:
            x = x[-i:]
            i = 0
        j = min(len(self.L), i + len(x))
        if j <= i:
            return
        gl = g * np.cos((pan + 1) * np.pi / 4) * np.sqrt(2)
        gr = g * np.sin((pan + 1) * np.pi / 4) * np.sqrt(2)
        self.L[i:j] += x[:j - i] * gl
        self.R[i:j] += x[:j - i] * gr


# ---------- музыка ----------
def music(dur, turn, end):
    """Часть 1 (ре минор) до turn, часть 2 (до мажор) с turn; темп части 2 подгоняется под финальный аккорд в end."""
    bus = Bus(dur)
    stop = turn - 0.04 if turn > 1.5 else 0.0
    barA = [50, None, 53, None, 57, 56, 57, None]
    barB = [55, None, 58, None, 62, 61, 62, None]
    barC = [57, None, 61, None, 64, None, 61, 57]
    seq = [barA, barB, barA, barC]
    chords = [[62, 65, 69], [62, 67, 70], [62, 65, 69], [61, 64, 69]]
    t, bar = 0.0, 0
    while t < stop:
        inten = min(1.0, t / 8.5)
        for k, m in enumerate(seq[bar % len(seq)]):
            tn = t + k * SPB / 2
            if tn >= stop:
                break
            if m is not None:
                bus.add(tn, ks(mtof(m), 0.45, decay=0.985, bright=0.75, seed=int(m * 7 + k)), 0.55)
                bus.add(tn, bass(mtof(m - 12), 0.22), 0.35)
            bus.add(tn, hat(), 0.25 + 0.2 * inten, pan=0.3)
            if k in (0, 4) and t >= SPB * 4:
                bus.add(tn, kick(), 0.55 + 0.2 * inten)
            if k in (2, 6) and t >= 3.75:
                bus.add(tn, clap(), 0.25 + 0.25 * inten, pan=-0.1)
        if t >= 3.0:
            ch = chords[bar % len(chords)]
            pat = [ch[2] + 12, ch[0] + 12, ch[1] + 12, ch[0] + 12]
            for k in range(16):
                tn = t + k * SPB / 4
                if tn >= stop:
                    break
                bus.add(tn, marimba(mtof(pat[k % 4])), 0.10 + 0.16 * inten, pan=-0.35 if k % 2 else 0.35)
        t += SPB * 4
        bar += 1
    if stop > 0:
        cut, fade = int(stop * SR), int(0.03 * SR)
        for ch in (bus.L, bus.R):
            ch[cut:cut + fade] *= np.linspace(1, 0, len(ch[cut:cut + fade]))
            ch[cut + fade:] = 0

    start2 = stop + 0.04 if stop > 0 else 0.0
    prog_ = [[60, 64, 67, 72], [59, 62, 67, 71], [57, 60, 64, 69], [57, 60, 65, 69], [60, 64, 67, 72]]
    roots = [48, 43, 45, 41]
    strum = [0, 1, 1.5, 2.5, 3, 3.5]
    melody = [
        [(0, 76), (1, 79), (2, 84), (3, 79)],
        [(0, 74), (1, 79), (2, 83), (2.5, 81), (3, 79)],
        [(0, 72), (1, 76), (2, 81), (3, 76)],
        [(0, 72), (1, 77), (2, 81), (3, 84)],
    ]
    span = max(0.5, end - start2)
    nb = max(1, round(span / (4 * 60 / 118)))  # около 118 ударов в минуту
    spb = span / (4 * nb)
    bar_len = spb * 4
    for bi in range(nb + 40):
        t0 = start2 + bi * bar_len
        if t0 >= dur - 0.3:
            break
        final, after = bi == nb, bi > nb
        if final:
            for si, m in enumerate(prog_[4]):
                bus.add(t0 + si * 0.018, ks(mtof(m), 1.8, decay=0.9993, bright=0.55, seed=si + 99), 0.38, pan=-0.2 + si * 0.13)
            bus.add(t0, crash(), 0.5)
            for i, m in enumerate([84, 88, 91, 96]):
                bus.add(t0 + 0.07 * i, glock(mtof(m), 1.6), 0.22, pan=-0.3 + 0.2 * i)
        ch = prog_[bi % 4] if bi < nb else (prog_[4] if final or bi % 2 == 0 else prog_[3])
        soft = 0.55 if final or after else (0.8 if bi == 0 and stop == 0 else 1.0)
        for st in strum:
            if final and st == 0:
                continue
            tn = t0 + st * spb
            down = st == int(st)
            order = ch if down else ch[::-1]
            for si, m in enumerate(order):
                bus.add(tn + si * 0.012, ks(mtof(m), 0.6, decay=0.997, bright=0.5, seed=si + int(st * 10) + (bi % 4) * 31), (0.2 if down else 0.14) * soft, pan=-0.25 + si * 0.15)
        for k in range(4):
            tn = t0 + k * spb
            if k in (0, 2):
                bus.add(tn, kick(), 0.85 * soft)
            else:
                bus.add(tn, clap(), 0.55 * soft, pan=0.05)
        for k in range(16):
            bus.add(t0 + k * spb / 4, shaker(), (0.28 if k % 2 else 0.18) * soft, pan=0.4)
        for bt in (0, 1.5, 2, 3.5):
            bus.add(t0 + bt * spb, bass(mtof(roots[bi % 4] if bi < nb else (48 if ch is prog_[4] else 41))), 0.75 * soft)
        for bt, m in (melody[bi % 4] if bi < nb else []):
            bus.add(t0 + bt * spb, glock(mtof(m), 0.9), 0.2, pan=0.2)
    return bus


# ---------- эффекты ----------
def sfx_sound(name, ev):
    p = ev.get('pitch', 0)
    if name == 'caption':
        t = tt(0.09)
        return 0.35 * sweep(320, 820, 0.09) * np.exp(-t * 35) + 0.08 * bp(noise(0.09), 2000, 6000) * np.exp(-t * 60)
    if name == 'ping':
        f = mtof(84 + p)
        a = glock(f, 0.12) * np.exp(-tt(0.12) * 20)
        b = glock(f * 1.335, 0.45)
        x = np.zeros(int(0.52 * SR))
        x[:len(a)] += a
        o = int(0.07 * SR)
        x[o:o + len(b)] += b[:len(x) - o]
        return 0.5 * x
    if name == 'bubble':
        t = tt(0.09)
        f0 = 260 * 2 ** (p / 12)
        return 0.75 * sweep(f0, f0 * 4.5, 0.09) * np.exp(-t * 30) * np.minimum(1, t / 0.003)
    if name == 'sweat':
        t = tt(0.12)
        return 0.45 * sweep(1800, 650, 0.12) * np.exp(-t * 25)
    if name in ('swoosh_soft', 'whoosh', 'whoosh_down', 'swish'):
        dur = {'swish': 0.2, 'swoosh_soft': 0.38, 'whoosh': 0.42, 'whoosh_down': 0.42}[name]
        n = noise(dur)
        t = tt(dur)
        steps = 24
        out = np.zeros_like(n)
        seg = len(n) // steps
        for i in range(steps):
            u = i / steps
            fc = (700 + 3500 * u) if name != 'whoosh_down' else (4200 - 3500 * u)
            if name == 'swish':
                fc = 2500 + 4000 * u
            sl = slice(i * seg, (i + 1) * seg if i < steps - 1 else len(n))
            out[sl] = bp(n, fc * 0.7, min(fc * 1.4, 20000))[sl]
        e = np.sin(np.pi * np.clip(t / dur, 0, 1)) ** 1.5
        return out * e * (0.9 if name != 'swish' else 0.6)
    if name == 'send':
        t = tt(0.16)
        x = 0.4 * sweep(500, 1500, 0.16) * np.exp(-t * 18)
        x += 0.25 * bp(noise(0.16), 1500, 6000) * np.sin(np.pi * t / 0.16)
        return x
    if name == 'nope':
        x = np.zeros(int(0.42 * SR))
        for i, (f0, f1) in enumerate([(330, 300), (230, 180)]):
            t = tt(0.17)
            s = np.sign(sweep(f0, f1, 0.17)) * 0.5 + 0.5 * sweep(f0, f1, 0.17)
            s = lp(s, 1400) * np.minimum(1, t / 0.005) * np.exp(-t * 9)
            o = int(i * 0.15 * SR)
            x[o:o + len(s)] += s
        return 0.55 * x
    if name == 'scratch':
        dur = 0.32
        t = tt(dur)
        fc = 900 + 1800 * np.abs(np.sin(2 * np.pi * 5.5 * t))
        n = noise(dur)
        out = np.zeros_like(n)
        seg = 220
        for i in range(0, len(n), seg):
            c = fc[i]
            out[i:i + seg] = bp(n[max(0, i - 2000):i + seg], c * 0.6, c * 1.5)[-len(n[i:i + seg]):]
        tone = sweep(300, 900, dur, 'lin') * 0.3
        return 0.9 * (out + tone) * np.minimum(1, t / 0.01) * np.exp(-t * 4)
    if name == 'sadtrombone':
        notes = [(58, 0.17), (57, 0.17), (56, 0.5)]
        xs = []
        for i, (m, d) in enumerate(notes):
            t = tt(d)
            vib = (i == 2) * 0.012 * np.sin(2 * np.pi * 6 * t) * np.minimum(1, t / 0.15)
            f = mtof(m - 12) * (1 + vib) * (1 - (i == 2) * 0.03 * t / d)
            ph = 2 * np.pi * np.cumsum(f) / SR
            saw = 2 * ((ph / (2 * np.pi)) % 1) - 1
            wah = 0.5 - 0.5 * np.cos(2 * np.pi * np.clip(t / d, 0, 1))
            out = np.zeros_like(saw)
            seg = 441
            for k in range(0, len(saw), seg):
                fc = 500 + 1600 * wah[k]
                out[k:k + seg] = lp(saw[max(0, k - 3000):k + seg], fc)[-len(saw[k:k + seg]):]
            e = np.minimum(1, t / 0.02) * np.minimum(1, (d - t) / 0.04)
            xs.append(out * e)
        return 0.5 * np.concatenate(xs)
    if name == 'cloud':
        t = tt(0.5)
        return 0.5 * lp(noise(0.5), 180) * np.minimum(1, t / 0.08) * np.exp(-t * 6) * 3
    if name == 'slide_down':
        t = tt(0.42)
        f = 2200 * (600 / 2200) ** (t / 0.42) * (1 + 0.01 * np.sin(2 * np.pi * 7 * t))
        return 0.22 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.minimum(1, t / 0.03)
    if name == 'slide_up':
        t = tt(0.38)
        f = 420 * (1700 / 420) ** (t / 0.38) * (1 + 0.012 * np.sin(2 * np.pi * 8 * t))
        return 0.22 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.minimum(1, t / 0.02) * np.exp(-t * 2)
    if name == 'puff':
        t = tt(0.22)
        return 0.6 * lp(noise(0.22), 900) * np.minimum(1, t / 0.005) * np.exp(-t * 18)
    if name in ('boing', 'jump'):
        dur = 0.6 if name == 'boing' else 0.32
        t = tt(dur)
        f = 150 + 260 * (1 - np.exp(-t * 10)) + 70 * np.sin(2 * np.pi * 15 * t) * np.exp(-t * 5)
        if name == 'jump':
            f = 250 + 500 * (1 - np.exp(-t * 14))
        s = np.tanh(2.5 * np.sin(2 * np.pi * np.cumsum(f) / SR))
        return 0.45 * lp(s, 2500) * np.minimum(1, t / 0.004) * np.exp(-t * (4.5 if name == 'boing' else 9))
    if name == 'riser':
        dur = ev.get('dur', 0.5)
        t = tt(dur)
        x = 0.25 * sweep(300, 1800, dur) + 0.5 * hp(noise(dur), 3000)
        return x * (t / dur) ** 2
    if name == 'reveal':
        x = kick(0.7, 1.0)
        c = np.zeros(int(1.4 * SR))
        c[:len(x)] += x
        cr = crash(1.4)
        c += cr[:len(c)] * 0.9
        for i, m in enumerate([72, 76, 79, 84]):
            g = glock(mtof(m + 12), 1.2)
            o = int(i * 0.035 * SR)
            c[o:o + len(g)] += 0.18 * g[:len(c) - o]
        return 0.8 * c
    if name == 'tick':
        t = tt(0.02)
        return 0.25 * np.sin(2 * np.pi * 2400 * t) * np.exp(-t * 300)
    if name == 'marker':
        x = np.zeros(int(0.3 * SR))
        for i in range(2):
            t = tt(0.1)
            s = sweep(1500, 2600, 0.1) * np.sin(np.pi * t / 0.1) * (1 + 0.3 * np.sin(2 * np.pi * 70 * t))
            o = int(i * 0.13 * SR)
            x[o:o + len(s)] += s
        return 0.12 * x
    if name == 'tap':
        t = tt(0.06)
        return 0.6 * (np.sin(2 * np.pi * 1100 * t) * np.exp(-t * 120) + 0.4 * hp(noise(0.06), 3000) * np.exp(-t * 400))
    if name == 'success':
        x = np.zeros(int(1.4 * SR))
        for i, m in enumerate([84, 88, 91, 96]):
            g = glock(mtof(m), 1.0)
            o = int(i * 0.075 * SR)
            x[o:o + len(g)] += g[:len(x) - o]
        return 0.4 * x
    if name == 'notify':
        x = np.zeros(int(1.0 * SR))
        for i, m in enumerate([88, 84]):
            g = glock(mtof(m), 0.8)
            o = int(i * 0.13 * SR)
            x[o:o + len(g)] += g[:len(x) - o]
        return 0.45 * x
    if name == 'confetti':
        t = tt(0.9)
        x = 0.9 * bp(noise(0.9), 300, 5000) * np.exp(-t * 60)
        x += 0.5 * lp(noise(0.9), 200) * np.exp(-t * 25)
        r = np.random.default_rng(11)
        for k in range(14):
            o = int((0.05 + r.uniform(0, 0.75)) * SR)
            g = glock(mtof(90 + r.integers(0, 12)), 0.25) * 0.12
            x[o:o + len(g)] += g[:len(x) - o]
        return x
    if name == 'sting':
        x = np.zeros(int(1.5 * SR))
        for i, m in enumerate([96, 100, 103, 108]):
            g = glock(mtof(m), 1.0)
            o = int(i * 0.05 * SR)
            x[o:o + len(g)] += g[:len(x) - o]
        return 0.16 * x
    if name == 'plus':
        x = np.zeros(int(0.5 * SR))
        for i, m in enumerate([84, 91]):
            g = glock(mtof(m), 0.4)
            o = int(i * 0.06 * SR)
            x[o:o + len(g)] += g[:len(x) - o]
        t = tt(0.08)
        x[:len(t)] += 0.4 * sweep(400, 1100, 0.08) * np.exp(-t * 35)
        return 0.35 * x
    if name == 'pop_small':
        t = tt(0.06)
        return 0.35 * sweep(500, 1300, 0.06) * np.exp(-t * 45)
    if name == 'wind':  # метель: шум с медленно гуляющим фильтром
        dur = ev.get('dur', 6.0)
        t = tt(dur)
        n = noise(dur)
        out = np.zeros_like(n)
        seg = 2205
        for i in range(0, len(n), seg):
            fc = 700 + 300 * np.sin(2 * np.pi * 0.37 * t[i]) + 150 * np.sin(2 * np.pi * 0.91 * t[i] + 1)
            out[i:i + seg] = bp(n[max(0, i - 4000):i + seg], fc * 0.6, fc * 1.6)[-len(n[i:i + seg]):]
        e = np.minimum(1, t / 0.8) * np.minimum(1, (dur - t) / 0.6)
        return 0.35 * out * e
    if name == 'brr':  # стук зубов
        x = np.zeros(int(0.75 * SR))
        for k in range(16):
            tk = tt(0.018)
            c = 0.6 * hp(noise(0.018), 2500) * np.exp(-tk * 260) + 0.3 * np.sin(2 * np.pi * 1700 * tk) * np.exp(-tk * 300)
            o = int(k * 0.042 * SR)
            x[o:o + len(c)] += c
        return 0.5 * x
    if name == 'bus':  # автобус проезжает мимо: гул мотора и шорох шин, панорама слева направо
        dur = ev.get('dur', 1.1) + 0.3
        t = tt(dur)
        f = 62 * (1 + 0.08 * np.tanh((t - dur / 2) * -6))  # допплер
        ph = 2 * np.pi * np.cumsum(f) / SR
        eng = np.tanh(2.2 * (np.sin(ph) + 0.5 * np.sin(2 * ph) + 0.3 * np.sin(3 * ph)))
        eng = lp(eng, 900) + 0.4 * bp(noise(dur), 300, 2500)
        e = np.exp(-((t - dur * 0.45) / (dur * 0.28)) ** 2)
        return 0.7 * eng * e
    if name == 'freeze':  # иней: хрустальные искры
        dur = ev.get('dur', 2.0)
        x = np.zeros(int((dur + 1.0) * SR))
        r = np.random.default_rng(17)
        for k in range(int(dur * 9)):
            o = int(r.uniform(0, dur) * SR)
            g = glock(mtof(96 + r.integers(0, 10)), 0.5) * (0.05 + 0.06 * o / len(x))
            x[o:o + len(g)] += g[:len(x) - o]
        return x
    if name == 'boing_small':
        t = tt(0.25)
        f = 500 + 400 * (1 - np.exp(-t * 18)) + 60 * np.sin(2 * np.pi * 22 * t)
        return 0.3 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 10)
    if name == 'snowburst':  # снег разлетается
        t = tt(0.7)
        x = 0.8 * lp(noise(0.7), 1600) * np.minimum(1, t / 0.004) * np.exp(-t * 7)
        x += 0.4 * hp(noise(0.7), 4000) * np.exp(-t * 12)
        return x
    if name == 'thud':  # дом встаёт на карту
        t = tt(0.4)
        f = 90 + 120 * np.exp(-t * 25)
        return 0.7 * np.tanh(2 * np.sin(2 * np.pi * np.cumsum(f) / SR)) * np.exp(-t * 11)
    if name == 'radar':
        x = np.zeros(int(1.6 * SR))
        for i in range(2):
            g = glock(mtof(81), 1.2, decay=1.4) * np.sin(np.pi * np.clip(tt(1.2) / 1.2, 0, 1))
            o = int(i * 0.5 * SR)
            x[o:o + len(g)] += g[:len(x) - o] * (0.6 if i else 1)
        return 0.3 * x
    if name == 'pin':  # метка вакансии появляется на карте
        t = tt(0.16)
        f = mtof(79 + p) * np.where(t < 0.04, 0.6 + 0.4 * t / 0.04, 1.0)  # короткий подъём тона и щелчок
        return 0.28 * np.sin(2 * np.pi * np.cumsum(f) / SR) * np.minimum(1, t / 0.003) * np.exp(-t * 22)
    if name == 'step':  # хруст снега
        t = tt(0.16)
        n = bp(noise(0.16), 1200 + 500 * p, 6500)
        grain = (RNG.uniform(0, 1, len(t)) < 0.25).astype(float)
        return 0.45 * n * (0.5 + grain) * np.minimum(1, t / 0.01) * np.exp(-t * 22)
    if name == 'bell':  # колокольчик над дверью кафе
        x = np.zeros(int(1.4 * SR))
        for i, m in enumerate([93, 89, 93]):
            g = glock(mtof(m), 1.0)
            o = int(i * 0.09 * SR)
            x[o:o + len(g)] += g[:len(x) - o]
        return 0.3 * x
    if name == "cash":  # касса: звон монет и колокольчик
        x = np.zeros(int(1.0 * SR))
        r = np.random.default_rng(23)
        for k in range(9):
            o = int(r.uniform(0, 0.25) * SR)
            g = glock(mtof(95 + r.integers(0, 8)), 0.3) * 0.14
            x[o:o + len(g)] += g[:len(x) - o]
        for i, m in enumerate([88, 96]):
            g = glock(mtof(m), 0.8)
            o = int((0.08 + i * 0.1) * SR)
            x[o:o + len(g)] += 0.35 * g[:len(x) - o]
        return x
    raise ValueError(name)


def load_voice(path):
    with wave.open(str(path), 'rb') as w:
        sr, n = w.getframerate(), w.getnframes()
        x = np.frombuffer(w.readframes(n), dtype='<i2').astype(float) / 32768
        if w.getnchannels() == 2:
            x = x.reshape(-1, 2).mean(1)
    if sr != SR:
        g = np.gcd(sr, SR)
        x = resample_poly(x, SR // g, sr // g)
    x = hp(x, 90)
    x = x / (np.max(np.abs(x)) + 1e-9)
    return np.tanh(1.6 * x) / np.tanh(1.6) * 0.92  # мягкая компрессия: голос ровнее и плотнее


def follower(x, attack=0.06, release=0.35):
    """Огибающая активности голоса 0..1 для приглушения музыки (ducking)."""
    a = np.abs(x)
    w = int(0.03 * SR)
    a = np.convolve(a, np.ones(w) / w, mode='same')
    act = np.clip(a / 0.05, 0, 1)
    out = np.zeros_like(act)
    ka, kr = 1 - np.exp(-1 / (attack * SR)), 1 - np.exp(-1 / (release * SR))
    v = 0.0
    step = 64
    for i in range(0, len(act), step):
        target = act[i:i + step].max()
        k = ka if target > v else kr
        v += (target - v) * (1 - (1 - k) ** step)
        out[i:i + step] = v
    return out


def mix(d: Path) -> Path:
    tl = json.loads((d / "timeline.json").read_text("utf-8"))
    events = json.loads((d / "sfx.json").read_text("utf-8")) if (d / "sfx.json").exists() else []
    dur, turn = tl["dur"], tl["turn"]
    mus, fx, vo = music(dur, turn, tl["end"] + 0.03), Bus(dur), Bus(dur)
    if turn > 1.5:
        fx.add(turn - 0.45, sfx_sound('riser', {'dur': 0.45}), 0.7)
    r = np.random.default_rng(5)
    gains = {'tick': 0.6, 'swish': 0.7, 'plus': 0.8, 'wind': 0.8, 'pin': 0.9, 'step': 0.8, 'whoosh': 0.7}
    for ev in events:
        x = sfx_sound(ev['name'], ev)
        pan = r.uniform(-0.5, 0.5) if ev['name'] in ('pin', 'pop_small') else 0.6 * ev.get('dir', 0)
        fx.add(ev['t'], x, gains.get(ev['name'], 1.0) * ev.get('gain', 1.0), pan)
    vo.add(0, load_voice(d / "voice.wav"), 1.0)
    n = int(dur * SR)
    act = follower(vo.L[:n])
    gm, gs = 1 - 0.72 * act, 1 - 0.45 * act  # под голосом музыка тише на ~11 дБ, эффекты на ~5 дБ
    L = 0.5 * mus.L[:n] * gm + 0.85 * fx.L[:n] * gs + 1.05 * vo.L[:n]
    R = 0.5 * mus.R[:n] * gm + 0.85 * fx.R[:n] * gs + 1.05 * vo.R[:n]
    st = np.stack([L, R], 1)
    st = np.tanh(st / (np.max(np.abs(st)) + 1e-9) * 1.25) * 0.85  # мягкий лимитер
    fade = int(0.4 * SR)
    st[-fade:] *= np.linspace(1, 0, fade)[:, None]
    out = d / "audio.wav"
    with wave.open(str(out), 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes((st * 32767).astype('<i2').tobytes())
    print(f"звук: {out}, эффектов {len(events)}, {dur:.1f} с")
    return out


if __name__ == '__main__':
    mix(Path(sys.argv[1]))
