"""Genera app/sounds/pedido.wav: las mismas tres notas, dos veces, de la pagina /tv."""
import array, math, pathlib, wave

RATE = 44100
notes = [659, 880, 1175, 659, 880, 1175]
samples = [0.0] * int(RATE * 2.35)
for i, pitch in enumerate(notes):
    start = i * 0.25 + (0.35 if i > 2 else 0)
    for n in range(int(RATE * 0.6)):
        t = n / RATE
        volume = min(t / 0.02, 1) * math.exp(-max(t - 0.02, 0) * 6)
        triangle = 2 / math.pi * math.asin(math.sin(2 * math.pi * pitch * t))
        samples[int(start * RATE) + n] += triangle * volume
peak = max(abs(s) for s in samples)
out = pathlib.Path(__file__).resolve().parent.parent / "app/sounds/pedido.wav"
with wave.open(str(out), "wb") as w:
    w.setnchannels(2); w.setsampwidth(2); w.setframerate(RATE)
    data = array.array("h")
    for s in samples:
        v = int(s / peak * 30000)
        data.extend((v, v))
    w.writeframes(data.tobytes())
print(out, out.stat().st_size)
