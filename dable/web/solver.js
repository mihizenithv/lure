/*
 Dable geometry: camera solver, mannequin, set pieces.
 A line-for-line port of the pure-Python half of blender/dable_bridge.py.
 tests/test_parity.py runs both on the same packets and compares results,
 so the browser viewfinder and the Blender camera frame the same shot.
 Conventions: metres, Z up, degrees. Facing is counter-clockwise from +X;
 a camera azimuth of +40 sits 40 degrees toward the subject's left.
*/
(function (root) {
  'use strict';
  const REF_H = 1.75, EYE_FRAC = 0.936, SENSOR_W = 36.0;

  const SIZES = {
    EWS: { mode: 'wide', mult: 11.0, sy: 0.62 },
    WS: { mode: 'wide', mult: 3.2, sy: 0.56 },
    FS: { mode: 'wide', mult: 1.3, sy: 0.50 },
    MWS: { mode: 'cut', cut: 0.50 / REF_H, sy: 0.30 },
    COWBOY: { mode: 'cut', cut: 0.75 / REF_H, sy: 0.31 },
    MS: { mode: 'cut', cut: 1.05 / REF_H, sy: 0.33 },
    MCU: { mode: 'cut', cut: 1.30 / REF_H, sy: 0.36 },
    CU: { mode: 'cut', cut: 1.45 / REF_H, sy: 0.40 },
    ECU: { mode: 'fixed', frac: 0.10 / REF_H, sy: 0.45 },
    INSERT: { mode: 'object', sy: 0.50 },
  };
  const ELEVATIONS = { overhead: 80, high: 30, slight_high: 12, eye: 0, slight_low: -10, low: -25, worm: -55 };
  const LEVELS = { shoulder: 1.45 / REF_H, hip: 0.95 / REF_H, knee: 0.50 / REF_H, ground: null };
  const LENSES = [14, 18, 24, 35, 50, 85, 135];
  const ASPECTS = { '16:9': 16 / 9, '2.39:1': 2.39, '1.85:1': 1.85, '4:3': 4 / 3, '1:1': 1, '9:16': 9 / 16 };

  const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const mul = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const len = a => Math.sqrt(dot(a, a));
  const norm = a => { const n = len(a) || 1; return [a[0] / n, a[1] / n, a[2] / n]; };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(hi, x));
  const r5 = (x, n) => { const k = 10 ** n; return Math.round(x * k) / k; };

  function rotZ(p, angDeg, origin) {
    const o = origin || [0, 0];
    const a = rad(angDeg), c = Math.cos(a), s = Math.sin(a);
    const x = p[0] - o[0], y = p[1] - o[1];
    return [o[0] + x * c - y * s, o[1] + x * s + y * c, p[2]];
  }

  function fovTangents(lens, aspect) { const th = (SENSOR_W / 2) / lens; return [th, th / aspect]; }
  function lensForVtan(tv, aspect) { return (SENSOR_W / 2) / (tv * aspect); }

  function cameraBasis(yaw, pitch, roll) {
    const y = rad(yaw), p = rad(pitch), r = rad(roll);
    const fwd = [Math.cos(p) * Math.cos(y), Math.cos(p) * Math.sin(y), Math.sin(p)];
    const right0 = [Math.sin(y), -Math.cos(y), 0];
    const up0 = cross(right0, fwd);
    const cr = Math.cos(r), sr = Math.sin(r);
    const right = add(mul(right0, cr), mul(up0, sr));
    const up = sub(mul(up0, cr), mul(right0, sr));
    return [fwd, right, up];
  }

  function project(point, cam, aspect) {
    const [fwd, right, up] = cameraBasis(cam.yaw, cam.pitch, cam.roll);
    const d = sub(point, cam.position);
    const z = dot(d, fwd);
    if (z <= 1e-6) return null;
    const [th, tv] = fovTangents(cam.lens, aspect);
    return [0.5 + (dot(d, right) / z) / (2 * th), 0.5 - (dot(d, up) / z) / (2 * tv), z];
  }

  function lookAngles(frm, to) {
    const d = sub(to, frm);
    return [deg(Math.atan2(d[1], d[0])), deg(Math.atan2(d[2], Math.hypot(d[0], d[1])))];
  }

  function aim(cam, target, screen, aspect, iters) {
    [cam.yaw, cam.pitch] = lookAngles(cam.position, target);
    const [th, tv] = fovTangents(cam.lens, aspect);
    const rr = rad(cam.roll);
    for (let i = 0; i < (iters || 24); i++) {
      const pr = project(target, cam, aspect);
      if (!pr) break;
      const ex = screen[0] - pr[0], ey = screen[1] - pr[1];
      if (Math.abs(ex) < 1e-6 && Math.abs(ey) < 1e-6) break;
      const ux = ex * Math.cos(rr) - ey * Math.sin(rr) * (tv / th);
      const uy = ey * Math.cos(rr) + ex * Math.sin(rr) * (th / tv);
      cam.yaw += deg(Math.atan(ux * 2 * th));
      cam.pitch = clamp(cam.pitch + deg(Math.atan(uy * 2 * tv)), -89, 89);
    }
    return cam;
  }

  function cameraQuaternion(yaw, pitch, roll) {
    const [fwd, right, up] = cameraBasis(yaw, pitch, roll);
    const back = mul(fwd, -1);
    const m = [[right[0], up[0], back[0]], [right[1], up[1], back[1]], [right[2], up[2], back[2]]];
    const tr = m[0][0] + m[1][1] + m[2][2];
    let w, x, y, z, s;
    if (tr > 0) {
      s = Math.sqrt(tr + 1) * 2; w = 0.25 * s;
      x = (m[2][1] - m[1][2]) / s; y = (m[0][2] - m[2][0]) / s; z = (m[1][0] - m[0][1]) / s;
    } else if (m[0][0] > m[1][1] && m[0][0] > m[2][2]) {
      s = Math.sqrt(1 + m[0][0] - m[1][1] - m[2][2]) * 2;
      w = (m[2][1] - m[1][2]) / s; x = 0.25 * s; y = (m[0][1] + m[1][0]) / s; z = (m[0][2] + m[2][0]) / s;
    } else if (m[1][1] > m[2][2]) {
      s = Math.sqrt(1 + m[1][1] - m[0][0] - m[2][2]) * 2;
      w = (m[0][2] - m[2][0]) / s; x = (m[0][1] + m[1][0]) / s; y = 0.25 * s; z = (m[1][2] + m[2][1]) / s;
    } else {
      s = Math.sqrt(1 + m[2][2] - m[0][0] - m[1][1]) * 2;
      w = (m[1][0] - m[0][1]) / s; x = (m[0][2] + m[2][0]) / s; y = (m[1][2] + m[2][1]) / s; z = 0.25 * s;
    }
    return [w, x, y, z];
  }

  // ---- mannequin ----------------------------------------------------------
  const STAND = {
    pelvis: [0, 0, 0.95], chest: [0, 0, 1.30], neck: [0, 0, 1.48], head: [0, 0, 1.62], eyes: [0, 0.09, 1.638],
    hip_l: [-0.10, 0, 0.92], hip_r: [0.10, 0, 0.92], knee_l: [-0.10, 0.01, 0.50], knee_r: [0.10, 0.01, 0.50],
    ankle_l: [-0.10, 0, 0.08], ankle_r: [0.10, 0, 0.08], toe_l: [-0.11, 0.15, 0.03], toe_r: [0.11, 0.15, 0.03],
    sh_l: [-0.20, 0, 1.42], sh_r: [0.20, 0, 1.42], elb_l: [-0.25, -0.01, 1.13], elb_r: [0.25, -0.01, 1.13],
    wr_l: [-0.27, 0.03, 0.87], wr_r: [0.27, 0.03, 0.87],
  };
  const POSE_EDITS = {
    stand: {},
    walk: {
      knee_l: [-0.10, 0.16, 0.52], ankle_l: [-0.10, 0.28, 0.10], toe_l: [-0.11, 0.42, 0.04],
      knee_r: [0.10, -0.06, 0.50], ankle_r: [0.10, -0.24, 0.14], toe_r: [0.11, -0.12, 0.05],
      elb_l: [-0.25, -0.12, 1.14], wr_l: [-0.26, -0.16, 0.89], elb_r: [0.25, 0.10, 1.14], wr_r: [0.26, 0.22, 0.92],
    },
    sit: {
      pelvis: [0, -0.05, 0.50], chest: [0, -0.07, 0.86], neck: [0, -0.06, 1.03], head: [0, -0.04, 1.17],
      eyes: [0, 0.05, 1.19], hip_l: [-0.11, 0, 0.48], hip_r: [0.11, 0, 0.48],
      knee_l: [-0.12, 0.44, 0.50], knee_r: [0.12, 0.44, 0.50], ankle_l: [-0.12, 0.47, 0.08], ankle_r: [0.12, 0.47, 0.08],
      toe_l: [-0.13, 0.62, 0.03], toe_r: [0.13, 0.62, 0.03], sh_l: [-0.20, -0.06, 0.97], sh_r: [0.20, -0.06, 0.97],
      elb_l: [-0.24, 0.10, 0.74], elb_r: [0.24, 0.10, 0.74], wr_l: [-0.18, 0.34, 0.62], wr_r: [0.18, 0.34, 0.62],
    },
    kneel: {
      pelvis: [0, 0, 0.62], chest: [0, 0.02, 0.97], neck: [0, 0.02, 1.15], head: [0, 0.03, 1.29], eyes: [0, 0.12, 1.31],
      hip_l: [-0.10, 0, 0.60], hip_r: [0.10, 0, 0.60], knee_l: [-0.10, 0.42, 0.50], ankle_l: [-0.10, 0.45, 0.08],
      toe_l: [-0.11, 0.60, 0.03], knee_r: [0.10, 0.02, 0.07], ankle_r: [0.10, -0.40, 0.08], toe_r: [0.11, -0.52, 0.03],
      sh_l: [-0.20, 0.02, 1.09], sh_r: [0.20, 0.02, 1.09], elb_l: [-0.24, 0.10, 0.82], elb_r: [0.24, 0.10, 0.82],
      wr_l: [-0.16, 0.36, 0.70], wr_r: [0.16, 0.36, 0.70],
    },
    point: { elb_r: [0.23, 0.27, 1.38], wr_r: [0.22, 0.55, 1.42] },
    reach: { elb_l: [-0.22, 0.25, 1.30], wr_l: [-0.18, 0.50, 1.25], elb_r: [0.22, 0.25, 1.30], wr_r: [0.18, 0.50, 1.25] },
    arms_crossed: { elb_l: [-0.22, 0.10, 1.15], wr_l: [0.14, 0.20, 1.22], elb_r: [0.22, 0.10, 1.15], wr_r: [-0.14, 0.18, 1.18] },
  };
  const POSES = Object.keys(POSE_EDITS).concat(['lie']);
  const BONES = [
    ['pelvis', 'chest', 0.13], ['chest', 'upper', 0.135], ['hip_l', 'hip_r', 0.10], ['sh_l', 'sh_r', 0.06],
    ['throat', 'head', 0.045], ['hip_l', 'knee_l', 0.075], ['knee_l', 'ankle_l', 0.058], ['ankle_l', 'toe_l', 0.042],
    ['hip_r', 'knee_r', 0.075], ['knee_r', 'ankle_r', 0.058], ['ankle_r', 'toe_r', 0.042],
    ['sh_l', 'elb_l', 0.052], ['elb_l', 'wr_l', 0.042], ['sh_r', 'elb_r', 0.052], ['elb_r', 'wr_r', 0.042],
  ];

  function localJoints(pose) {
    const j = {};
    for (const k in STAND) j[k] = STAND[k].slice();
    if (pose === 'lie') {
      const out = {};
      for (const k in j) { const [x, y, z] = j[k]; out[k] = [x, z - 0.95, 0.13 + y * 0.6]; }
      return out;
    }
    const e = POSE_EDITS[pose] || {};
    for (const k in e) j[k] = e[k].slice();
    return j;
  }

  function characterJoints(ch) {
    const h = +(ch.height ?? REF_H), s = h / REF_H;
    const pos = ch.position || [0, 0, 0], face = +(ch.facing ?? 90);
    const lj = localJoints(ch.pose || 'stand'), out = {};
    for (const k in lj) {
      const [x, y, z] = lj[k];
      const p = rotZ([x * s, y * s, z * s], face - 90);
      out[k] = [p[0] + pos[0], p[1] + pos[1], p[2] + (pos.length > 2 ? pos[2] : 0)];
    }
    const c = out.chest, n = out.neck;
    out.upper = add(c, mul(sub(n, c), 0.42));
    out.throat = add(c, mul(sub(n, c), 0.75));
    return out;
  }

  function characterParts(ch) {
    const h = +(ch.height ?? REF_H), s = h / REF_H;
    const j = characterJoints(ch);
    const parts = BONES.map(([a, b, r]) => ({ type: 'capsule', a: j[a], b: j[b], r: r * s }));
    parts.push({ type: 'sphere', c: j.head, r: 0.108 * s });
    const fwd = norm(sub(j.eyes, j.head));
    const lat = norm(sub(j.sh_r, j.sh_l));
    const upv = norm(cross(lat, fwd));
    for (const side of [-1, 1]) {
      const dirn = norm(add(add(fwd, mul(lat, 0.36 * side)), mul(upv, 0.12)));
      parts.push({ type: 'sphere', c: add(j.head, mul(dirn, 0.1 * s)), r: 0.017 * s, accent: 'eye' });
    }
    const noseDir = norm(sub(fwd, mul(upv, 0.22)));
    parts.push({ type: 'sphere', c: add(j.head, mul(noseDir, 0.106 * s)), r: 0.024 * s, accent: 'nose' });
    return parts;
  }

  const eyePoint = ch => characterJoints(ch).eyes;

  function bodyCenter(ch) {
    const j = characterJoints(ch);
    const top = j.head[2] + 0.11 * (+(ch.height ?? REF_H)) / REF_H;
    const base = Math.min(j.ankle_l[2], j.ankle_r[2]) - 0.08;
    return [[j.pelvis[0], j.pelvis[1], (top + base) / 2], top - base];
  }

  // ---- set pieces ---------------------------------------------------------
  const KINDS = ['box', 'wall', 'building', 'crate', 'cylinder', 'pillar', 'tank', 'sphere', 'boulder', 'table',
    'chair', 'sofa', 'bed', 'door', 'window', 'tree', 'lamp', 'car', 'stairs', 'plane', 'rug'];

  function objectParts(o) {
    const k = o.kind || 'box';
    const sz3 = (o.size || [1, 1, 1]).concat([1, 1, 1]).slice(0, 3);
    const [sx, sy, sz] = sz3;
    const p0 = o.position || [0, 0, 0];
    const px = p0[0], py = p0[1], pz = p0.length > 2 ? p0[2] : 0;
    const rz = +(o.rotation || 0);
    const parts = [];
    const box = (cx, cy, cz, w, d, hh) => parts.push({ type: 'box', c: [cx, cy, cz], s: [w, d, hh] });
    const cyl = (cx, cy, cz, r, hh) => parts.push({ type: 'cylinder', c: [cx, cy, cz], r, h: hh });
    const sph = (cx, cy, cz, r) => parts.push({ type: 'sphere', c: [cx, cy, cz], r });
    if (k === 'box' || k === 'building' || k === 'crate') box(0, 0, sz / 2, sx, sy, sz);
    else if (k === 'wall') box(0, 0, sz / 2, sx, Math.max(sy, 0.12), sz);
    else if (k === 'cylinder' || k === 'pillar' || k === 'tank') cyl(0, 0, sz / 2, Math.min(sx, sy) / 2, sz);
    else if (k === 'sphere' || k === 'boulder') { const r = Math.min(sx, sy, sz) / 2; sph(0, 0, r, r); }
    else if (k === 'table') {
      const t = 0.05; box(0, 0, sz - t / 2, sx, sy, t);
      for (const ix of [-1, 1]) for (const iy of [-1, 1]) box(ix * (sx / 2 - 0.05), iy * (sy / 2 - 0.05), (sz - t) / 2, 0.05, 0.05, sz - t);
    } else if (k === 'chair') {
      const seat = 0.46; box(0, 0, seat, sx, sy, 0.05);
      box(0, -sy / 2 + 0.03, seat + (sz - seat) / 2, sx, 0.05, sz - seat);
      for (const ix of [-1, 1]) for (const iy of [-1, 1]) box(ix * (sx / 2 - 0.03), iy * (sy / 2 - 0.03), seat / 2, 0.04, 0.04, seat);
    } else if (k === 'sofa') {
      box(0, 0.05, 0.22, sx, sy - 0.1, 0.44); box(0, -sy / 2 + 0.1, sz / 2, sx, 0.2, sz);
      for (const ix of [-1, 1]) box(ix * (sx / 2 - 0.1), 0.05, 0.32, 0.2, sy - 0.1, 0.64);
    } else if (k === 'bed') {
      box(0, 0, 0.25, sx, sy, 0.5); box(0, -sy / 2 + 0.05, sz / 2, sx, 0.1, sz); box(0, -sy / 2 + 0.35, 0.56, sx * 0.8, 0.4, 0.12);
    } else if (k === 'door') {
      const d = Math.max(sy, 0.12);
      box(-sx / 2 + 0.04, 0, sz / 2, 0.08, d, sz); box(sx / 2 - 0.04, 0, sz / 2, 0.08, d, sz); box(0, 0, sz - 0.04, sx, d, 0.08);
    } else if (k === 'window') {
      const sill = +(o.sill ?? 0.9); box(0, 0, sill + sz / 2, sx, 0.06, sz); box(0, 0, sill + sz / 2, 0.04, 0.08, sz);
    } else if (k === 'tree') {
      cyl(0, 0, sz * 0.3, 0.12 * Math.max(sx, sy) / 2, sz * 0.6); sph(0, 0, sz * 0.68, Math.max(sx, sy) / 2);
    } else if (k === 'lamp') { cyl(0, 0, sz / 2, 0.03, sz); sph(0, 0, sz, 0.15); }
    else if (k === 'car') {
      box(0, 0, 0.55, sx, sy, 0.6); box(0, -sy * 0.05, 1.05, sx * 0.9, sy * 0.5, 0.45);
      for (const ix of [-1, 1]) for (const iy of [-1, 1]) parts.push({ type: 'cylinder', c: [ix * sx / 2, iy * sy * 0.32, 0.33], r: 0.33, h: 0.22, axis: 'x' });
    } else if (k === 'stairs') {
      const n = Math.max(3, Math.trunc(sz / 0.18));
      for (let i = 0; i < n; i++) { const hh = (i + 1) * sz / n; box(0, -sy / 2 + (i + 0.5) * sy / n, hh / 2, sx, sy / n, hh); }
    } else if (k === 'plane' || k === 'rug') box(0, 0, 0.01, sx, sy, 0.02);
    else box(0, 0, sz / 2, sx, sy, sz);
    return parts.map(p => { const c = rotZ(p.c, rz); return Object.assign({}, p, { c: [c[0] + px, c[1] + py, c[2] + pz], rz }); });
  }

  function objectCenter(o) {
    const [sx, sy, sz] = (o.size || [1, 1, 1]).concat([1, 1, 1]).slice(0, 3);
    const p = o.position || [0, 0, 0];
    return [[p[0], p[1], (p.length > 2 ? p[2] : 0) + sz / 2], Math.max(sx, sy, sz)];
  }

  // ---- solver -------------------------------------------------------------
  const find = (items, id) => (items || []).find(it => it.id === id || it.name === id) || null;
  function aspectOf(packet) {
    const a = (packet.project || {}).aspect || '16:9';
    return typeof a === 'string' ? (ASPECTS[a] || 16 / 9) : +a;
  }

  function frameHeight(size, ch) {
    const spec = SIZES[size] || SIZES.MS;
    const h = ch ? +(ch.height ?? REF_H) : REF_H;
    const sy = spec.sy;
    if (spec.mode === 'cut') return [(EYE_FRAC - spec.cut) * h / (1 - sy), sy];
    if (spec.mode === 'fixed') return [spec.frac * h, sy];
    if (spec.mode === 'wide') return [spec.mult * h, sy];
    return [1, sy];
  }

  // ---- time: cast blocking and the one ease curve ----------------------------
  function ease(t) { t = clamp(+t, 0, 1); return t < 0.5 ? 2 * t * t : 1 - ((-2 * t + 2) ** 2) / 2; }
  function pad3(v, d) { const a = (Array.isArray(v) ? v : d).slice(0, 3).map(Number); while (a.length < 3) a.push(0); return a; }
  function blockingFor(shot, cid) { for (const b of (shot && shot.blocking) || []) if (b && typeof b === 'object' && b.char === cid) return b; return null; }
  function characterAt(ch, shot, t) {
    const b = blockingFor(shot, ch.id);
    if (!b) return ch;
    const p0 = pad3(b.from || ch.position, [0, 0, 0]), p1 = pad3(b.to || p0, p0);
    const f0 = +(b.from_facing ?? ch.facing ?? 90), f1 = +(b.facing ?? f0);
    let d = f1 - f0; while (d > 180) d -= 360; while (d < -180) d += 360;
    const e = ease(t);
    return Object.assign({}, ch, { position: p0.map((v, i) => v + (p1[i] - v) * e), facing: f0 + d * e });
  }
  function packetAt(packet, shot, t) {
    if (!(shot && shot.blocking && shot.blocking.length)) return packet;
    const w = Object.assign({}, packet.world || {});
    w.characters = (w.characters || []).map(c => characterAt(c, shot, t));
    return Object.assign({}, packet, { world: w });
  }
  function anglesFromQuaternion(q) {
    let [w, x, y, z] = q.map(Number); const n = Math.hypot(w, x, y, z) || 1; w /= n; x /= n; y /= n; z /= n;
    const right = [1 - 2 * (y * y + z * z), 2 * (x * y + w * z), 2 * (x * z - w * y)];
    const back = [2 * (x * z + w * y), 2 * (y * z - w * x), 1 - 2 * (x * x + y * y)];
    const fwd = mul(back, -1);
    const yaw = deg(Math.atan2(fwd[1], fwd[0])), pitch = deg(Math.asin(clamp(fwd[2], -1, 1)));
    const r0 = [Math.sin(rad(yaw)), -Math.cos(rad(yaw)), 0], u0 = cross(r0, fwd);
    return [yaw, pitch, deg(Math.atan2(dot(right, u0), dot(right, r0)))];
  }
  function override(shot) {
    const o = shot.camera_override;
    if (!o || typeof o !== 'object' || !Array.isArray(o.position) || !Array.isArray(o.quaternion)) return null;
    const pos = o.position.slice(0, 3).map(Number), q = o.quaternion.slice(0, 4).map(Number), lens = +(o.lens ?? shot.lens ?? 35);
    if (pos.length !== 3 || q.length !== 4 || ![...pos, ...q, lens].every(Number.isFinite)) return null;
    const [yaw, pitch, roll] = anglesFromQuaternion(q);
    return { position: pos, yaw, pitch, roll, lens };
  }

  function targetFrame(shot, packet) {
    const world = packet.world || {}, chars = world.characters || [], objs = world.objects || [];
    const aspect = aspectOf(packet);
    const kind = shot.framing || 'single', size = shot.size || 'MS';
    const subj = find(chars, shot.subject) || (chars[0] || null);
    const other = find(chars, shot.subject2);
    const spec = SIZES[size] || SIZES.MS;
    let target, H, syDefault, facing, dim;

    if (kind === 'insert' || spec.mode === 'object') {
      const obj = find(objs, shot.subject) || find(objs, shot.object);
      if (obj) { [target, dim] = objectCenter(obj); facing = +(obj.rotation || 0) + 90; }
      else if (subj) { target = eyePoint(subj); dim = 0.25; facing = +(subj.facing ?? 90); }
      else { target = [0, 0, 0.5]; dim = 0.5; facing = 90; }
      H = dim * 1.6; syDefault = 0.5;
    } else if (!subj) { target = [0, 0, 1]; H = 3; syDefault = 0.5; facing = 90; }
    else {
      [H, syDefault] = frameHeight(size, subj);
      facing = +(subj.facing ?? 90);
      target = spec.mode === 'wide' ? bodyCenter(subj)[0] : eyePoint(subj);
    }

    if (kind === 'two_shot' && subj && other) {
      const ea = eyePoint(subj), eb = eyePoint(other);
      target = mul(add(ea, eb), 0.5);
      if (spec.mode === 'wide') target = mul(add(bodyCenter(subj)[0], bodyCenter(other)[0]), 0.5);
      const sep = Math.hypot(ea[0] - eb[0], ea[1] - eb[1]);
      H = Math.max(H, (sep + 1.6) / aspect);
      const line = deg(Math.atan2(eb[1] - ea[1], eb[0] - ea[0]));
      const side = +(shot.side ?? 1) >= 0 ? 1 : -1;
      facing = line + 90 * side;
    }

    return [target, H, syDefault, facing];
  }

  function solveShot(shot, full) {
    const packet = packetAt(full, shot, 0);
    const world = packet.world || {}, chars = world.characters || [];
    const aspect = aspectOf(packet);
    const kind = shot.framing || 'single';
    const lens = +(shot.lens ?? 35), roll = +(shot.dutch ?? 0), az = +(shot.azimuth ?? 0);
    const subj = find(chars, shot.subject) || (chars[0] || null);
    const other = find(chars, shot.subject2);
    let [target, H, syDefault, facing] = targetFrame(shot, packet);

    let screen = Array.isArray(shot.screen) && shot.screen.length === 2 ? shot.screen.slice() : null;
    if (!screen) {
      let sx = 0.5;
      if (kind === 'ots') sx = +(shot.side ?? 1) >= 0 ? 0.62 : 0.38;
      screen = [sx, syDefault];
    }

    const elevDeg = shot.elevation_deg != null ? +shot.elevation_deg : (ELEVATIONS[shot.elevation || 'eye'] ?? 0);
    const level = shot.level;
    const cam = { lens, roll, yaw: 0, pitch: 0 };
    let dist;

    if (kind === 'ots' && subj && other) {
      const fgEye = eyePoint(other);
      const toSubj = norm(sub([target[0], target[1], fgEye[2]], fgEye));
      const side = +(shot.side ?? 1) >= 0 ? 1 : -1;
      const lateral = cross(toSubj, [0, 0, 1]);
      const hFg = +(other.height ?? REF_H) / REF_H;
      let pos = add(fgEye, mul(toSubj, -0.65 * hFg));
      pos = add(pos, mul(lateral, 0.32 * side * hFg));
      pos[2] += 0.04;
      cam.position = pos;
      dist = len(sub(target, pos));
      if (!shot.lens_locked) cam.lens = clamp(lensForVtan(H / (2 * dist), aspect), 12, 300);
    } else if (kind === 'pov' && other) {
      cam.position = eyePoint(other);
      dist = len(sub(target, cam.position));
      screen = Array.isArray(shot.screen) && shot.screen.length === 2 ? shot.screen.slice() : [0.5, 0.45];
    } else {
      const tv = fovTangents(lens, aspect)[1];
      dist = (H / 2) / tv;
      const hdir = rotZ([Math.cos(rad(facing)), Math.sin(rad(facing)), 0], az);
      let pos;
      if (level != null && Object.prototype.hasOwnProperty.call(LEVELS, level)) {
        const frac = LEVELS[level];
        const cz = frac == null ? 0.12 : frac * +((subj || {}).height ?? REF_H);
        const dz = cz - target[2];
        const horiz = Math.sqrt(Math.max(dist * dist - dz * dz, 0.25 * dist * dist));
        pos = [target[0] + hdir[0] * horiz, target[1] + hdir[1] * horiz, cz];
      } else {
        const e = rad(elevDeg);
        pos = [target[0] + hdir[0] * dist * Math.cos(e), target[1] + hdir[1] * dist * Math.cos(e), target[2] + dist * Math.sin(e)];
      }
      pos[2] = Math.max(pos[2], 0.06);
      cam.position = pos;
    }

    let camUsed = cam;
    const ov = override(shot);
    if (ov) {
      camUsed = ov;
      const pr = project(target, ov, aspect);
      screen = pr ? [r5(pr[0], 5), r5(pr[1], 5)] : [0.5, 0.5];
      dist = len(sub(target, ov.position));
    } else aim(cam, target, screen, aspect);
    const start = finish(camUsed, aspect);
    Object.assign(start, { target, screen, frame_height: H, distance: dist });
    const mv = shot.move || {}, mtype = typeof mv === 'object' ? (mv.type || 'static') : String(mv);
    const out = { start, end: null, aspect };
    if (TRACKS.includes(mtype)) {
      out.track = { type: mtype, target0: target, target1: targetFrame(shot, packetAt(full, shot, 1))[0] };
      out.end = cameraAt(out, 1, shot, full);
    } else out.end = solveMove(shot, camUsed, target, screen, aspect, dist, H);
    return out;
  }
  const TRACKS = ['follow', 'pan_with'];

  function finish(cam, aspect) {
    const q = cameraQuaternion(cam.yaw, cam.pitch, cam.roll);
    const [th, tv] = fovTangents(cam.lens, aspect);
    return {
      position: cam.position.map(c => r5(c, 5)), yaw: r5(cam.yaw, 4), pitch: r5(cam.pitch, 4), roll: r5(cam.roll, 4),
      lens: r5(cam.lens, 3), quaternion: q.map(c => r5(c, 6)),
      hfov: r5(deg(2 * Math.atan(th)), 3), vfov: r5(deg(2 * Math.atan(tv)), 3),
    };
  }

  function solveMove(shot, cam0, target, screen, aspect, dist) {
    const mv = shot.move || {};
    const t = typeof mv === 'object' ? (mv.type || 'static') : String(mv);
    const amt = typeof mv === 'object' && mv.amount != null ? +mv.amount : 0.3;
    if (t === 'static' || t === 'handheld' || t === '') return null;
    const cam = Object.assign({}, cam0, { position: cam0.position.slice() });
    const [, right] = cameraBasis(cam.yaw, cam.pitch, cam.roll);
    const toCam = sub(cam.position, target);
    if (t === 'push_in' || t === 'pull_out' || t === 'dolly_zoom') {
      let k = t === 'push_in' ? 1 - amt : 1 + amt;
      if (t === 'dolly_zoom') { k = 1 + amt; cam.lens = cam0.lens * k; }
      cam.position = add(target, mul(toCam, k));
      aim(cam, target, screen, aspect);
    } else if (t === 'truck_left' || t === 'truck_right') {
      cam.position = add(cam.position, mul(right, (t === 'truck_left' ? -1 : 1) * amt * dist));
      aim(cam, target, screen, aspect);
    } else if (t === 'pan_left' || t === 'pan_right') {
      cam.yaw += 60 * amt * (t === 'pan_left' ? 1 : -1);
    } else if (t === 'tilt_up' || t === 'tilt_down') {
      cam.pitch = clamp(cam.pitch + 30 * amt * (t === 'tilt_up' ? 1 : -1), -89, 89);
    } else if (t === 'crane_up' || t === 'crane_down') {
      cam.position[2] = Math.max(0.06, cam.position[2] + 2 * amt * (t === 'crane_up' ? 1 : -1));
      aim(cam, target, screen, aspect);
    } else if (t === 'orbit_left' || t === 'orbit_right') {
      cam.position = rotZ(cam.position, 90 * amt * (t === 'orbit_left' ? 1 : -1), [target[0], target[1]]);
      aim(cam, target, screen, aspect);
    } else return null;
    return finish(cam, aspect);
  }

  function solvePacket(packet) { for (const s of packet.shots || []) s.camera = solveShot(s, packet); return packet; }

  // Pose a camera at time t (0..1) of a shot. Tracking moves re-aim at the
  // walking subject every frame; other moves blend start to end on ease(t).
  function cameraAt(solved, t, shot, packet) {
    const a = solved.start, b = solved.end, tr = solved.track;
    if (tr && shot && packet && t > 0) {
      const target = targetFrame(shot, packetAt(packet, shot, t))[0];
      const cam = { position: a.position.slice(), yaw: a.yaw, pitch: a.pitch, roll: a.roll, lens: a.lens };
      if (tr.type === 'follow') cam.position = add(cam.position, sub(target, tr.target0));
      aim(cam, target, a.screen, solved.aspect);
      return finish(cam, solved.aspect);
    }
    if (!b || t <= 0) return a;
    const e = ease(t), lerp = (x, y) => x + (y - x) * e;
    let dy = b.yaw - a.yaw; while (dy > 180) dy -= 360; while (dy < -180) dy += 360;
    return finish({
      position: a.position.map((c, i) => lerp(c, b.position[i])), yaw: a.yaw + dy * e,
      pitch: lerp(a.pitch, b.pitch), roll: lerp(a.roll, b.roll), lens: lerp(a.lens, b.lens),
    }, solved.aspect);
  }

  // ---- light --------------------------------------------------------------
  function kelvinRgb(k) {
    const t = clamp(k, 1000, 40000) / 100;
    let r, g, b;
    if (t <= 66) { r = 255; g = 99.4708025861 * Math.log(t) - 161.1195681661; b = t <= 19 ? 0 : 138.5177312231 * Math.log(t - 10) - 305.0447927307; }
    else { r = 329.698727446 * ((t - 60) ** -0.1332047592); g = 288.1221695283 * ((t - 60) ** -0.0755148492); b = 255; }
    return [clamp(r, 0, 255) / 255, clamp(g, 0, 255) / 255, clamp(b, 0, 255) / 255];
  }
  const MOODS = {
    high_key: { ratio: 1.6, size: 3.0, rim: 0.3 }, natural: { ratio: 3.0, size: 1.5, rim: 0.4 },
    low_key: { ratio: 8.0, size: 0.8, rim: 0.8 }, noir: { ratio: 16.0, size: 0.3, rim: 1.0 },
    silhouette: { ratio: 30.0, size: 2.0, rim: 3.0 },
  };
  const TIME_OF_DAY = {
    dawn: ['#7f8fb3', 0.35, 3800, 6, 1.5], morning: ['#9fc0e8', 0.9, 5200, 25, 3.5], noon: ['#a8c8f0', 1.0, 5800, 70, 4.5],
    afternoon: ['#9cbde6', 0.9, 5400, 40, 4.0], golden: ['#e8b27a', 0.6, 3300, 8, 3.0], dusk: ['#4a4f7a', 0.25, 3000, 2, 0.8],
    night: ['#0d1424', 0.05, 4100, 35, 0.15], interior: ['#2a2826', 0.15, 3200, 45, 0.0], overcast: ['#b9bec4', 1.2, 6800, 50, 0.6],
  };
  function lightRig(packet) {
    const world = packet.world || {}, L = packet.light || {};
    const mood = MOODS[L.mood] || MOODS.natural;
    const chars = world.characters || [];
    const hero = find(chars, L.subject) || chars[0] || null;
    const center = hero ? eyePoint(hero) : [0, 0, 1.5];
    const facing = hero ? +(hero.facing ?? 90) : 90;
    const keyAz = +(L.key_azimuth ?? 45), keyEl = +(L.key_elevation ?? 35), temp = +(L.key_temp ?? 4300), energy = +(L.key_power ?? 300);
    const dist = 4;
    const place = (azm, el, d) => {
      const hd = rotZ([Math.cos(rad(facing)), Math.sin(rad(facing)), 0], azm);
      return [center[0] + hd[0] * d * Math.cos(rad(el)), center[1] + hd[1] * d * Math.cos(rad(el)), center[2] + d * Math.sin(rad(el))];
    };
    const rig = [{ name: 'Key', position: place(keyAz, keyEl, dist), target: center, power: energy, size: mood.size, color: kelvinRgb(temp) }];
    if (mood.ratio < 25) rig.push({ name: 'Fill', position: place(-keyAz * 0.8 - 10, 15, dist * 1.2), target: center, power: energy / mood.ratio, size: 3, color: kelvinRgb(+(L.fill_temp ?? 5600)) });
    if (L.rim !== false) rig.push({ name: 'Rim', position: place(165, 40, dist), target: center, power: energy * mood.rim, size: 0.6, color: kelvinRgb(+(L.rim_temp ?? 6500)) });
    return rig;
  }

  function shotFrames(packet) {
    const proj = packet.project || {};
    const fps = Math.trunc(+(proj.fps ?? 24));
    const out = []; let f = 1;
    for (const s of packet.shots || []) {
      let n = Math.max(1, Math.round(+(s.duration ?? 4) * fps));
      if (proj.frames_4n1) n = 4 * Math.max(1, Math.round((n - 1) / 4)) + 1;
      out.push([s, f, f + n - 1]); f += n;
    }
    return out;
  }

  const Dable = {
    REF_H, EYE_FRAC, SENSOR_W, SIZES, ELEVATIONS, LEVELS, LENSES, ASPECTS, POSES, KINDS, MOODS, TIME_OF_DAY,
    rotZ, fovTangents, lensForVtan, cameraBasis, project, aim, cameraQuaternion, characterJoints, characterParts,
    eyePoint, bodyCenter, objectParts, objectCenter, aspectOf, frameHeight, solveShot, solvePacket, cameraAt,
    ease, characterAt, packetAt, blockingFor, anglesFromQuaternion, targetFrame, TRACKS,
    kelvinRgb, lightRig, shotFrames, vec: { add, sub, mul, dot, len, norm, cross, rad, deg, clamp },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = Dable;
  else root.DableGeo = Dable;
})(typeof globalThis !== 'undefined' ? globalThis : this);
