"""Biblioteca de animaciones del stickman 3D de VFS.

Cada animación es una función pose(t, dur) -> dict con:
  - ángulos en grados por hueso (rotación en el plano de la cámara; + = antihorario visto de frente)
  - 'bob': desplazamiento vertical de la cadera (m)
  - 'x':   desplazamiento horizontal del muñeco (m)
t va de 0 a dur (segundos). Todas son cíclicas o se sostienen, así que sirven para cualquier duración.
"""
import math

BONES = ["spine", "head", "upper_arm.L", "forearm.L", "upper_arm.R", "forearm.R", "thigh.L", "shin.L", "thigh.R", "shin.R"]


def _w(t, hz, phase=0.0):
    return math.sin(2 * math.pi * hz * t + phase)


def _ease(t, start, length):
    """0 -> 1 suave entre start y start+length."""
    if t <= start:
        return 0.0
    if t >= start + length:
        return 1.0
    u = (t - start) / length
    return u * u * (3 - 2 * u)


def idle(t, dur):
    return {"spine": 2 * _w(t, 0.35), "head": 3 * _w(t, 0.35, 1.0), "upper_arm.L": 6 + 2 * _w(t, 0.35), "upper_arm.R": -6 - 2 * _w(t, 0.35),
            "forearm.L": 4, "forearm.R": -4, "bob": 0.01 * _w(t, 0.7)}


def talk(t, dur):
    g = _w(t, 1.6)
    return {"spine": 3 * _w(t, 0.8), "head": 6 * _w(t, 1.3), "upper_arm.L": 35 + 20 * g, "forearm.L": 55 + 25 * _w(t, 1.6, 0.8),
            "upper_arm.R": -10 - 4 * _w(t, 0.8), "forearm.R": -8, "bob": 0.012 * _w(t, 1.6)}


def explain(t, dur):
    a = _w(t, 0.9)
    return {"spine": 2 * a, "head": 7 * _w(t, 0.9, 0.5), "upper_arm.L": 50 + 22 * a, "forearm.L": 70 - 30 * a,
            "upper_arm.R": -50 + 22 * a, "forearm.R": -70 - 30 * a, "bob": 0.03 * _w(t, 1.8)}


def point(t, dur):
    k = _ease(t, 0.0, 0.35)
    return {"spine": -4 * k, "head": -8 * k + 6 * _w(t, 0.9), "upper_arm.R": -55 * k + 9 * _w(t, 1.5) * k, "forearm.R": -5 * k - 8 * _w(t, 1.5, 0.6) * k,
            "upper_arm.L": 12 + 8 * _w(t, 0.9), "forearm.L": 20 + 10 * _w(t, 0.9), "bob": 0.03 * _w(t, 1.5)}


def walk(t, dur):
    s = _w(t, 1.1)
    c = _w(t, 1.1, math.pi / 2)
    return {"spine": 4, "head": 2 * c, "thigh.L": 28 * s, "shin.L": -25 * max(0.0, -c) - 5, "thigh.R": -28 * s, "shin.R": -25 * max(0.0, c) - 5,
            "upper_arm.L": -25 * s, "forearm.L": 15, "upper_arm.R": 25 * s, "forearm.R": -15, "bob": 0.035 * abs(c),
            "x": -1.45 + 2.9 * (t / max(dur, 0.01))}


def surprise(t, dur):
    k = _ease(t, 0.0, 0.25)
    shake = 2 * _w(t, 7) * (1 - _ease(t, 0.25, 0.6))
    return {"spine": -6 * k, "head": -10 * k + shake, "upper_arm.L": 80 * k + 7 * _w(t, 2.2) * k, "forearm.L": 0, "upper_arm.R": -80 * k - 7 * _w(t, 2.2) * k, "forearm.R": 0,
            "bob": 0.06 * k * (1 - _ease(t, 0.25, 0.4)) + 0.025 * _w(t, 2.2)}


def celebrate(t, dur):
    j = max(0.0, _w(t, 1.4))
    return {"spine": 3 * _w(t, 1.4), "head": 6 * _w(t, 1.4), "upper_arm.L": 85 + 10 * _w(t, 2.8), "forearm.L": 0, "upper_arm.R": -85 - 10 * _w(t, 2.8),
            "forearm.R": 0, "thigh.L": 10 * j, "shin.L": -20 * j, "thigh.R": -10 * j, "shin.R": -20 * j, "bob": 0.16 * j}


def think(t, dur):
    k = _ease(t, 0.0, 0.4)
    return {"spine": 3 * k + 3 * _w(t, 0.6), "head": 10 * k + 9 * _w(t, 0.6, 0.7), "upper_arm.R": -40 * k, "forearm.R": -105 * k + 10 * _w(t, 1.8) * k,
            "upper_arm.L": 30 * k + 8 * _w(t, 0.6), "forearm.L": 80 * k + 10 * _w(t, 0.6), "bob": 0.025 * _w(t, 1.2)}


def shrug(t, dur):
    cyc = (t % 2.0)
    k = _ease(cyc, 0.0, 0.3) * (1 - _ease(cyc, 1.1, 0.4))
    return {"head": 10 * k, "upper_arm.L": 30 + 30 * k, "forearm.L": 80 * k, "upper_arm.R": -30 - 30 * k, "forearm.R": -80 * k, "bob": 0.03 * k}


ANIMS = {
    "idle": idle, "talk": talk, "explain": explain, "point": point, "walk": walk,
    "surprise": surprise, "celebrate": celebrate, "think": think, "shrug": shrug,
}
