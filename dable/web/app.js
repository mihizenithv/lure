// Dable web desk. One shot contract, many views of it.
// The geometry lives in solver.js (shared with the Blender bridge, parity-tested),
// three.js only draws what the solver decided.
import * as THREE from 'three';
import BRIDGE_SRC from './bridge_src.js';
import EXAMPLE from './example_packet.js';

const G = globalThis.DableGeo;
const $ = (s, r = document) => r.querySelector(s);
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
const clone = o => JSON.parse(JSON.stringify(o));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const r2 = v => Math.round(v * 100) / 100;

function el(tag, attrs, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') n.className = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'style') n.style.cssText = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
const safeUrl = u => (typeof u === 'string' && /^https:\/\//i.test(u)) ? u : null;
const link = (href, text) => { const u = safeUrl(href); return u ? el('a', { href: u, target: '_blank', rel: 'noopener noreferrer', text: text || u }) : el('span', { text: text || '' }); };
let toastTimer;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('on'), 2600); }

// ---------------------------------------------------------------- state
const STAGES = [
  ['story', 'Story'], ['world', 'World'], ['blocking', 'Blocking'], ['camera', 'Camera'], ['light', 'Light'], ['cut', 'Cut'], ['deliver', 'Deliver'],
];
const state = {
  packet: null, shotId: null, stage: 'story', sel: null, t: 0, playing: false,
  questions: [], answers: {}, notes: [], refs: {}, models: {}, pins: {}, gallery: null, busy: {}, matched: null, cut: null,
  conform: { img: null, video: null, pts: [], loose: true, tool: 'generic' },
  hud: { solve: null, frame: null, thumbs: null, ai: null },
};
const meta = () => (state.packet._dable ||= { origin: {}, script: '' });
const origins = () => (meta().origin ||= {});
const shotKey = (s, f) => `shot:${s.id}:${f}`;
const locked = k => origins()[k] === 'you';
function mark(k, who) { if (who) origins()[k] = who; else delete origins()[k]; }
const curShot = () => (state.packet.shots || []).find(s => s.id === state.shotId) || (state.packet.shots || [])[0] || null;
const chars = () => state.packet.world.characters || (state.packet.world.characters = []);
const objs = () => state.packet.world.objects || (state.packet.world.objects = []);
const findChar = id => chars().find(c => c.id === id);
const aspect = () => G.aspectOf(state.packet);

// ---------------------------------------------------------------- capabilities
const caps = { sample: null, limits: { images: false, webSearch: false }, db: null, downloads: null, dictation: null };
function useCap(name) { try { return globalThis.claude && typeof globalThis.claude.use === 'function' ? globalThis.claude.use(name) : Promise.resolve(null); } catch { return Promise.resolve(null); } }
useCap('sample').then(async s => {
  caps.sample = s || null;
  if (s && typeof s.limits === 'function') { try { caps.limits = Object.assign(caps.limits, await s.limits()); } catch { /* keep defaults */ } }
  renderInspector();
});
useCap('downloads').then(d => { caps.downloads = d || null; if (state.stage === 'deliver') renderInspector(); });
useCap('dictation').then(d => { caps.dictation = d || null; if (state.stage === 'story') renderInspector(); });

// ---------------------------------------------------------------- packet hygiene
// Anything Claude (or a hand-edited file) gives us is checked against the
// solver's own vocabularies before it can reach the geometry.
const SIZE_ORDER = ['ECU', 'CU', 'MCU', 'MS', 'COWBOY', 'MWS', 'FS', 'WS', 'EWS'];
const MOVES = ['static', 'push_in', 'pull_out', 'dolly_zoom', 'truck_left', 'truck_right', 'pan_left', 'pan_right', 'tilt_up', 'tilt_down', 'crane_up', 'crane_down', 'orbit_left', 'orbit_right', 'handheld', 'follow', 'pan_with'];
const CAM_FIELDS = ['framing', 'subject', 'subject2', 'side', 'size', 'elevation', 'elevation_deg', 'level', 'azimuth', 'lens', 'screen', 'screen2', 'dutch'];
const FRAMINGS = ['single', 'two_shot', 'ots', 'pov', 'insert'];
const BEATS = [['neutral', 'Even'], ['tense', 'Tense'], ['turn', 'Turning point'], ['quiet', 'Quiet']];
const num = (v, d) => (typeof v === 'number' && isFinite(v)) ? v : (typeof v === 'string' && v.trim() !== '' && isFinite(+v) ? +v : d);
const vec = (v, n, d) => { const a = Array.isArray(v) ? v.map(x => num(x, 0)) : []; while (a.length < n) a.push(d[a.length] ?? 0); return a.slice(0, n); };
const hex = (v, d) => (typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v)) ? v : d;
const pick = (v, list, d) => list.includes(v) ? v : d;
const slug = (s, d) => (String(s || d).toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '') || d).slice(0, 32);

function normalize(p) {
  p = (p && typeof p === 'object') ? p : {};
  const out = { dable: '1.0' };
  const pr = p.project || {};
  out.project = { title: String(pr.title || 'Untitled'), logline: String(pr.logline || ''), fps: num(pr.fps, 24), aspect: pick(pr.aspect, Object.keys(G.ASPECTS), '2.39:1') };
  const asp = G.ASPECTS[out.project.aspect];
  out.project.resolution = Array.isArray(pr.resolution) ? vec(pr.resolution, 2, [1280, 536]) : [1280, Math.round(1280 / asp / 2) * 2];
  if (pr.frames_4n1) out.project.frames_4n1 = true;
  const w = p.world || {};
  out.world = {
    name: String(w.name || 'Set'), time_of_day: pick(w.time_of_day, Object.keys(G.TIME_OF_DAY), 'afternoon'),
    sun_azimuth: num(w.sun_azimuth, 210), ground: { size: vec((w.ground || {}).size, 2, [24, 24]), color: hex((w.ground || {}).color, '#5f5d58') },
  };
  if (w.sky_color) out.world.sky_color = hex(w.sky_color, undefined);
  const ids = new Set();
  const uid = (s, d) => { let b = slug(s, d), k = b, i = 2; while (ids.has(k)) k = `${b}_${i++}`; ids.add(k); return k; };
  out.world.characters = (Array.isArray(w.characters) ? w.characters : []).slice(0, 12).map((c, i) => ({
    id: uid(c.id || c.name, 'char' + (i + 1)), name: String(c.name || c.id || `Person ${i + 1}`), height: clamp(num(c.height, 1.75), 0.4, 2.6),
    position: vec(c.position, 3, [0, 0, 0]), facing: num(c.facing, 90), pose: pick(c.pose, G.POSES, 'stand'),
    color: hex(c.color, ['#b5533c', '#3c6db5', '#c9a13b', '#4f9a62', '#8a55b0'][i % 5]),
  }));
  out.world.objects = (Array.isArray(w.objects) ? w.objects : []).slice(0, 80).map((o, i) => {
    const r = {
      id: uid(o.id || o.name, 'obj' + (i + 1)), name: String(o.name || o.id || o.kind || 'Object'), kind: pick(o.kind, G.KINDS, 'box'),
      size: vec(o.size, 3, [1, 1, 1]).map(v => clamp(Math.abs(v), 0.01, 200)), position: vec(o.position, 3, [0, 0, 0]),
      rotation: num(o.rotation, 0), color: hex(o.color, '#9a958c'),
    };
    if (o.asset && typeof o.asset === 'object') r.asset = { ...o.asset };
    return r;
  });
  const cIds = out.world.characters.map(c => c.id), oIds = out.world.objects.map(o => o.id);
  const L = p.light || {};
  out.light = {
    mood: pick(L.mood, Object.keys(G.MOODS), 'natural'), subject: pick(L.subject, cIds, cIds[0]),
    key_azimuth: num(L.key_azimuth, 45), key_elevation: num(L.key_elevation, 35), key_temp: clamp(num(L.key_temp, 4300), 1500, 12000),
    key_power: clamp(num(L.key_power, 300), 5, 5000), rim: L.rim !== false,
  };
  if (L.rim_temp) out.light.rim_temp = num(L.rim_temp, 6500);
  if (L.fill_temp) out.light.fill_temp = num(L.fill_temp, 5600);
  const sIds = new Set();
  out.shots = (Array.isArray(p.shots) ? p.shots : []).slice(0, 80).map((s, i) => {
    let id = String(s.id || `S${String(i + 1).padStart(2, '0')}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || `S${i + 1}`;
    while (sIds.has(id)) id += 'b';
    sIds.add(id);
    const framing = pick(s.framing, FRAMINGS, 'single');
    const subjList = framing === 'insert' ? oIds.concat(cIds) : cIds;
    const r = {
      id, title: String(s.title || ''), action: String(s.action || ''), intent: String(s.intent || ''), duration: clamp(num(s.duration, 3), 0.5, 60),
      framing, subject: pick(s.subject, subjList, subjList[0]), size: pick(s.size, Object.keys(G.SIZES), framing === 'insert' ? 'INSERT' : 'MS'),
      elevation: pick(s.elevation, Object.keys(G.ELEVATIONS), 'eye'), azimuth: num(s.azimuth, 0), lens: clamp(num(s.lens, 35), 8, 400),
    };
    if (s.subject2 && cIds.includes(s.subject2)) r.subject2 = s.subject2;
    if ((framing === 'two_shot' || framing === 'ots' || framing === 'pov') && !r.subject2) r.subject2 = cIds.find(c => c !== r.subject);
    if ((framing === 'two_shot' || framing === 'ots' || framing === 'pov') && !r.subject2) r.framing = 'single';
    if (s.elevation_deg != null && isFinite(+s.elevation_deg)) r.elevation_deg = clamp(+s.elevation_deg, -89, 89);
    if (s.level && Object.prototype.hasOwnProperty.call(G.LEVELS, s.level)) r.level = s.level;
    if (Array.isArray(s.screen)) r.screen = vec(s.screen, 2, [0.5, 0.4]).map(v => clamp(v, 0.02, 0.98));
    if (Array.isArray(s.screen2) && (r.framing === 'two_shot' || r.framing === 'ots')) r.screen2 = vec(s.screen2, 2, [0.3, 0.4]).map(v => clamp(v, -0.3, 1.3));
    if (s.line != null) r.line = String(s.line).slice(0, 24);
    if (s.reset_marks) r.reset_marks = true;
    if (s.dutch) r.dutch = clamp(num(s.dutch, 0), -45, 45);
    if (s.side != null) r.side = num(s.side, 1) >= 0 ? 1 : -1;
    if (s.lens_locked) r.lens_locked = true;
    const mv = s.move || {};
    const t = typeof mv === 'object' ? mv.type : mv;
    if (t && t !== 'static') r.move = { type: pick(t, MOVES, 'static'), amount: clamp(num(mv.amount, 0.3), 0, 1) };
    if (s.focus && typeof s.focus === 'object') r.focus = { dof: !!s.focus.dof, fstop: clamp(num(s.focus.fstop, 2.8), 0.9, 22) };
    if (Array.isArray(s.blocking)) {
      const seen = new Set();
      const bl = s.blocking.filter(b => b && cIds.includes(b.char) && Array.isArray(b.to) && !seen.has(b.char) && seen.add(b.char)).slice(0, 12).map(b => {
        const o = { char: b.char, to: vec(b.to, 3, [0, 0, 0]) };
        if (Array.isArray(b.from)) o.from = vec(b.from, 3, [0, 0, 0]);
        if (b.facing != null && isFinite(+b.facing)) o.facing = +b.facing;
        if (b.from_facing != null && isFinite(+b.from_facing)) o.from_facing = +b.from_facing;
        if (Array.isArray(b.path)) { const pts = b.path.filter(q => Array.isArray(q) && q.length >= 2).slice(0, 16).map(q => vec(q, 3, [0, 0, 0])); if (pts.length) o.path = pts; }
        if (b.t0 != null && isFinite(+b.t0)) o.t0 = clamp(+b.t0, 0, 1);
        if (b.t1 != null && isFinite(+b.t1)) o.t1 = clamp(+b.t1, 0, 1);
        if (o.t0 != null && o.t1 != null && o.t1 <= o.t0) { delete o.t0; delete o.t1; }
        return o;
      });
      if (bl.length) r.blocking = bl;
    }
    const ov = s.camera_override;
    if (ov && Array.isArray(ov.position) && Array.isArray(ov.quaternion) && ov.quaternion.length === 4 && ov.quaternion.some(v => num(v, 0) !== 0))
      r.camera_override = { position: vec(ov.position, 3, [0, 0, 1]), quaternion: vec(ov.quaternion, 4, [1, 0, 0, 0]), lens: clamp(num(ov.lens, r.lens), 4, 600) };
    return r;
  });
  if (Array.isArray(p.dialogue)) {
    const lIds = new Set();
    out.dialogue = p.dialogue.filter(l => l && cIds.includes(l.speaker) && String(l.text || '').trim()).slice(0, 200).map((l, i) => {
      let id = String(l.id || `L${i + 1}`).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 12) || `L${i + 1}`;
      while (lIds.has(id)) id += 'b';
      lIds.add(id);
      const o = { id, speaker: l.speaker, text: String(l.text).trim().slice(0, 600) };
      if (l.to && cIds.includes(l.to) && l.to !== l.speaker) o.to = l.to;
      if (l.beat && BEATS.some(([k]) => k === l.beat)) o.beat = l.beat;
      if (l.pause != null && isFinite(+l.pause)) o.pause = clamp(+l.pause, 0, 10);
      return o;
    });
  }
  if (p._dable && typeof p._dable === 'object') out._dable = clone(p._dable);
  return out;
}

// Merge a plan from Claude without touching anything you locked.
function mergeProposal(prop) {
  const cur = state.packet, O = origins();
  const next = normalize(prop);
  next._dable = cur._dable;
  const keep = (key, curVal, set) => { if (O[key] === 'you') set(curVal); else if (curVal !== undefined) O[key] = 'ai'; };
  for (const f of ['title', 'logline', 'aspect']) keep(`project:${f}`, cur.project[f], v => (next.project[f] = v));
  for (const f of ['time_of_day', 'sun_azimuth', 'name']) keep(`world:${f}`, cur.world[f], v => (next.world[f] = v));
  for (const f of Object.keys(cur.light || {})) keep(`light:${f}`, cur.light[f], v => (next.light[f] = v));
  for (const kind of ['characters', 'objects']) {
    for (const item of cur.world[kind] || []) {
      const tag = kind === 'characters' ? 'char' : 'obj';
      const mine = Object.keys(O).some(k => k.startsWith(`${tag}:${item.id}:`) && O[k] === 'you');
      if (!mine) continue;
      const i = next.world[kind].findIndex(x => x.id === item.id);
      const merged = i >= 0 ? next.world[kind][i] : clone(item);
      for (const k of Object.keys(item)) if (O[`${tag}:${item.id}:${k}`] === 'you') merged[k] = clone(item[k]);
      if (i >= 0) next.world[kind][i] = merged; else next.world[kind].push(merged);
    }
  }
  for (const s of cur.shots) {
    const mine = Object.keys(O).filter(k => k.startsWith(`shot:${s.id}:`) && O[k] === 'you');
    if (!mine.length) continue;
    let t = next.shots.find(x => x.id === s.id);
    if (!t) { t = clone(s); next.shots.push(t); }
    for (const k of mine) { const f = k.split(':')[2]; if (s[f] !== undefined) t[f] = clone(s[f]); else delete t[f]; }
  }
  for (const s of next.shots) for (const f of ['size', 'elevation', 'azimuth', 'lens', 'framing', 'move', 'screen', 'blocking'])
    if (!O[shotKey(s, f)] && s[f] !== undefined) O[shotKey(s, f)] = 'ai';
  state.packet = normalize(next);
  state.packet._dable = cur._dable;
  if (!state.packet.shots.find(s => s.id === state.shotId)) state.shotId = state.packet.shots[0]?.id || null;
}

// ---------------------------------------------------------------- solving
function solveAll() {
  const t0 = performance.now();
  for (const s of state.packet.shots) { try { s.camera = G.solveShot(s, state.packet); } catch (e) { s.camera = null; console.warn('solve', s.id, e); } }
  state.hud.solve = performance.now() - t0;
}
function solveOne(shot, packet) { return G.solveShot(shot, packet || state.packet); }

// ---------------------------------------------------------------- three scene
const GEO = {
  box: new THREE.BoxGeometry(1, 1, 1),
  cyl: new THREE.CylinderGeometry(1, 1, 1, 22).rotateX(Math.PI / 2),
  sph: new THREE.SphereGeometry(1, 22, 14),
};
const matCache = new Map();
function mat(color, rough = 0.7) {
  const k = color + rough;
  if (!matCache.has(k)) matCache.set(k, new THREE.MeshStandardMaterial({ color: new THREE.Color(color), roughness: rough, metalness: 0 }));
  return matCache.get(k);
}
const ACCENT = { eye: '#111214', nose: '#ece7dc' };
function mesh(geo, m) { const o = new THREE.Mesh(geo, m); o.castShadow = true; o.receiveShadow = true; return o; }
function addParts(group, parts, color, rough) {
  const Z = new THREE.Vector3(0, 0, 1);
  for (const p of parts) {
    const m = mat(p.accent ? ACCENT[p.accent] : color, p.accent ? 0.35 : rough);
    if (p.type === 'box') { const o = mesh(GEO.box, m); o.position.set(...p.c); o.scale.set(...p.s); o.rotation.z = rad(p.rz || 0); group.add(o); }
    else if (p.type === 'cylinder') {
      const o = mesh(GEO.cyl, m); o.position.set(...p.c); o.scale.set(p.r, p.r, p.h);
      if (p.axis === 'x') o.rotation.set(0, Math.PI / 2, rad(p.rz || 0), 'ZYX'); else o.rotation.z = rad(p.rz || 0);
      group.add(o);
    } else if (p.type === 'sphere') { const o = mesh(GEO.sph, m); o.position.set(...p.c); o.scale.setScalar(p.r); group.add(o); }
    else if (p.type === 'capsule') {
      const a = new THREE.Vector3(...p.a), b = new THREE.Vector3(...p.b), d = b.clone().sub(a), L = Math.max(d.length(), 1e-4);
      const o = mesh(GEO.cyl, m); o.position.copy(a).add(b).multiplyScalar(0.5); o.scale.set(p.r, p.r, L);
      o.quaternion.setFromUnitVectors(Z, d.normalize()); group.add(o);
      for (const q of [a, b]) { const s = mesh(GEO.sph, m); s.position.copy(q); s.scale.setScalar(p.r); group.add(s); }
    }
  }
}
function skyColor(packet) {
  const tod = G.TIME_OF_DAY[packet.world.time_of_day] || G.TIME_OF_DAY.afternoon;
  const c = new THREE.Color(packet.world.sky_color || tod[0]);
  return c.multiplyScalar(clamp(0.35 + tod[1] * 0.7, 0.3, 1.0));
}
function buildScene(packet, flat) {
  const scene = new THREE.Scene();
  const w = packet.world, tod = G.TIME_OF_DAY[w.time_of_day] || G.TIME_OF_DAY.afternoon;
  scene.background = skyColor(packet);
  const gs = w.ground.size;
  const ground = new THREE.Mesh(GEO.box, mat(w.ground.color, 0.95)); ground.scale.set(gs[0], gs[1], 0.02); ground.position.set(0, 0, -0.01); ground.receiveShadow = true;
  scene.add(ground);
  for (const o of w.objects) { const g = new THREE.Group(); addParts(g, G.objectParts(o), o.color, 0.75); scene.add(g); }
  scene.userData.cast = [];
  for (const c of w.characters) {
    const g = new THREE.Group(); addParts(g, G.characterParts(c), c.color, 0.55);
    g.userData = { id: c.id, mark: [0, 1, 2].map(i => +(c.position[i] || 0)), facing: +c.facing || 0 };
    scene.add(g); scene.userData.cast.push(g);
  }
  scene.add(new THREE.HemisphereLight(new THREE.Color(packet.world.sky_color || tod[0]), new THREE.Color(w.ground.color), flat ? 1.6 : 0.18 + tod[1] * 0.55));
  if (flat) { scene.add(new THREE.AmbientLight(0xffffff, 0.9)); }
  const [, , temp, elev, power] = tod;
  if (power > 0) {
    const sun = new THREE.DirectionalLight(new THREE.Color(...G.kelvinRgb(temp)), power * (flat ? 0.15 : 0.45));
    const az = rad(num(w.sun_azimuth, 210)), el = rad(elev);
    sun.position.set(Math.cos(az) * Math.cos(el) * 40, Math.sin(az) * Math.cos(el) * 40, Math.sin(el) * 40 + 0.5);
    sun.castShadow = !flat; sun.shadow.mapSize.set(1024, 1024);
    Object.assign(sun.shadow.camera, { left: -15, right: 15, top: 15, bottom: -15, near: 1, far: 120 });
    scene.add(sun);
  }
  for (const L of G.lightRig(packet)) {
    const lt = new THREE.SpotLight(new THREE.Color(...L.color), L.power * (flat ? 0.02 : 0.09), 0, Math.PI / 3.2, 0.6, 2);
    lt.position.set(...L.position); lt.target.position.set(...L.target);
    if (L.name === 'Key' && !flat) { lt.castShadow = true; lt.shadow.mapSize.set(1024, 1024); lt.shadow.bias = -0.0004; }
    scene.add(lt, lt.target);
  }
  return scene;
}
let sceneCache = { key: '', scene: null };
function sceneFor(packet, flat) {
  const key = JSON.stringify([packet.world, packet.light, !!flat]);
  if (packet === state.packet && sceneCache.key === key) return sceneCache.scene;
  const s = buildScene(packet, flat);
  if (packet === state.packet) { disposeScene(sceneCache.scene); sceneCache = { key, scene: s }; }
  return s;
}
// People walk inside a shot: the parts were built on their mark, so turn the
// group about the mark and carry it to where the solver says they are at t.
function poseCast(scene, packet, shot, t) {
  for (const g of scene.userData.cast || []) {
    const ch = (packet.world.characters || []).find(c => c.id === g.userData.id);
    const now = ch && shot ? G.characterAt(ch, shot, t) : ch;
    if (!now || now === ch) { g.position.set(0, 0, 0); g.rotation.set(0, 0, 0); continue; }
    const m = g.userData.mark, th = rad(now.facing - g.userData.facing), c = Math.cos(th), sn = Math.sin(th), p = now.position;
    g.rotation.set(0, 0, th); g.position.set(p[0] - (c * m[0] - sn * m[1]), p[1] - (sn * m[0] + c * m[1]), (p[2] || 0) - m[2]);
  }
  return scene;
}
const walkers = shot => (shot.blocking || []).map(b => findChar(b.char)).filter(Boolean);
function walkWords(shot) {
  return (shot.blocking || []).map(b => {
    const c = findChar(b.char); if (!c) return null;
    const p0 = b.from || c.position, d = Math.hypot(b.to[0] - p0[0], b.to[1] - p0[1]);
    return `${c.name} walks ${r2(d)} m${b.facing != null ? `, ending facing ${Math.round(b.facing)}°` : ''}`;
  }).filter(Boolean);
}
function disposeScene(s) { if (!s) return; s.traverse(o => { if (o.shadow && o.shadow.map) o.shadow.map.dispose(); }); }

function threeCamera(pose, asp) {
  const tv = (G.SENSOR_W / 2) / pose.lens / asp;
  const cam = new THREE.PerspectiveCamera(deg(2 * Math.atan(tv)), asp, 0.03, 400);
  cam.position.set(...pose.position);
  const q = G.cameraQuaternion(pose.yaw, pose.pitch, pose.roll);
  cam.quaternion.set(q[1], q[2], q[3], q[0]);
  cam.updateMatrixWorld(); cam.updateProjectionMatrix();
  return cam;
}
function makeRenderer(canvas, keep) {
  const r = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: !!keep });
  r.outputColorSpace = THREE.SRGBColorSpace; r.toneMapping = THREE.ACESFilmicToneMapping; r.toneMappingExposure = 1.0;
  r.shadowMap.enabled = true; r.shadowMap.type = THREE.PCFShadowMap;
  return r;
}
let vfR = null, thumbR = null;
function thumbRenderer() {
  if (!thumbR) { const c = document.createElement('canvas'); thumbR = makeRenderer(c, true); thumbR.setPixelRatio(1); }
  return thumbR;
}
// One still of a shot as a JPEG data URL (allowed by the page's image policy).
function renderStill(shot, packet, width = 400, t = 0) {
  packet = packet || state.packet;
  const solved = shot.camera && packet === state.packet ? shot.camera : solveOne(shot, packet);
  const asp = solved.aspect, r = thumbRenderer();
  r.setSize(width, Math.round(width / asp), false);
  r.render(poseCast(sceneFor(packet, $('#flatToggle')?.checked), packet, shot, t), threeCamera(G.cameraAt(solved, t, shot, packet), asp));
  return r.domElement.toDataURL('image/jpeg', 0.84);
}

// ---------------------------------------------------------------- viewfinder
function layoutViewport() {
  const wrap = $('#vfWrap'), center = $('.stage-center');
  const asp = aspect(), maxW = wrap.clientWidth, maxH = Math.max(220, center.clientHeight * 0.6);
  let w = maxW, h = w / asp;
  if (h > maxH) { h = maxH; w = h * asp; }
  const vp = $('#viewport'); vp.style.width = `${Math.round(w)}px`; vp.style.height = `${Math.round(h)}px`;
  if (!vfR) vfR = makeRenderer($('#vf'));
  vfR.setPixelRatio(Math.min(devicePixelRatio || 1, 2));
  vfR.setSize(Math.round(w), Math.round(h), false);
  return [w, h];
}
let vfSize = [0, 0];
function drawViewfinder() {
  const shot = curShot();
  if (!vfR) vfSize = layoutViewport();
  if (!shot || !shot.camera) { vfR.setClearColor(0x07080a); vfR.clear(); $('#overlay').innerHTML = ''; $('#slate').textContent = 'No shot yet'; return; }
  const t0 = performance.now();
  const pose = G.cameraAt(shot.camera, state.t, shot, state.packet);
  vfR.render(poseCast(sceneFor(state.packet, $('#flatToggle').checked), state.packet, shot, state.t), threeCamera(pose, shot.camera.aspect));
  state.hud.frame = performance.now() - t0;
  drawOverlay(shot, pose);
  const sl = $('#slate'); sl.textContent = '';
  sl.append(el('b', { text: shot.id }), `${shot.size} · ${elevWord(shot)} · ${r2(pose.lens)} mm · ${azWord(shot, true)}${shot.move ? ' · ' + shot.move.type.replace('_', ' ') : ''}${shot.blocking ? ' · ' + walkers(shot).map(c => c.name).join(', ') + ' walking' : ''}${shot.camera_override ? ' · set in Blender' : ''} · ${shot.duration}s`);
  const V = visOf(shot);
  if (V && V.verdict && V.verdict !== 'clear') sl.append(el('span', { class: 'slate-warn', title: V.sentence || '', text: V.verdict === 'blocked' ? ' · blocked' : ' · partly blocked' }));
  updateHud();
}
function drawOverlay(shot, pose) {
  const svg = $('#overlay'), [w, h] = vfSize;
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  const ns = 'http://www.w3.org/2000/svg';
  const mk = (t, a) => { const n = document.createElementNS(ns, t); for (const [k, v] of Object.entries(a)) n.setAttribute(k, v); return n; };
  svg.replaceChildren();
  if ($('#guideToggle').checked) {
    for (const f of [1 / 3, 2 / 3]) { svg.append(mk('line', { x1: f * w, y1: 0, x2: f * w, y2: h, class: 'third' }), mk('line', { x1: 0, y1: f * h, x2: w, y2: f * h, class: 'third' })); }
    svg.append(mk('line', { x1: w / 2 - 8, y1: h / 2, x2: w / 2 + 8, y2: h / 2, class: 'centre' }), mk('line', { x1: w / 2, y1: h / 2 - 8, x2: w / 2, y2: h / 2 + 8, class: 'centre' }));
  }
  const st = shot.camera.start;
  const tgt = shot.blocking && state.t > 0 ? G.targetFrame(shot, G.packetAt(state.packet, shot, state.t))[0] : st.target;
  const pr = G.project(tgt, { ...pose }, shot.camera.aspect);
  if (!pr) return;
  const x = pr[0] * w, y = pr[1] * h;
  if ($('#guideToggle').checked) svg.append(mk('line', { x1: 0, y1: y, x2: w, y2: y, class: 'eyeline' }));
  const lockedScr = locked(shotKey(shot, 'screen'));
  svg.append(mk('circle', { cx: x, cy: y, r: 11, class: 'target' + (lockedScr ? ' locked' : '') }), mk('circle', { cx: x, cy: y, r: 2, class: 'target-dot' }));
  const hit = mk('circle', { cx: x, cy: y, r: 22, class: 'hit' });
  hit.addEventListener('pointerdown', ev => startScreenDrag(ev, 'screen'));
  svg.append(hit);
  // second person in a two-shot or over-the-shoulder: their own ring, solved exactly when set
  if (['two_shot', 'ots'].includes(shot.framing) && shot.subject2) {
    const c2 = (G.packetAt(state.packet, shot, state.t).world.characters || []).find(c => c.id === shot.subject2);
    const p2 = c2 && G.project(G.eyePoint(c2), { ...pose }, shot.camera.aspect);
    if (p2) {
      const x2 = p2[0] * w, y2 = p2[1] * h, on = !!shot.screen2;
      svg.append(mk('circle', { cx: x2, cy: y2, r: 9, class: 'target second' + (on ? ' set' : '') + (locked(shotKey(shot, 'screen2')) ? ' locked' : '') }));
      const hit2 = mk('circle', { cx: x2, cy: y2, r: 18, class: 'hit' });
      hit2.addEventListener('pointerdown', ev => startScreenDrag(ev, 'screen2'));
      svg.append(hit2);
    }
  }
}
function startScreenDrag(ev, field = 'screen') {
  const shot = curShot(); if (!shot) return;
  ev.preventDefault();
  const svg = $('#overlay'); svg.setPointerCapture(ev.pointerId);
  let raf = 0;
  const move = e => {
    const r = svg.getBoundingClientRect();
    const lo = field === 'screen2' ? -0.2 : 0.04, hi = field === 'screen2' ? 1.2 : 0.96;
    shot[field] = [clamp((e.clientX - r.left) / r.width, lo, hi), clamp((e.clientY - r.top) / r.height, Math.max(lo, 0.02), Math.min(hi, 0.98))].map(v => Math.round(v * 1000) / 1000);
    if (field === 'screen2' && !shot.screen) shot.screen = shot.camera.start.screen.slice();
    mark(shotKey(shot, field), 'you'); if (shot.camera_override) { delete shot.camera_override; mark(shotKey(shot, 'camera_override'), null); }
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; state.t = 0; shot.camera = solveOne(shot); drawViewfinder(); drawPlan(); });
  };
  const up = () => { svg.removeEventListener('pointermove', move); svg.removeEventListener('pointerup', up); changed({ quiet: true }); };
  svg.addEventListener('pointermove', move); svg.addEventListener('pointerup', up);
}

// ---------------------------------------------------------------- plan
const plan = { view: null, drag: null };
function planView() {
  const cv = $('#plan'), wpx = cv.clientWidth, hpx = cv.clientHeight;
  const gs = state.packet.world.ground.size, lim = [gs[0] * 0.75, gs[1] * 0.75];
  const pts = [];
  for (const c of chars()) pts.push(c.position);
  for (const o of objs()) if (Math.abs(o.position[0]) <= lim[0] && Math.abs(o.position[1]) <= lim[1]) pts.push(o.position);
  const shot = curShot();
  if (shot && shot.camera) pts.push(shot.camera.start.position, shot.camera.start.target);
  if (!pts.length) pts.push([-3, -3], [3, 3]);
  let minX = Math.min(...pts.map(p => p[0])), maxX = Math.max(...pts.map(p => p[0])), minY = Math.min(...pts.map(p => p[1])), maxY = Math.max(...pts.map(p => p[1]));
  const span = Math.max(6, maxX - minX, maxY - minY), cx = (minX + maxX) / 2, cy = (minY + maxY) / 2;
  const pad = 1.2, s = Math.min(wpx / (Math.max(span, maxX - minX) + 2 * pad), hpx / (Math.max(span * hpx / wpx, maxY - minY) + 2 * pad));
  return { s, cx, cy, wpx, hpx, toPx: (x, y) => [wpx / 2 + (x - cx) * s, hpx / 2 - (y - cy) * s], toW: (px, py) => [cx + (px - wpx / 2) / s, cy - (py - hpx / 2) / s] };
}
function drawPlan() {
  const cv = $('#plan'); if (!cv.clientWidth) return;
  const dpr = Math.min(devicePixelRatio || 1, 2);
  if (cv.width !== cv.clientWidth * dpr || cv.height !== cv.clientHeight * dpr) { cv.width = cv.clientWidth * dpr; cv.height = cv.clientHeight * dpr; }
  const g = cv.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const V = plan.view = planView(), css = getComputedStyle(document.body);
  const ink = css.getPropertyValue('--ink').trim(), mute = css.getPropertyValue('--mute').trim(), line = css.getPropertyValue('--line').trim(), tally = css.getPropertyValue('--tally').trim();
  g.clearRect(0, 0, V.wpx, V.hpx);
  const gs = state.packet.world.ground.size;
  const [gx0, gy0] = V.toPx(-gs[0] / 2, gs[1] / 2), [gx1, gy1] = V.toPx(gs[0] / 2, -gs[1] / 2);
  g.fillStyle = state.packet.world.ground.color + '33'; g.fillRect(gx0, gy0, gx1 - gx0, gy1 - gy0);
  g.strokeStyle = line; g.lineWidth = 1;
  for (let x = Math.ceil(-gs[0] / 2); x <= gs[0] / 2; x++) { const [a] = V.toPx(x, 0); g.beginPath(); g.moveTo(a, gy0); g.lineTo(a, gy1); g.stroke(); }
  for (let y = Math.ceil(-gs[1] / 2); y <= gs[1] / 2; y++) { const [, b] = V.toPx(0, y); g.beginPath(); g.moveTo(gx0, b); g.lineTo(gx1, b); g.stroke(); }
  g.font = '11px ' + css.getPropertyValue('--font');
  for (const o of objs()) {
    const [px, py] = V.toPx(o.position[0], o.position[1]);
    g.save(); g.translate(px, py); g.rotate(-rad(o.rotation || 0));
    g.fillStyle = o.color + 'aa'; g.strokeStyle = state.sel?.id === o.id ? ink : mute;
    if (['cylinder', 'pillar', 'tank', 'sphere', 'boulder', 'tree', 'lamp'].includes(o.kind)) { g.beginPath(); g.arc(0, 0, Math.max(3, Math.min(o.size[0], o.size[1]) / 2 * V.s), 0, 7); g.fill(); g.stroke(); }
    else { const w = Math.max(3, o.size[0] * V.s), h = Math.max(3, o.size[1] * V.s); g.fillRect(-w / 2, -h / 2, w, h); g.strokeRect(-w / 2, -h / 2, w, h); }
    g.restore(); if (Math.max(o.size[0], o.size[1]) * V.s > 26 || state.sel?.id === o.id) { g.fillStyle = mute; g.fillText(o.name, px + 6, py - 6); }
  }
  const shot = curShot();
  if (shot && shot.subject2 && (shot.framing === 'two_shot' || shot.framing === 'ots')) {
    const a = findChar(shot.subject), b = findChar(shot.subject2);
    if (a && b) {
      const d = [b.position[0] - a.position[0], b.position[1] - a.position[1]], L = Math.hypot(...d) || 1, e = [d[0] / L * 30, d[1] / L * 30];
      const [x0, y0] = V.toPx(a.position[0] - e[0], a.position[1] - e[1]), [x1, y1] = V.toPx(b.position[0] + e[0], b.position[1] + e[1]);
      g.setLineDash([4, 4]); g.strokeStyle = tally + '99'; g.beginPath(); g.moveTo(x0, y0); g.lineTo(x1, y1); g.stroke(); g.setLineDash([]);
    }
  }
  for (const b of (shot && shot.blocking) || []) {
    const c = findChar(b.char); if (!c) continue;
    const p0 = b.from || c.position, [ax, ay] = V.toPx(p0[0], p0[1]), [bx, by] = V.toPx(b.to[0], b.to[1]), r = Math.max(6, 0.25 * V.s);
    g.setLineDash([5, 4]); g.strokeStyle = c.color; g.lineWidth = 2; g.beginPath(); g.moveTo(ax, ay); g.lineTo(bx, by); g.stroke(); g.setLineDash([]);
    g.globalAlpha = 0.45; g.fillStyle = c.color; g.beginPath(); g.arc(bx, by, r, 0, 7); g.fill(); g.globalAlpha = 1;
    g.strokeStyle = c.color; g.lineWidth = 1.5; g.beginPath(); g.arc(bx, by, r, 0, 7); g.stroke();
    const f = rad(b.facing ?? c.facing); g.beginPath(); g.moveTo(bx + Math.cos(f) * r, by - Math.sin(f) * r); g.lineTo(bx + Math.cos(f) * (r + 9), by - Math.sin(f) * (r + 9)); g.stroke();
    g.fillStyle = ink; g.fillText(`${c.name} ends here`, bx + r + 4, by - r - 2);
  }
  const castNow = shot && shot.blocking ? G.packetAt(state.packet, shot, state.t).world.characters : chars();
  for (const c of castNow) {
    const [px, py] = V.toPx(c.position[0], c.position[1]), r = Math.max(6, 0.25 * V.s);
    g.fillStyle = c.color; g.beginPath(); g.arc(px, py, r, 0, 7); g.fill();
    g.strokeStyle = state.sel?.id === c.id ? ink : 'rgba(0,0,0,.4)'; g.lineWidth = 1.5; g.stroke();
    const f = rad(c.facing), hx = px + Math.cos(f) * (r + 9), hy = py - Math.sin(f) * (r + 9);
    g.strokeStyle = ink; g.beginPath(); g.moveTo(px + Math.cos(f) * r, py - Math.sin(f) * r); g.lineTo(hx, hy); g.stroke();
    g.beginPath(); g.arc(hx, hy, 3.5, 0, 7); g.fillStyle = ink; g.fill();
    g.fillStyle = ink; g.fillText(c.name, px + r + 4, py + r + 10);
  }
  for (const s of state.packet.shots) {
    if (!s.camera) continue;
    const p = s.camera.start.position, [px, py] = V.toPx(p[0], p[1]), cur = s.id === state.shotId;
    if (cur) {
      const pose = G.cameraAt(s.camera, state.t, s, state.packet), [ppx, ppy] = V.toPx(pose.position[0], pose.position[1]);
      const half = rad(s.camera.start.hfov / 2), y = rad(pose.yaw), L = 1400;
      g.fillStyle = tally + '18'; g.strokeStyle = tally; g.lineWidth = 1;
      g.beginPath(); g.moveTo(ppx, ppy); g.lineTo(ppx + Math.cos(y + half) * L, ppy - Math.sin(y + half) * L); g.lineTo(ppx + Math.cos(y - half) * L, ppy - Math.sin(y - half) * L); g.closePath(); g.fill();
      g.beginPath(); g.moveTo(ppx, ppy); g.lineTo(ppx + Math.cos(y + half) * L, ppy - Math.sin(y + half) * L); g.moveTo(ppx, ppy); g.lineTo(ppx + Math.cos(y - half) * L, ppy - Math.sin(y - half) * L); g.stroke();
      if (s.camera.end) { const e = s.camera.end.position, [ex, ey] = V.toPx(e[0], e[1]); g.strokeStyle = tally; g.setLineDash([3, 3]); g.beginPath(); g.moveTo(px, py); g.lineTo(ex, ey); g.stroke(); g.setLineDash([]); }
      g.fillStyle = tally; g.beginPath(); g.arc(ppx, ppy, 6, 0, 7); g.fill();
      g.fillStyle = ink; g.fillText(`${s.id} · ${r2(s.camera.start.position[2])} m high`, ppx + 9, ppy - 8);
    } else { g.fillStyle = mute; g.beginPath(); g.arc(px, py, 3, 0, 7); g.fill(); g.fillText(s.id, px + 5, py - 4); }
  }
}
function planHit(px, py) {
  const V = plan.view, shot = curShot();
  for (const b of (shot && shot.blocking) || []) {
    const [x, y] = V.toPx(b.to[0], b.to[1]);
    if (Math.hypot(px - x, py - y) < Math.max(8, 0.3 * V.s)) return { type: 'walk', item: b };
  }
  if (shot && shot.camera && shot.framing !== 'ots' && shot.framing !== 'pov') {
    const [cx, cy] = V.toPx(...shot.camera.start.position.slice(0, 2));
    if (Math.hypot(px - cx, py - cy) < 10) return { type: 'cam' };
  }
  for (const c of chars()) {
    const [x, y] = V.toPx(c.position[0], c.position[1]), r = Math.max(6, 0.25 * V.s), f = rad(c.facing);
    if (Math.hypot(px - (x + Math.cos(f) * (r + 9)), py - (y - Math.sin(f) * (r + 9))) < 7) return { type: 'face', item: c };
  }
  for (const c of chars()) { const [x, y] = V.toPx(c.position[0], c.position[1]); if (Math.hypot(px - x, py - y) < Math.max(8, 0.3 * V.s)) return { type: 'char', item: c }; }
  for (const o of objs().slice().reverse()) {
    const [x, y] = V.toPx(o.position[0], o.position[1]);
    const a = -rad(o.rotation || 0), dx = px - x, dy = py - y, lx = dx * Math.cos(a) + dy * Math.sin(a), ly = -dx * Math.sin(a) + dy * Math.cos(a);
    if (Math.abs(lx) <= Math.max(5, o.size[0] * V.s / 2) && Math.abs(ly) <= Math.max(5, o.size[1] * V.s / 2)) return { type: 'obj', item: o };
  }
  return null;
}
function initPlan() {
  const cv = $('#plan');
  let raf = 0;
  cv.addEventListener('pointerdown', e => {
    const r = cv.getBoundingClientRect(), h = planHit(e.clientX - r.left, e.clientY - r.top);
    if (!h) return;
    plan.drag = h; cv.setPointerCapture(e.pointerId);
    if (h.item && h.type !== 'walk') { state.sel = { type: h.type === 'obj' ? 'obj' : 'char', id: h.item.id }; if (state.stage === 'world' || state.stage === 'blocking') renderInspector(); }
  });
  cv.addEventListener('pointermove', e => {
    const r = cv.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
    if (!plan.drag) { const h = planHit(px, py); cv.style.cursor = h ? (h.type === 'face' ? 'crosshair' : 'grab') : 'default'; return; }
    const [wx, wy] = plan.view.toW(px, py), d = plan.drag, snap = v => Math.round(v * 20) / 20;
    if (d.type === 'char' || d.type === 'obj') { d.item.position[0] = snap(wx); d.item.position[1] = snap(wy); mark(`${d.type}:${d.item.id}:position`, 'you'); }
    else if (d.type === 'walk') { d.item.to[0] = snap(wx); d.item.to[1] = snap(wy); mark(shotKey(curShot(), 'blocking'), 'you'); }
    else if (d.type === 'face') { d.item.facing = Math.round(deg(Math.atan2(wy - d.item.position[1], wx - d.item.position[0]))); mark(`char:${d.item.id}:facing`, 'you'); }
    else if (d.type === 'cam') {
      const shot = curShot(), subj = findChar(shot.subject) || chars()[0];
      if (subj) {
        let a = deg(Math.atan2(wy - subj.position[1], wx - subj.position[0])) - (+subj.facing || 0);
        if (shot.framing === 'two_shot' && shot.camera) { const fa = deg(Math.atan2(shot.camera.start.position[1] - shot.camera.start.target[1], shot.camera.start.position[0] - shot.camera.start.target[0])); a = a + (+subj.facing || 0) - (fa - (+shot.azimuth || 0)); }
        while (a > 180) a -= 360; while (a < -180) a += 360;
        shot.azimuth = Math.round(a); mark(shotKey(shot, 'azimuth'), 'you'); dropOverride(shot);
      }
    }
    if (!raf) raf = requestAnimationFrame(() => { raf = 0; solveAll(); drawPlan(); drawViewfinder(); });
  });
  const end = () => { if (plan.drag) { plan.drag = null; changed({ quiet: true, world: true }); } };
  cv.addEventListener('pointerup', end); cv.addEventListener('pointercancel', end);
}

// ---------------------------------------------------------------- words
const SIZE_WORDS = { EWS: 'extreme wide shot', WS: 'wide shot', FS: 'full shot, head to toe', MWS: 'medium wide shot, knees up', COWBOY: 'cowboy shot, mid-thigh up', MS: 'medium shot, waist up', MCU: 'medium close-up, chest up', CU: 'close-up on the face', ECU: 'extreme close-up', INSERT: 'insert shot of an object' };
const SIZE_PLAIN = { EWS: 'The whole place', WS: 'Wide', FS: 'Head to toe', MWS: 'Knees up', COWBOY: 'Mid-thigh up', MS: 'Waist up', MCU: 'Chest up', CU: 'Face', ECU: 'Eyes only', INSERT: 'The object' };
const ELEV_WORDS = { overhead: 'overhead, looking straight down', high: 'high angle, looking down', slight_high: 'slightly above eye level', eye: 'eye level', slight_low: 'slightly below eye level', low: 'low angle, looking up', worm: "worm's-eye, from the ground" };
const ELEV_PLAIN = { overhead: 'From above', high: 'Looking down', slight_high: 'A little above', eye: 'Eye to eye', slight_low: 'A little below', low: 'Looking up', worm: 'From the ground' };
const LEVEL_WORDS = { shoulder: 'camera at shoulder height', hip: 'camera at hip height', knee: 'camera at knee height', ground: 'camera on the ground' };
const MOOD_WORDS = { high_key: 'bright, soft, low-contrast light', natural: 'natural, motivated light', low_key: 'low-key light, deep shadows, high contrast', noir: 'hard noir light, pools of shadow', silhouette: 'backlit silhouette' };
const MOOD_PLAIN = { high_key: 'Bright and even', natural: 'Natural', low_key: 'Dark, contrasty', noir: 'Noir', silhouette: 'Silhouette' };
const TOD_WORDS = { dawn: 'pre-dawn blue', morning: 'morning light', noon: 'midday sun', afternoon: 'afternoon light', golden: 'golden hour', dusk: 'dusk, blue hour', night: 'night', interior: 'interior, practical lights', overcast: 'overcast, soft daylight' };
const MOVE_WORDS = { push_in: 'slow push in', pull_out: 'slow pull out', dolly_zoom: 'dolly zoom (vertigo effect)', truck_left: 'truck left', truck_right: 'truck right', pan_left: 'pan left', pan_right: 'pan right', tilt_up: 'tilt up', tilt_down: 'tilt down', crane_up: 'crane up', crane_down: 'crane down', orbit_left: 'orbit left around the subject', orbit_right: 'orbit right around the subject', handheld: 'handheld, slight drift', follow: 'camera travels with the subject', pan_with: 'camera turns to keep the subject in place' };
function subjName(shot) { const c = findChar(shot.subject); return c ? c.name : (objs().find(o => o.id === shot.subject)?.name || shot.subject); }
function elevWord(shot) { if (shot.level) return LEVEL_WORDS[shot.level]; if (shot.elevation_deg != null) return `${shot.elevation_deg}° ${shot.elevation_deg >= 0 ? 'above' : 'below'}`; return ELEV_WORDS[shot.elevation] || 'eye level'; }
function azWord(shot, short) {
  if (shot.framing === 'ots') return `over ${findChar(shot.subject2)?.name || 'the other'}'s shoulder`;
  if (shot.framing === 'pov') return `${findChar(shot.subject2)?.name || 'their'} point of view`;
  const a = +shot.azimuth || 0, n = subjName(shot), side = a > 0 ? `${n}'s left` : `${n}'s right`, A = Math.abs(a);
  if (A <= 8) return short ? 'frontal' : `frontal to ${n}`;
  if (A <= 25) return `slightly off ${side}`;
  if (A <= 60) return short ? `¾ from ${side}` : `three-quarter view from ${side}`;
  if (A <= 115) return `profile from ${side}`;
  if (A <= 160) return `three-quarter from behind, ${side}`;
  return short ? 'from behind' : `from behind ${n}`;
}
function lensWord(mm) { return mm <= 18 ? 'ultra-wide lens, stretched perspective' : mm <= 28 ? 'wide lens' : mm <= 40 ? 'normal-wide lens' : mm <= 60 ? 'normal lens' : mm <= 100 ? 'short telephoto, compressed background' : 'long telephoto, flat compressed perspective'; }
function placeWord(sc) { if (!sc) return 'centred'; const x = sc[0] < 0.42 ? 'left third' : sc[0] > 0.58 ? 'right third' : 'centre'; return `${x}, eyes ${Math.round(sc[1] * 100)}% from the top`; }
function keyWord(L) { const a = Math.abs(+L.key_azimuth || 0), side = (+L.key_azimuth || 0) >= 0 ? 'left' : 'right'; return a < 15 ? 'key light from the front (butterfly)' : a < 70 ? `Rembrandt-style key from the subject's ${side}` : a < 115 ? `split light from the subject's ${side}` : `edge light from behind, ${side}`; }
function tempWord(k) { return k < 3600 ? 'warm tungsten' : k < 5000 ? 'neutral white' : 'cool daylight'; }

// ---------------------------------------------------------------- shot list + thumbs
const thumbs = new Map();
let thumbQueue = [], thumbBusy = false;
function thumbKey(s) { return JSON.stringify([state.packet.world, state.packet.light, s.camera && s.camera.start, $('#flatToggle')?.checked]); }
function queueThumbs() {
  thumbQueue = state.packet.shots.filter(s => s.camera && thumbs.get(s.id)?.key !== thumbKey(s)).map(s => s.id);
  if (!thumbBusy) pumpThumbs();
}
function pumpThumbs() {
  const id = thumbQueue.shift();
  if (!id) { thumbBusy = false; return; }
  thumbBusy = true;
  setTimeout(() => {
    const s = state.packet.shots.find(x => x.id === id);
    if (s && s.camera) { const url = renderStill(s, null, 256); thumbs.set(id, { key: thumbKey(s), url }); const img = document.querySelector(`li[data-id="${CSS.escape(id)}"] img`); if (img) img.src = url; }
    pumpThumbs();
  }, 16);
}
function renderShotList() {
  const ol = $('#shotList'); ol.replaceChildren();
  for (const s of state.packet.shots) {
    const li = el('li', { 'data-id': s.id, 'aria-current': s.id === state.shotId ? 'true' : 'false', onclick: () => selectShot(s.id) },
      el('img', { alt: '', src: thumbs.get(s.id)?.url || 'data:,' }),
      el('div', { class: 'meta' }, el('span', { class: 'id', text: s.id }), el('span', { class: 't', text: s.title || s.action || '' })),
      el('div', { class: 'spec', text: `${s.size} · ${s.framing.replace('_', ' ')} · ${s.lens} mm · ${s.duration}s` }));
    li.querySelector('img').style.aspectRatio = String(aspect());
    ol.append(li);
  }
  queueThumbs();
}
function selectShot(id) { state.shotId = id; state.t = 0; state.gallery = null; renderShotList(); drawViewfinder(); drawPlan(); renderInspector(); }

// ---------------------------------------------------------------- change plumbing
let saveTimer = null;
function changed(opts = {}) {
  solveAll();
  renderShotList();
  drawViewfinder(); drawPlan();
  if (!opts.quiet) renderInspector();
  renderRail();
  $('#projTitle').value = state.packet.project.title;
  clearTimeout(saveTimer); saveTimer = setTimeout(save, 1200);
}
function updateHud() {
  const h = state.hud, parts = [];
  if (h.solve != null) parts.push(`solve <b>${h.solve.toFixed(1)} ms</b>`);
  if (h.frame != null) parts.push(`frame <b>${h.frame.toFixed(1)} ms</b>`);
  if (h.vis != null) parts.push(`sight lines <b>${h.vis.toFixed(1)} ms</b>`);
  if (h.thumbs) parts.push(`gallery <b>${h.thumbs.n} in ${Math.round(h.thumbs.ms)} ms</b>`);
  if (h.ai) parts.push(`Claude <b>${h.ai.s.toFixed(1)} s</b> (${h.ai.what})`);
  $('#hud').innerHTML = parts.join(' · ');
}
function renderRail() {
  const rail = $('#rail'); rail.replaceChildren();
  const O = origins(), count = pre => Object.entries(O).filter(([k, v]) => v === 'you' && pre.some(p => k.startsWith(p))).length;
  const n = { story: count(['project:']), world: count(['world:', 'obj:']), blocking: count(['char:']), camera: count(['shot:']), light: count(['light:']), cut: 0, deliver: 0 };
  const cutErr = cutIssues().filter(i => i.severity === 'error').length;
  STAGES.forEach(([id, label], i) => {
    rail.append(el('button', { 'aria-current': state.stage === id ? 'true' : 'false', title: n[id] ? `${n[id]} choices locked by you` : '', onclick: () => { state.stage = id; state.gallery = null; renderRail(); renderInspector(); } },
      el('span', { class: 'num', text: i + 1 }), label, n[id] ? el('span', { class: 'n', text: n[id] }) : null, id === 'cut' && cutErr ? el('span', { class: 'n warn', title: `${cutErr} cut${cutErr > 1 ? 's break' : ' breaks'} film grammar`, text: '!' + cutErr }) : null));
  });
}

// ---------------------------------------------------------------- inspector widgets
function lockBtn(key) {
  const o = origins()[key];
  return el('button', {
    class: 'lock', 'data-origin': o || 'none', title: o === 'you' ? 'Locked by you. Claude will not change it. Click to release.' : o === 'ai' ? 'Proposed by Claude. Click to lock it.' : 'Default. Click to lock.',
    'aria-label': o === 'you' ? 'Unlock' : 'Lock',
    onclick: () => { mark(key, o === 'you' ? null : 'you'); changed(); },
  });
}
function row(label, control, key) { return el('div', { class: 'row' }, el('label', { text: label }), control, key ? lockBtn(key) : el('span')); }
function select(value, options, onchange) {
  const s = el('select', { onchange: e => onchange(e.target.value) });
  for (const o of options) { const [v, t] = Array.isArray(o) ? o : [o, o]; s.append(el('option', { value: v, text: t, selected: String(v) === String(value) })); }
  return s;
}
function numIn(value, onchange, step = 0.1, attrs = {}) { return el('input', { type: 'number', step, value: value ?? '', ...attrs, onchange: e => onchange(e.target.value === '' ? null : +e.target.value) }); }
function textIn(value, onchange, attrs = {}) { return el('input', { type: 'text', value: value ?? '', ...attrs, onchange: e => onchange(e.target.value) }); }
function dropOverride(shot) {
  if (!shot.camera_override) return;
  delete shot.camera_override; mark(shotKey(shot, 'camera_override'), null);
  toast(`${shot.id}: back to Dable's solve (the Blender camera was replaced)`);
}
function setShot(shot, f, v, who = 'you') { if (v == null || v === '') delete shot[f]; else shot[f] = v; mark(shotKey(shot, f), who); if (CAM_FIELDS.includes(f)) dropOverride(shot); changed(); }
// Destructive buttons ask twice in place (the artifact frame refuses window.confirm).
function confirmBtn(label, again, act, cls = 'btn') {
  const b = el('button', { class: cls }, label);
  b.addEventListener('click', () => {
    if (b.dataset.armed) { act(); return; }
    b.dataset.armed = '1'; b.textContent = again; setTimeout(() => { if (b.isConnected) { delete b.dataset.armed; b.textContent = label; } }, 3500);
  });
  return b;
}
function busyNote(k, text) { return state.busy[k] ? el('p', { class: 'note' }, el('span', { class: 'spin' }), state.busy[k] === true ? text : state.busy[k]) : null; }
function claudeOff() { return el('p', { class: 'note warn', text: 'Claude is not reachable in this view, so the asking and searching steps are off. Every other part works; set the fields yourself or open the example.' }); }

// Galleries: options rendered from your own scene, so you choose by looking.
const GALLERIES = {
  size: { label: 'How much of them?', values: s => s.framing === 'insert' ? [] : ['WS', 'FS', 'MS', 'MCU', 'CU'], cap: v => [SIZE_PLAIN[v], v] },
  elevation: { label: 'Where is the camera, up or down?', values: () => ['high', 'slight_high', 'eye', 'low', 'worm'], cap: v => [ELEV_PLAIN[v], ELEV_WORDS[v]] },
  lens: { label: 'How does space feel?', values: () => [18, 35, 50, 85], cap: v => [`${v} mm`, lensWord(v)] },
  azimuth: { label: 'Where does the camera stand?', values: () => [-60, -25, 0, 25, 60, 150], cap: (v, s) => [azWord({ ...s, azimuth: v }, true), `${v}°`] },
  screen: { label: 'Where in the frame?', values: s => { const y = (s.screen || (s.camera && s.camera.start.screen) || [0.5, 0.4])[1]; return [[0.33, y], [0.5, y], [0.67, y]]; }, cap: v => [v[0] < 0.4 ? 'Left third' : v[0] > 0.6 ? 'Right third' : 'Centre', `x ${v[0]}`] },
  dutch: { label: 'Level or tilted?', values: () => [0, 8, 15, -15], cap: v => [v === 0 ? 'Level' : `Tilted ${Math.abs(v)}° ${v > 0 ? 'clockwise' : 'counter'}`, v === 0 ? '' : 'dutch angle'] },
  mood: { label: 'What does the light feel like?', light: true, values: () => ['high_key', 'natural', 'low_key', 'noir', 'silhouette'], cap: v => [MOOD_PLAIN[v], MOOD_WORDS[v]] },
  key_azimuth: { label: 'Where does the key light come from?', light: true, values: () => [0, 45, 90, 140], cap: v => [v === 0 ? 'Front' : v === 45 ? 'Rembrandt' : v === 90 ? 'Split' : 'Edge', keyWord({ key_azimuth: v })] },
  time_of_day: { label: 'What time is it?', world: true, values: () => ['morning', 'noon', 'golden', 'dusk', 'night', 'overcast'], cap: v => [v[0].toUpperCase() + v.slice(1), TOD_WORDS[v]] },
};
function variantPacket(param, value, shot) {
  const p = clone(state.packet); delete p._dable;
  const s = p.shots.find(x => x.id === shot.id);
  const G0 = GALLERIES[param];
  if (G0.light) p.light[param] = value;
  else if (G0.world) p.world[param] = value;
  else { s[param] = value; delete s.camera_override; if (param === 'elevation') { delete s.elevation_deg; delete s.level; } }
  return [p, s];
}
function currentValue(param, shot) {
  const G0 = GALLERIES[param];
  if (G0.light) return state.packet.light[param];
  if (G0.world) return state.packet.world[param];
  return shot[param] ?? (param === 'dutch' ? 0 : param === 'screen' ? shot.camera?.start.screen : undefined);
}
function galleryEl(param, shot, onPick, valuesOverride) {
  const G0 = GALLERIES[param]; if (!G0 || !shot) return null;
  const values = valuesOverride || G0.values(shot);
  if (!values.length) return el('p', { class: 'note', text: 'Not used for this kind of shot.' });
  const t0 = performance.now(), cur = JSON.stringify(currentValue(param, shot));
  const grid = el('div', { class: 'gallery' + (values.length % 3 === 0 && values.length !== 4 ? ' three' : '') });
  for (const v of values) {
    const [p, s] = variantPacket(param, v, shot);
    let src = 'data:,';
    try { src = renderStill(s, p, 360); } catch (e) { console.warn(e); }
    const [a, b] = G0.cap(v, shot);
    grid.append(el('button', { class: 'opt', 'aria-pressed': JSON.stringify(v) === cur ? 'true' : 'false', title: 'Use this', onclick: () => onPick(v) },
      el('img', { src, alt: a }), el('div', { class: 'cap' }, a, b ? el('small', { text: b }) : null)));
  }
  state.hud.thumbs = { n: values.length, ms: performance.now() - t0 }; updateHud();
  return grid;
}
function applyGalleryPick(param, value, shot, who = 'you') {
  const G0 = GALLERIES[param];
  if (G0.light) { state.packet.light[param] = value; mark(`light:${param}`, who); }
  else if (G0.world) { state.packet.world[param] = value; mark(`world:${param}`, who); }
  else { shot[param] = value; if (param === 'elevation') { delete shot.elevation_deg; delete shot.level; } mark(shotKey(shot, param), who); dropOverride(shot); }
  state.gallery = null; changed();
}
function showMe(param, shot) {
  return el('button', { class: 'mini', onclick: () => { state.gallery = state.gallery === param ? null : param; renderInspector(); } }, state.gallery === param ? 'Hide' : 'Show me');
}

// ---------------------------------------------------------------- Claude
function parseJSON(text) {
  if (!text) throw new Error('empty answer');
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('no JSON in answer');
  return JSON.parse(t.slice(a, b + 1));
}
async function askClaude(prompt, { what, tier = 'default', webSearch = false, images = null, key } = {}) {
  if (!caps.sample) throw Object.assign(new Error('Claude is not available here'), { code: 'unavailable' });
  const opts = { modelTier: tier };
  if (webSearch && caps.limits.webSearch) opts.webSearch = true;
  if (images && images.length && caps.limits.images) opts.images = images;
  if (key) opts.onText = ({ text }) => { state.busy[key] = `Receiving… ${text.length} characters`; const n = document.querySelector(`[data-busy="${key}"]`); if (n) n.textContent = state.busy[key]; };
  const t0 = performance.now();
  try {
    const r = await caps.sample(prompt, opts);
    state.hud.ai = { s: (performance.now() - t0) / 1000, what }; updateHud();
    return { json: parseJSON(r.text), sources: Array.isArray(r.sources) ? r.sources : [], text: r.text };
  } catch (e) {
    state.hud.ai = { s: (performance.now() - t0) / 1000, what: what + ' failed' }; updateHud();
    if (e && e.code === 'rate_limited') throw Object.assign(new Error('Claude is rate-limited right now. Wait a minute and try once more.'), { code: e.code });
    if (e && e.code === 'not_granted') throw Object.assign(new Error('Claude access was not granted for this page.'), { code: e.code });
    throw e;
  }
}
async function run(key, fn) {
  if (state.busy[key]) return;
  state.busy[key] = true; renderInspector();
  try { await fn(); } catch (e) { console.warn(e); toast(e.message || 'That did not work'); }
  finally { delete state.busy[key]; renderInspector(); }
}
const SCHEMA = `{"project":{"title":"","logline":"","aspect":"16:9|2.39:1|1.85:1|4:3|1:1|9:16"},
"world":{"name":"","time_of_day":"${Object.keys(G.TIME_OF_DAY).join('|')}","sun_azimuth":deg,"ground":{"size":[x,y],"color":"#hex"},
 "objects":[{"id":"","name":"","kind":"${G.KINDS.join('|')}","size":[x,y,z],"position":[x,y,z],"rotation":deg,"color":"#hex"}],
 "characters":[{"id":"","name":"","height":m,"position":[x,y,0],"facing":deg,"pose":"${G.POSES.join('|')}","color":"#hex"}]},
"light":{"mood":"${Object.keys(G.MOODS).join('|')}","subject":"character id","key_azimuth":deg,"key_elevation":deg,"key_temp":kelvin,"rim":true},
"shots":[{"id":"S01","title":"","action":"what happens","intent":"why this shot","duration":s,"framing":"${FRAMINGS.join('|')}","subject":"id","subject2":"id",
 "size":"${Object.keys(G.SIZES).join('|')}","elevation":"${Object.keys(G.ELEVATIONS).join('|')}","azimuth":deg,"lens":mm,"screen":[x,y],"dutch":deg,"side":1,
 "move":{"type":"${MOVES.join('|')}","amount":0..1},"blocking":[{"char":"id","to":[x,y,0],"facing":deg}]}]}
Units: metres, Z up. position is an object's footprint centre on the floor. facing and rotation are degrees counter-clockwise from +X. A character faces what they look at.
azimuth: where the camera stands, degrees around the subject from their facing; 0 = in front, +40 = toward the subject's own left. screen: where the subject's eyes sit in frame, 0..1 from the top-left. side: which side of the line between subject and subject2 (two_shot, ots).
blocking (optional): who walks during the shot, from their mark to "to", ending facing "facing". Use move "follow" (camera travels with them) or "pan_with" (camera stays and turns) to keep a walking subject framed; a locked-off camera lets them walk out of frame.`;
function packetForPrompt() { const p = clone(state.packet); delete p._dable; for (const s of p.shots) delete s.camera; return JSON.stringify(p); }
function lockedList() { return Object.entries(origins()).filter(([, v]) => v === 'you').map(([k]) => k); }

async function interview(more) {
  const S = meta().script || '';
  if (!S.trim() && !state.packet.shots.length) { toast('Write a line or two about the film first'); return; }
  const depth = meta().depth || 5;
  const answered = Object.values(state.answers).map(a => `Q: ${a.ask}\nA: ${a.answer}`).join('\n');
  const prompt = `You are Dable's interviewer for a director planning a short 3D animated film that will be blocked in Blender. Find what is still undecided and ask only questions whose answers change the film.
Rules:
- Ask ${more ? 'a further' : 'at most'} ${depth} questions, most consequential first: stakes and characters before setting, setting before camera.
- Never make the director name camera or lighting jargon. If a question is about how something LOOKS (how much of a person we see, camera height, lens feel, where the camera stands, light mood, time of day), set "kind":"visual" and "visual_param" to one of size|elevation|lens|azimuth|mood|time_of_day|key_azimuth; Dable renders every option from the director's own scene so they choose by looking. Give option values in Dable's vocabulary (size: ${Object.keys(G.SIZES).join(',')}; elevation: ${Object.keys(G.ELEVATIONS).join(',')}; lens: number in mm; azimuth: number in degrees; mood: ${Object.keys(G.MOODS).join(',')}; time_of_day: ${Object.keys(G.TIME_OF_DAY).join(',')}; key_azimuth: degrees) and set "shot_id" to the shot it is about.
- 2 to 4 concrete options per question. Options must be genuinely different choices.
- Do not ask about anything in LOCKED or already answered.${more ? '\n- These are follow-ups: go one level more specific (performance beats, props that matter, what each shot must show).' : ''}
Reply with JSON only:
{"questions":[{"id":"q1","ask":"","why":"one short line: what this decides","kind":"choice|visual|text","visual_param":null,"shot_id":null,"options":[{"label":"","value":""}]}],"assumptions":["what you will assume unless told otherwise"]}

IDEA:
${S}

CURRENT PLAN:
${packetForPrompt()}

LOCKED (do not ask): ${JSON.stringify(lockedList())}
ALREADY ANSWERED:
${answered || '(none)'}`;
  const { json } = await askClaude(prompt, { what: 'questions', tier: 'quick', key: 'ask' });
  const qs = (Array.isArray(json.questions) ? json.questions : []).slice(0, 12).map((q, i) => ({
    id: String(q.id || `q${i}`) + '_' + Date.now().toString(36), ask: String(q.ask || ''), why: String(q.why || ''),
    kind: ['choice', 'visual', 'text'].includes(q.kind) ? q.kind : 'choice', visual_param: GALLERIES[q.visual_param] ? q.visual_param : null,
    shot_id: q.shot_id && state.packet.shots.some(s => s.id === q.shot_id) ? q.shot_id : null,
    options: (Array.isArray(q.options) ? q.options : []).slice(0, 6).map(o => ({ label: String(o.label ?? o.value ?? ''), value: o.value ?? o.label })),
  })).filter(q => q.ask);
  state.questions = more ? state.questions.concat(qs) : qs;
  state.notes = Array.isArray(json.assumptions) ? json.assumptions.map(String).slice(0, 10) : state.notes;
}
async function buildFromAnswers(decideRest) {
  const answered = Object.values(state.answers).map(a => `Q: ${a.ask}\nA: ${a.answer}`).join('\n');
  const prompt = `You are Dable's planner. Turn the director's idea and answers into a complete, shootable shot packet for a short 3D film.
- Keep every value listed in LOCKED exactly as it is in CURRENT PLAN (keys look like shot:S03:size, char:maya:position, light:mood).
- ${decideRest ? 'Decide everything still open yourself, with choices that serve the story.' : 'Fill only what the idea and answers settle; leave the rest as in CURRENT PLAN.'}
- Coverage an editor can cut: an establishing shot, singles and reverses that respect the 180-degree line (keep "side" consistent between subject pairs), inserts for props that matter. 4 to 12 shots unless the idea needs more.
- Lay the set out on a floor plan that fits the ground; keep characters 0.8 to 3 m apart when they talk; give every story-relevant prop an object.
- Shot sizes, angles and lenses should express intent (state it in "intent").
Reply with JSON only in this shape, plus "notes": ["assumptions you made"]:
${SCHEMA}

IDEA:
${meta().script || '(see plan)'}

ANSWERS:
${answered || '(none)'}

CURRENT PLAN:
${packetForPrompt()}

LOCKED: ${JSON.stringify(lockedList())}`;
  const { json } = await askClaude(prompt, { what: 'plan', tier: 'default', key: 'build' });
  const notes = Array.isArray(json.notes) ? json.notes.map(String) : [];
  delete json.notes;
  mergeProposal(json);
  state.notes = notes.slice(0, 12);
  state.questions = state.questions.filter(q => !state.answers[q.id]);
  changed();
  toast(`Plan updated: ${state.packet.shots.length} shots. Your locked choices were kept.`);
}
async function findShotRefs(shot) {
  const c = shot.camera?.start;
  const desc = `${SIZE_WORDS[shot.size]}, ${elevWord(shot)}, ${azWord(shot)}, ${shot.lens} mm (${lensWord(shot.lens)}), ${shot.move ? MOVE_WORDS[shot.move.type] : 'static camera'}${shot.dutch ? `, dutch angle ${shot.dutch}°` : ''}, ${MOOD_WORDS[state.packet.light.mood]}, ${TOD_WORDS[state.packet.world.time_of_day]}`;
  const prompt = `Find real film shots a director can look at for this setup. Search the web: shot libraries (shot.cafe, film-grab.com, eyecannndy.com), cinematography articles and breakdowns.
Shot: ${desc}. ${c ? `Camera ${r2(c.position[2])} m high, ${r2(c.distance)} m from the subject.` : ''}
Story moment: ${shot.action || shot.title || '(not given)'}. Intent: ${shot.intent || '(not given)'}.
Reply with JSON only: {"refs":[{"film":"","year":"","url":"https://…","what":"what to look at: framing, angle, lens, light","match":"why it matches this shot"}],"search_terms":["3 short image-search phrases"]}
Only include URLs you actually found in search results. 3 to 6 refs.`;
  const r = await askClaude(prompt, { what: 'references', webSearch: true, key: 'refs' });
  state.refs[shot.id] = { refs: (r.json.refs || []).slice(0, 8), terms: (r.json.search_terms || []).slice(0, 4).map(String), sources: r.sources.slice(0, 10), searched: !!caps.limits.webSearch };
}
async function findModels(o) {
  const prompt = `Find downloadable 3D models for "${o.name}" (a ${o.kind}, about ${o.size.map(r2).join(' × ')} m) for the set "${state.packet.world.name}". Search the web. Prefer free sources that import into Blender: Poly Haven (CC0), BlenderKit free, Sketchfab downloadable, Fab free, Smithsonian 3D, NASA 3D Resources.
Reply with JSON only: {"models":[{"title":"","site":"","url":"https://…","license":"as stated on the page, or unknown","format":"glb|fbx|blend|obj|usd|unknown","polyhaven_id":"the id if the URL is polyhaven.com/a/<id>, else null","why":""}],"image_to_3d":"one sentence: would generating it from a picture (Hunyuan3D, TRELLIS.2) beat these, and what to watch for"}
Only include URLs you actually found. 3 to 6 models.`;
  const r = await askClaude(prompt, { what: '3D models', webSearch: true, key: 'models' });
  state.models[o.id] = { models: (r.json.models || []).slice(0, 8), i23: String(r.json.image_to_3d || ''), sources: r.sources.slice(0, 10) };
}
async function findPlaceRefs() {
  const w = state.packet.world;
  const prompt = `Find real photographs and film stills of this setting for a director's look book. Search the web.
Setting: ${w.name}, ${TOD_WORDS[w.time_of_day]}. Film: ${state.packet.project.logline || state.packet.project.title}. Objects in it: ${objs().map(o => o.name).join(', ') || 'none yet'}.
Reply with JSON only: {"refs":[{"film":"title of the page, film or photographer","year":"","url":"https://…","what":"what to take from it: palette, scale, props, light","match":""}],"search_terms":["3 short image-search phrases"],"props":["objects such a place usually has that the set is missing"]}
Only URLs you actually found. 3 to 6 refs.`;
  const r = await askClaude(prompt, { what: 'place references', webSearch: true, key: 'place' });
  state.refs.__place = { refs: (r.json.refs || []).slice(0, 8), terms: (r.json.search_terms || []).slice(0, 4).map(String), props: (r.json.props || []).slice(0, 8).map(String), sources: r.sources.slice(0, 10), searched: !!caps.limits.webSearch };
}
async function blobOfUrl(url) { return (await fetch(url)).blob(); }
async function matchStill(shot, pinUrl) {
  if (!caps.limits.images) throw new Error('Image reading is not available in this view');
  const blob = await blobOfUrl(pinUrl);
  const prompt = `Estimate the camera setup of this film still so it can be rebuilt in 3D. Judge perspective lines, how much of the person is in frame, background compression, and where the light falls.
Reply with JSON only: {"size":"${Object.keys(G.SIZES).join('|')}","elevation":"${Object.keys(G.ELEVATIONS).join('|')}","elevation_deg":number,"lens_mm":number,"azimuth":number (degrees the camera stands off the subject's facing, + toward the subject's own left, 0 frontal),"screen":[x,y] (main subject's eyes, 0..1 from the top-left),"dutch":number,"framing":"${FRAMINGS.join('|')}","light":{"mood":"${Object.keys(G.MOODS).join('|')}","key_azimuth":number,"time_of_day":"${Object.keys(G.TIME_OF_DAY).join('|')}"},"confidence":0..1,"notes":"what you are unsure of"}`;
  const { json } = await askClaude(prompt, { what: 'match still', images: [blob], key: 'match' });
  const est = {
    size: pick(json.size, Object.keys(G.SIZES), shot.size), elevation_deg: clamp(num(json.elevation_deg, G.ELEVATIONS[json.elevation] ?? 0), -89, 89),
    lens: clamp(num(json.lens_mm, shot.lens), 10, 300), azimuth: clamp(num(json.azimuth, 0), -180, 180),
    screen: Array.isArray(json.screen) ? vec(json.screen, 2, [0.5, 0.4]).map(v => clamp(v, 0.04, 0.96)) : shot.screen, dutch: clamp(num(json.dutch, 0), -45, 45),
  };
  const nearLens = G.LENSES.reduce((a, b) => Math.abs(b - est.lens) < Math.abs(a - est.lens) ? b : a);
  const variants = [
    { label: 'Claude’s read', set: est },
    { label: 'Longer lens', set: { ...est, lens: G.LENSES[Math.min(G.LENSES.length - 1, G.LENSES.indexOf(nearLens) + 1)] } },
    { label: 'Lower camera', set: { ...est, elevation_deg: est.elevation_deg - 12 } },
    { label: 'Higher camera', set: { ...est, elevation_deg: est.elevation_deg + 12 } },
  ];
  state.matched = { shotId: shot.id, variants, json, pin: pinUrl };
}
async function proposeConformPoints(shot) {
  const cf = state.conform; if (!cf.canvas) return;
  const blob = await new Promise(res => cf.canvas.toBlob(res, 'image/jpeg', 0.9));
  const anchor = anchorKind(shot) === 'feet' ? 'the point on the floor midway between the feet' : 'the base of the neck (the notch between the collarbones)';
  const prompt = `In this frame, find the main subject (${subjName(shot)}). Give positions as fractions of the image width and height from the top-left.
Reply with JSON only: {"eyes":[x,y] (midpoint between the eyes),"anchor":[x,y] (${anchor}),"visible":true,"notes":""}`;
  const { json } = await askClaude(prompt, { what: 'find points', tier: 'quick', images: [blob], key: 'pts' });
  if (Array.isArray(json.eyes) && Array.isArray(json.anchor)) cf.pts = [vec(json.eyes, 2, [0.5, 0.4]), vec(json.anchor, 2, [0.5, 0.6])];
}

// ---------------------------------------------------------------- references UI
const qs = s => encodeURIComponent(s);
function searchLinks(terms) {
  const t = terms[0] || '';
  return el('div', { class: 'linkrow' },
    link(`https://www.google.com/search?tbm=isch&q=${qs(t)}`, 'Google Images'),
    link(`https://www.google.com/search?q=${qs('site:shot.cafe ' + t)}`, 'shot.cafe'),
    link(`https://www.google.com/search?q=${qs('site:film-grab.com ' + t)}`, 'FilmGrab'),
    link(`https://www.google.com/search?q=${qs('site:eyecannndy.com ' + t)}`, 'Eyecannndy'),
    link(`https://www.google.com/search?tbm=isch&q=${qs(t + ' film still')}`, 'Film stills'),
    link(`https://www.google.com/search?q=${qs(t + ' cinematography breakdown')}`, 'Google: breakdowns'),
    link(`https://www.youtube.com/results?search_query=${qs(t + ' shot breakdown')}`, 'YouTube'));
}
function shotTerms(shot) { return [`${SIZE_WORDS[shot.size].split(',')[0]} ${ELEV_WORDS[shot.elevation]?.split(',')[0] || ''} ${lensWord(shot.lens).split(',')[0]} ${state.packet.light.mood.replace('_', ' ')}`.replace(/\s+/g, ' ').trim()]; }
function refList(R) {
  if (!R) return null;
  const box = el('div', { class: 'refs' });
  if (!R.searched) box.append(el('p', { class: 'note warn', text: 'Web search is off in this view, so these come from Claude’s memory. Check each link before trusting it.' }));
  for (const r of R.refs) {
    box.append(el('div', { class: 'ref' }, el('div', { class: 'h', text: [r.film, r.year].filter(Boolean).join(' · ') || 'Reference' }),
      r.what ? el('div', { class: 's', text: r.what }) : null, r.match ? el('div', { class: 's', text: r.match }) : null, el('div', { class: 'u' }, link(r.url))));
  }
  if (R.terms && R.terms.length) { box.append(el('div', { class: 'note', text: 'Image searches:' })); for (const t of R.terms) box.append(searchLinks([t])); }
  if (R.sources && R.sources.length) box.append(el('details', {}, el('summary', { text: `Sources Claude read (${R.sources.length})` }), ...R.sources.map(s => el('div', { class: 'u' }, link(s.url, s.title || s.url)))));
  return box;
}
function pinsEl(key, onMatch) {
  const pins = state.pins[key] || (state.pins[key] = []);
  const input = el('input', { type: 'file', accept: 'image/*', multiple: true, style: 'display:none', onchange: e => addPins(key, e.target.files) });
  const drop = el('div', { class: 'drop', tabindex: 0, onclick: () => input.click(), onkeydown: e => { if (e.key === 'Enter') input.click(); } },
    'Drop or paste pictures here (drag them straight from Google Images), or click to choose');
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', async e => {
    e.preventDefault(); drop.classList.remove('over');
    if (e.dataTransfer.files.length) return addPins(key, e.dataTransfer.files);
    toast('That came in as a web address, not a picture. Save the image or copy it, then paste or drop the file.');
  });
  const grid = el('div', { class: 'pins' });
  for (const u of pins) grid.append(el('div', { class: 'pin' }, el('img', { src: u, alt: 'Reference' }),
    el('button', { class: 'mini', title: 'Remove', onclick: () => { state.pins[key] = pins.filter(x => x !== u); URL.revokeObjectURL(u); renderInspector(); } }, '×'),
    onMatch ? el('button', { class: 'mini', style: 'position:absolute;left:3px;bottom:3px', disabled: !caps.sample || !caps.limits.images, title: 'Claude estimates the camera, then you pick from renders', onclick: () => onMatch(u) }, 'Match this') : null));
  return el('div', {}, input, drop, grid);
}
function addPins(key, files) {
  const list = state.pins[key] || (state.pins[key] = []);
  for (const f of files) if (f.type.startsWith('image/') && list.length < 9) list.push(URL.createObjectURL(f));
  renderInspector();
}
document.addEventListener('paste', e => {
  const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
  if (!files.length || /INPUT|TEXTAREA/.test(document.activeElement?.tagName || '')) return;
  const key = state.stage === 'world' ? '__place' : (curShot()?.id || '__place');
  addPins(key, files); toast('Picture pinned');
});

// ---------------------------------------------------------------- stages
function renderInspector() {
  if (!state.packet) return;
  const box = $('#inspector'); const y = box.scrollTop; box.replaceChildren();
  const f = { story: stageStory, world: stageWorld, blocking: stageBlocking, camera: stageCamera, light: stageLight, cut: stageCut, deliver: stageDeliver }[state.stage];
  box.append(...f().filter(Boolean));
  box.scrollTop = y;
}

function stageStory() {
  const M = meta(), out = [];
  out.push(el('h2', { text: 'Story' }), el('p', { class: 'lede', text: 'Write the idea however it comes. Dable asks only what changes the film, shows you the options it can draw, and never overrides what you lock.' }));
  const ta = el('textarea', { class: 'script', placeholder: 'A rooftop at dusk. Maya tells her brother she is leaving the city…', oninput: e => { M.script = e.target.value; clearTimeout(saveTimer); saveTimer = setTimeout(save, 1200); } });
  ta.value = M.script || '';
  out.push(ta);
  const tools = el('div', { class: 'btns' });
  if (caps.dictation) {
    const mic = el('button', { class: 'mini' }, 'Speak');
    mic.addEventListener('click', () => {
      const d = caps.dictation;
      if (mic.dataset.on) { d.stop().catch(() => {}); return; }
      d.onFinal(({ text }) => { M.script = ((M.script || '') + ' ' + text).trim(); ta.value = M.script; });
      d.onState(({ state: st }) => { mic.dataset.on = st === 'listening' ? '1' : ''; mic.textContent = st === 'listening' ? 'Stop' : 'Speak'; if (st !== 'listening') save(); });
      d.start().catch(err => { if (err && err.code === 'not_granted') mic.remove(); });
    });
    tools.append(mic);
  }
  tools.append(el('span', { class: 'note', text: 'Questions per round:' }), ...[3, 5, 8].map(n => el('button', { class: 'chip', 'aria-pressed': (M.depth || 5) === n ? 'true' : 'false', onclick: () => { M.depth = n; renderInspector(); } }, String(n))));
  out.push(tools);
  if (!caps.sample) out.push(claudeOff());
  out.push(el('div', { class: 'btns' },
    el('button', { class: 'btn primary', disabled: !caps.sample || state.busy.ask, onclick: () => run('ask', () => interview(false)) }, 'Interview me'),
    el('button', { class: 'btn', disabled: !caps.sample || state.busy.ask || !state.questions.length, onclick: () => run('ask', () => interview(true)) }, 'Ask me more'),
    el('button', { class: 'btn', disabled: !caps.sample || state.busy.build, onclick: () => run('build', () => buildFromAnswers(true)) }, 'Decide the rest')));
  if (state.busy.ask) out.push(el('p', { class: 'note', 'data-busy': 'ask' }, el('span', { class: 'spin' }), 'Reading your idea…'));
  for (const q of state.questions) out.push(questionEl(q));
  const nAns = Object.keys(state.answers).length;
  if (state.questions.length) out.push(el('div', { class: 'btns' }, el('button', { class: 'btn primary', disabled: !nAns || state.busy.build, onclick: () => run('build', () => buildFromAnswers(false)) }, `Build the plan from ${nAns} answer${nAns === 1 ? '' : 's'}`)));
  if (state.busy.build) out.push(el('p', { class: 'note', 'data-busy': 'build' }, el('span', { class: 'spin' }), 'Laying out the set and shots…'));
  if (state.notes.length) out.push(el('h3', { text: 'What Claude assumed' }), el('ul', { class: 'note' }, ...state.notes.map(n => el('li', { text: n }))));
  out.push(el('h3', {}, 'Film', el('span', { class: 'aside', text: 'red dot = yours, dashed = Claude’s proposal' })));
  const P = state.packet.project;
  out.push(row('Title', textIn(P.title, v => { P.title = v; mark('project:title', 'you'); changed(); }), 'project:title'));
  out.push(row('Logline', textIn(P.logline, v => { P.logline = v; mark('project:logline', 'you'); changed(); }), 'project:logline'));
  out.push(row('Frame', select(P.aspect, Object.keys(G.ASPECTS), v => { P.aspect = v; P.resolution = [1280, Math.round(1280 / G.ASPECTS[v] / 2) * 2]; mark('project:aspect', 'you'); vfSize = layoutViewport(); changed(); }), 'project:aspect'));
  const file = el('input', { type: 'file', accept: '.json,application/json', style: 'display:none', onchange: async e => { try { const p = JSON.parse(await e.target.files[0].text()); loadPacket(p); toast('Packet opened'); } catch { toast('That file is not a Dable packet'); } } });
  out.push(el('details', {}, el('summary', { text: 'Start over or open a file' }), el('div', { class: 'btns' }, file,
    el('button', { class: 'btn', onclick: () => file.click() }, 'Open a packet (.json)'),
    confirmBtn('Example: The Last Stair', 'Replace my plan? Click again', () => { const p = clone(EXAMPLE); p._dable = { origin: {}, script: EXAMPLE_SCRIPT }; loadPacket(p); }),
    confirmBtn('Blank', 'Clear everything? Click again', () => loadPacket(blankPacket())))));
  return out;
}
function questionEl(q) {
  const ans = state.answers[q.id];
  const setAns = (answer, value) => {
    state.answers[q.id] = { ask: q.ask, answer: String(answer) };
    if (q.kind === 'visual' && q.visual_param && value !== undefined) {
      const shot = state.packet.shots.find(s => s.id === q.shot_id) || curShot();
      if (shot) { const G0 = GALLERIES[q.visual_param]; const v = (q.visual_param === 'lens' || q.visual_param === 'azimuth' || q.visual_param === 'key_azimuth') ? num(value, 0) : value; if (G0.light || G0.world || shot) applyGalleryPick(q.visual_param, v, shot); return; }
    }
    renderInspector();
  };
  const box = el('div', { class: 'q' + (ans ? ' done' : '') }, el('div', { class: 'ask', text: q.ask }), q.why ? el('div', { class: 'why', text: q.why }) : null);
  const shot = state.packet.shots.find(s => s.id === q.shot_id) || curShot();
  if (q.kind === 'visual' && q.visual_param && shot) {
    const G0 = GALLERIES[q.visual_param];
    let values = q.options.map(o => (q.visual_param === 'lens' || q.visual_param === 'azimuth' || q.visual_param === 'key_azimuth') ? num(o.value, NaN) : o.value).filter(v => v === v && v != null);
    if (q.visual_param === 'size') values = values.filter(v => G.SIZES[v]);
    if (!values.length) values = G0.values(shot);
    if (shot.id !== curShot()?.id) box.append(el('div', { class: 'why', text: `Rendered as ${shot.id}` }));
    box.append(galleryEl(q.visual_param, shot, v => setAns(q.options.find(o => String(o.value) === String(v))?.label || v, v), values));
  } else if (q.options.length) {
    box.append(el('div', { class: 'chips' }, ...q.options.map(o => el('button', { class: 'chip', 'aria-pressed': ans && ans.answer === o.label ? 'true' : 'false', onclick: () => setAns(o.label) }, o.label))));
  }
  box.append(el('input', { class: 'field', placeholder: 'Or say it your way…', value: ans && !q.options.some(o => o.label === ans.answer) ? ans.answer : '', onchange: e => e.target.value.trim() && setAns(e.target.value.trim()) }));
  return box;
}

function itemEditor(kind, it) {
  const tag = kind === 'obj' ? 'obj' : 'char', K = f => `${tag}:${it.id}:${f}`;
  const set = (f, v) => { it[f] = v; mark(K(f), 'you'); changed({ world: true }); };
  const out = [];
  out.push(row('Name', textIn(it.name, v => set('name', v)), K('name')));
  if (kind === 'obj') {
    out.push(row('Kind', select(it.kind, G.KINDS, v => set('kind', v)), K('kind')));
    out.push(row('Size m', el('div', { class: 'pair' }, ...[0, 1, 2].map(i => numIn(it.size[i], v => { const s = it.size.slice(); s[i] = clamp(num(v, 1), 0.01, 200); set('size', s); }, 0.05))), K('size')));
    out.push(row('Turn °', numIn(it.rotation, v => set('rotation', num(v, 0)), 5), K('rotation')));
  } else {
    out.push(row('Height m', numIn(it.height, v => set('height', clamp(num(v, 1.75), 0.4, 2.6)), 0.01), K('height')));
    out.push(row('Pose', select(it.pose, G.POSES, v => set('pose', v)), K('pose')));
    out.push(row('Facing °', numIn(it.facing, v => set('facing', num(v, 0)), 5), K('facing')));
    out.push(el('div', { class: 'linkrow', style: 'margin-left:104px' }, link(`https://www.google.com/search?tbm=isch&q=${qs(it.name + ' character costume reference ' + state.packet.world.name)}`, 'Google Images: look'), link(`https://www.google.com/search?tbm=isch&q=${qs(it.pose.replace('_', ' ') + ' pose reference full body')}`, 'Pose reference')));
  }
  out.push(row('Place m', el('div', { class: 'pair' }, ...[0, 1, 2].map(i => numIn(it.position[i], v => { const p = it.position.slice(); p[i] = num(v, 0); set('position', p); }, 0.05))), K('position')));
  out.push(row('Colour', el('input', { type: 'color', value: it.color, onchange: e => set('color', e.target.value) }), K('color')));
  return out;
}
function modelsEl(o) {
  const out = [];
  const name = o.name;
  out.push(el('h3', {}, '3D model', el('span', { class: 'aside', text: o.asset ? 'Blender will swap the greybox for it' : 'greybox for now' })));
  out.push(el('div', { class: 'linkrow' },
    link(`https://sketchfab.com/search?q=${qs(name)}&type=models&features=downloadable`, 'Sketchfab (downloadable)'),
    link(`https://www.google.com/search?q=${qs('site:polyhaven.com/a ' + name)}`, 'Poly Haven (CC0)'),
    link(`https://www.google.com/search?q=${qs('site:blenderkit.com ' + name)}`, 'BlenderKit'),
    link(`https://www.google.com/search?tbm=isch&q=${qs(name + ' 3d model')}`, 'Google Images'),
    link(`https://www.google.com/search?q=${qs(name + ' free 3d model glb OR fbx OR blend download')}`, 'Google: free downloads'),
    link(`https://www.google.com/search?tbm=isch&q=${qs(name + ' product photo white background')}`, 'Photo for image-to-3D')));
  out.push(el('div', { class: 'btns' }, el('button', { class: 'btn', disabled: !caps.sample || state.busy.models, onclick: () => run('models', () => findModels(o)) }, 'Find models on the web')));
  if (state.busy.models) out.push(el('p', { class: 'note', 'data-busy': 'models' }, el('span', { class: 'spin' }), 'Searching model libraries…'));
  const M = state.models[o.id];
  if (M) {
    for (const m of M.models) {
      const ph = typeof m.polyhaven_id === 'string' && /^[A-Za-z0-9_-]{2,64}$/.test(m.polyhaven_id) ? m.polyhaven_id : null;
      out.push(el('div', { class: 'ref' }, el('div', { class: 'h', text: m.title || 'Model' }), el('div', { class: 's', text: [m.site, m.license, m.format].filter(Boolean).join(' · ') }),
        m.why ? el('div', { class: 's', text: m.why }) : null, el('div', { class: 'u' }, link(m.url)),
        ph ? el('button', { class: 'mini', onclick: () => { o.asset = { polyhaven: ph, res: '1k' }; mark(`obj:${o.id}:asset`, 'you'); changed({ world: true }); toast('Blender will download it from Poly Haven and fit it to the greybox'); } }, 'Use in Blender') : null));
    }
    if (M.i23) out.push(el('p', { class: 'note', text: 'From a picture instead: ' + M.i23 }));
    if (M.sources.length) out.push(el('details', {}, el('summary', { text: `Sources (${M.sources.length})` }), ...M.sources.map(s => el('div', { class: 'u' }, link(s.url, s.title || s.url)))));
  }
  out.push(row('Model file', textIn(o.asset?.file || (o.asset?.polyhaven ? `polyhaven:${o.asset.polyhaven}` : ''), v => {
    v = v.trim();
    if (!v) delete o.asset; else if (v.startsWith('polyhaven:')) o.asset = { polyhaven: v.slice(10), res: '1k' }; else o.asset = { file: v, fit: o.asset?.fit || 'contain' };
    mark(`obj:${o.id}:asset`, 'you'); changed({ world: true });
  }, { placeholder: 'chair.glb next to the kit, or polyhaven:ID' }), `obj:${o.id}:asset`));
  if (o.asset && !o.asset.polyhaven) out.push(row('Fit', select(o.asset.fit || 'contain', [['contain', 'Fit inside the box'], ['height', 'Match height'], ['none', 'Keep its own size']], v => { o.asset.fit = v; changed({ world: true }); })));
  out.push(el('p', { class: 'note', text: 'From a picture: Hunyuan3D and TRELLIS.2 turn one image into a mesh. Use them for props, not faces; the hidden side is guessed and the scale is arbitrary, so Dable rescales the result to this box.' }),
    el('div', { class: 'linkrow' }, link('https://github.com/microsoft/TRELLIS.2', 'TRELLIS.2'), link('https://github.com/Tencent-Hunyuan/Hunyuan3D-2.1', 'Hunyuan3D 2.1')));
  return out;
}
function stageWorld() {
  const w = state.packet.world, out = [], shot = curShot();
  out.push(el('h2', { text: 'World' }), el('p', { class: 'lede', text: 'The place, its props and the time of day. Real models can replace any box later without moving a single camera.' }));
  out.push(row('Set', textIn(w.name, v => { w.name = v; mark('world:name', 'you'); changed(); }), 'world:name'));
  out.push(row('Time', select(w.time_of_day, Object.keys(G.TIME_OF_DAY), v => { w.time_of_day = v; mark('world:time_of_day', 'you'); changed(); }), 'world:time_of_day'));
  out.push(el('div', { class: 'btns' }, showMe('time_of_day', shot)));
  if (state.gallery === 'time_of_day') out.push(galleryEl('time_of_day', shot, v => applyGalleryPick('time_of_day', v, shot)));
  out.push(row('Sun from °', numIn(w.sun_azimuth, v => { w.sun_azimuth = num(v, 210); mark('world:sun_azimuth', 'you'); changed(); }, 5), 'world:sun_azimuth'));
  out.push(row('Floor m', el('div', { class: 'pair' }, ...[0, 1].map(i => numIn(w.ground.size[i], v => { w.ground.size[i] = clamp(num(v, 20), 2, 400); changed(); }, 1)), el('input', { type: 'color', value: w.ground.color, onchange: e => { w.ground.color = e.target.value; changed(); } }))));
  out.push(el('h3', {}, 'Props and set pieces', el('span', { class: 'aside', text: `${objs().length}` })));
  for (const o of objs()) {
    out.push(el('div', { class: 'list-item', 'aria-current': state.sel?.id === o.id ? 'true' : 'false' },
      el('div', { onclick: () => { state.sel = { type: 'obj', id: o.id }; renderInspector(); drawPlan(); }, style: 'cursor:pointer' }, el('div', { class: 'nm', text: o.name }), el('div', { class: 'sub', text: `${o.kind} · ${o.size.map(r2).join('×')} m${o.asset ? ' · model' : ''}` })),
      el('button', { class: 'mini', title: 'Delete', onclick: () => { state.packet.world.objects = objs().filter(x => x !== o); changed(); } }, '×')));
    if (state.sel?.id === o.id) out.push(...itemEditor('obj', o), ...modelsEl(o));
  }
  const kindSel = select('box', G.KINDS, () => {});
  out.push(el('div', { class: 'btns' }, kindSel, el('button', { class: 'btn', onclick: () => {
    const k = kindSel.value, id = slug(k + '_' + (objs().length + 1), 'obj');
    const sizes = { table: [1.4, 0.8, 0.75], chair: [0.5, 0.5, 0.9], sofa: [2, 0.9, 0.85], bed: [2, 1.6, 0.6], door: [1, 0.2, 2.1], window: [1.2, 0.15, 1.3], tree: [2.5, 2.5, 6], lamp: [0.4, 0.4, 1.8], car: [1.9, 4.5, 1.5], wall: [4, 0.2, 2.6], building: [8, 8, 12], stairs: [1.2, 3, 1.6] };
    objs().push({ id, name: k[0].toUpperCase() + k.slice(1), kind: k, size: sizes[k] || [1, 1, 1], position: [0, 0, 0], rotation: 0, color: '#9a958c' });
    state.sel = { type: 'obj', id }; mark(`obj:${id}:kind`, 'you'); changed();
  } }, '+ Add')));
  out.push(el('h3', { text: 'References for this place' }));
  out.push(el('div', { class: 'btns' }, el('button', { class: 'btn', disabled: !caps.sample || state.busy.place, onclick: () => run('place', findPlaceRefs) }, 'Search the web')));
  if (state.busy.place) out.push(el('p', { class: 'note', 'data-busy': 'place' }, el('span', { class: 'spin' }), 'Searching…'));
  out.push(searchLinks([`${w.name} ${TOD_WORDS[w.time_of_day]}`]));
  const R = state.refs.__place;
  if (R) { out.push(refList(R)); if (R.props?.length) out.push(el('p', { class: 'note', text: 'Often in a place like this: ' + R.props.join(', ') })); }
  out.push(pinsEl('__place'));
  return out;
}
function stageBlocking() {
  const out = [];
  out.push(el('h2', { text: 'Blocking' }), el('p', { class: 'lede', text: 'Who stands where, and which way they look. Drag on the plan; every camera re-solves around them as you move.' }));
  for (const c of chars()) {
    out.push(el('div', { class: 'list-item', 'aria-current': state.sel?.id === c.id ? 'true' : 'false' },
      el('div', { onclick: () => { state.sel = { type: 'char', id: c.id }; renderInspector(); drawPlan(); }, style: 'cursor:pointer' }, el('div', { class: 'nm', text: c.name }), el('div', { class: 'sub', text: `${c.pose.replace('_', ' ')} · ${c.height} m · facing ${Math.round(c.facing)}°` })),
      el('button', { class: 'mini', title: 'Delete', onclick: () => { state.packet.world.characters = chars().filter(x => x !== c); state.packet = normalize(state.packet); changed(); } }, '×')));
    if (state.sel?.id === c.id) out.push(...itemEditor('char', c));
  }
  out.push(el('div', { class: 'btns' }, el('button', { class: 'btn', onclick: () => {
    const n = chars().length + 1, id = slug('person_' + n, 'p');
    chars().push({ id, name: `Person ${n}`, height: 1.72, position: [n * 0.8 - 1, 0, 0], facing: 90, pose: 'stand', color: ['#b5533c', '#3c6db5', '#c9a13b', '#4f9a62', '#8a55b0'][n % 5] });
    state.sel = { type: 'char', id }; changed();
  } }, '+ Person')));
  const shot = curShot();
  if (shot) {
    out.push(el('h3', {}, `Moves in ${shot.id}`, el('span', { class: 'aside', text: 'from the mark to a new spot, over the shot' })));
    const setB = bl => { if (bl.length) shot.blocking = bl; else delete shot.blocking; mark(shotKey(shot, 'blocking'), 'you'); changed(); };
    for (const c of chars()) {
      const b = (shot.blocking || []).find(x => x.char === c.id);
      out.push(el('div', { class: 'row' }, el('label', { text: c.name }),
        el('div', { class: 'pair' }, el('button', { class: 'chip', 'aria-pressed': b ? 'false' : 'true', onclick: () => setB((shot.blocking || []).filter(x => x.char !== c.id)) }, 'Stays'),
          el('button', { class: 'chip', 'aria-pressed': b ? 'true' : 'false', onclick: () => { if (b) return; const f = rad(c.facing); setB((shot.blocking || []).concat([{ char: c.id, to: [r2(c.position[0] + Math.cos(f) * 1.5), r2(c.position[1] + Math.sin(f) * 1.5), c.position[2] || 0], facing: c.facing }])); } }, 'Walks')),
        el('span')));
      if (b) {
        const upd = (k, v) => { b[k] = v; setB(shot.blocking); };
        const start = (G.packetAt(state.packet, shot, 0).world.characters || []).find(x => x.id === c.id) || c;
        (b.path || []).forEach((q, k) => out.push(row(`Turn ${k + 1} x, y`, el('div', { class: 'pair' }, ...[0, 1].map(i => numIn(q[i], v => { const pth = b.path.map(z => z.slice()); pth[k][i] = num(v, 0); upd('path', pth); }, 0.05)),
          el('button', { class: 'mini', title: 'Remove this turn', onclick: () => { const pth = b.path.filter((_, j) => j !== k); if (pth.length) upd('path', pth); else { delete b.path; setB(shot.blocking); } } }, '×')))));
        out.push(row('To x, y', el('div', { class: 'pair' }, ...[0, 1].map(i => numIn(b.to[i], v => { const t = b.to.slice(); t[i] = num(v, 0); upd('to', t); }, 0.05)))));
        out.push(row('Ends facing °', numIn(b.facing ?? c.facing, v => upd('facing', num(v, c.facing)), 5)));
        const d = shot.duration || 3;
        out.push(row('Walks from s', el('div', { class: 'pair' }, numIn(r2((b.t0 ?? 0) * d), v => { const t0 = clamp(num(v, 0) / d, 0, 0.95); if (t0 <= 0) delete b.t0; else b.t0 = r2(t0); setB(shot.blocking); }, 0.1, { title: 'Starts walking this many seconds into the shot' }),
          el('span', { class: 'note', text: 'to' }), numIn(r2((b.t1 ?? 1) * d), v => { const t1 = clamp(num(v, d) / d, 0.05, 1); if (t1 >= 1) delete b.t1; else b.t1 = r2(t1); setB(shot.blocking); }, 0.1, { title: 'Stops walking at this second' }))));
        out.push(el('div', { class: 'btns', style: 'margin:-2px 0 6px 104px' }, el('button', { class: 'mini', onclick: () => {
          const pts = [start.position].concat(b.path || [], [b.to]); let best = 0, bi = 0;
          for (let i = 0; i < pts.length - 1; i++) { const L = Math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]); if (L > best) { best = L; bi = i; } }
          const m = [0, 1, 2].map(i => r2(((pts[bi][i] || 0) + (pts[bi + 1][i] || 0)) / 2)); const [ox, oy] = [-(pts[bi + 1][1] - pts[bi][1]), pts[bi + 1][0] - pts[bi][0]]; const k = best ? 0.25 : 0;
          const pth = (b.path || []).map(z => z.slice()); pth.splice(bi, 0, [r2(m[0] + ox * k), r2(m[1] + oy * k), m[2]]); upd('path', pth);
        } }, '+ Turn'), el('span', { class: 'note', text: walkNote(shot, c.id) })));
      }
    }
    const carried = chars().filter(c => { const s0 = (G.packetAt(state.packet, shot, 0).world.characters || []).find(x => x.id === c.id); return s0 && Math.hypot(s0.position[0] - c.position[0], s0.position[1] - c.position[1]) > 0.01; });
    if (carried.length || shot.reset_marks) out.push(el('p', { class: 'note' }, shot.reset_marks ? 'Everyone starts this shot back on their first marks.' : `${carried.map(c => c.name).join(', ')} start${carried.length === 1 ? 's' : ''} where an earlier shot left ${carried.length === 1 ? 'them' : 'them'}.`, ' ',
      el('label', { class: 'toggle' }, el('input', { type: 'checkbox', checked: !!shot.reset_marks, onchange: e => { if (e.target.checked) shot.reset_marks = true; else delete shot.reset_marks; mark(shotKey(shot, 'reset_marks'), 'you'); changed(); } }), 'Back to first marks')));
    if (shot.blocking) {
      const tracked = ['follow', 'pan_with'].includes(shot.move?.type);
      out.push(el('p', { class: 'note' + (tracked ? '' : ' warn'), text: tracked ? `The camera ${MOVE_WORDS[shot.move.type]}, so ${subjName(shot)} stays where you placed them in the frame. Drag the faded mark on the plan to change where they end.` : `The camera is not tracking, so ${subjName(shot)} can walk out of frame. Choose a camera that follows:` }));
      if (!tracked) out.push(el('div', { class: 'btns' }, ...[['follow', 'Camera travels with them'], ['pan_with', 'Camera turns with them']].map(([k, t]) => el('button', { class: 'mini', onclick: () => setShot(shot, 'move', { type: k, amount: 0.3 }) }, t))));
      out.push(el('p', { class: 'note', text: 'Press play under the viewfinder to watch the walk.' }));
    }
  }
  if (shot && shot.subject2) {
    const a = findChar(shot.subject), b = findChar(shot.subject2);
    if (a && b && shot.camera) {
      const sd = screenDirection(shot);
      out.push(el('h3', { text: 'The line' }), el('p', { class: 'note', text: `${shot.id}: ${a.name} looks ${sd} on screen. Shots on the same side of the dashed line keep that direction, so cuts between them read as a conversation.` }));
    }
  }
  return out;
}
function walkNote(shot, cid) {
  const W = typeof G.walkInfo === 'function' ? (G.walkInfo(shot, state.packet) || []).find(w => w.char === cid) : null;
  if (!W) return '';
  const v = W.speed;
  return `${r2(W.length)} m in ${r2(W.seconds)} s · ${r2(v)} m/s${v > 2.5 ? ', that is running' : v < 0.3 ? ', very slow' : v > 1.8 ? ', brisk' : ''}`;
}
function screenDirection(shot) {
  const c = findChar(shot.subject); if (!c || !shot.camera) return 'toward camera';
  const e = G.eyePoint(c), f = rad(c.facing), ahead = [e[0] + Math.cos(f) * 0.5, e[1] + Math.sin(f) * 0.5, e[2]];
  const st = shot.camera.start, p0 = G.project(e, st, shot.camera.aspect), p1 = G.project(ahead, st, shot.camera.aspect);
  if (!p0 || !p1) return 'toward camera';
  const dx = p1[0] - p0[0];
  return Math.abs(dx) < 0.01 ? (p1[2] < p0[2] ? 'into the lens' : 'away from camera') : dx > 0 ? 'screen right' : 'screen left';
}
function stageCamera() {
  const shot = curShot(), out = [];
  out.push(el('h2', { text: shot ? `Camera · ${shot.id}` : 'Camera' }));
  if (!shot) { out.push(el('p', { class: 'lede', text: 'No shots yet. Add one from the strip, or let the interview build them.' })); return out; }
  out.push(el('p', { class: 'lede', text: 'Drag the ring in the frame to place the eyes. "Show me" draws each option from this scene; pick by looking.' }));
  const V = visOf(shot);
  if (V && V.verdict && V.verdict !== 'clear') {
    out.push(el('div', { class: 'note ' + (V.verdict === 'blocked' ? 'bad' : 'warn') }, el('b', { text: V.verdict === 'blocked' ? 'Blocked. ' : 'Partly blocked. ' }), V.sentence || '', ' ',
      el('button', { class: 'mini', disabled: state.busy.clear, onclick: () => clearView(shot) }, 'Find a clear view')));
    if (state.clearMsg && state.clearMsg.shotId === shot.id) out.push(el('p', { class: 'note', text: state.clearMsg.text }));
  }
  if (shot.camera_override) out.push(el('div', { class: 'note warn' }, el('b', { text: 'Camera set in Blender. ' }), `It stays exactly where you put it (${r2(shot.camera_override.lens)} mm); ${subjName(shot)}'s eyes land at ${shot.camera ? shot.camera.start.screen.map(v => Math.round(v * 100) + '%').join(', ') : '?'}. Changing size, angle, lens or the ring hands the shot back to Dable. `,
    el('button', { class: 'mini', onclick: () => { dropOverride(shot); changed(); } }, 'Back to Dable’s solve')));
  const K = f => shotKey(shot, f);
  const S = (f, v) => setShot(shot, f, v);
  out.push(row('Title', textIn(shot.title, v => S('title', v)), K('title')));
  out.push(row('Action', textIn(shot.action, v => S('action', v), { placeholder: 'what happens' }), K('action')));
  out.push(row('Intent', textIn(shot.intent, v => S('intent', v), { placeholder: 'why this shot' }), K('intent')));
  out.push(row('Seconds', numIn(shot.duration, v => S('duration', clamp(num(v, 3), 0.5, 60)), 0.5), K('duration')));
  out.push(row('Framing', select(shot.framing, [['single', 'Single'], ['two_shot', 'Two-shot'], ['ots', 'Over the shoulder'], ['pov', 'Point of view'], ['insert', 'Insert (object)']], v => { shot.framing = v; if (v === 'insert') shot.size = 'INSERT'; else if (shot.size === 'INSERT') shot.size = 'MS'; state.packet = Object.assign(state.packet, normalize(state.packet)); mark(K('framing'), 'you'); changed(); }), K('framing')));
  const subjOpts = shot.framing === 'insert' ? objs().map(o => [o.id, o.name]).concat(chars().map(c => [c.id, c.name])) : chars().map(c => [c.id, c.name]);
  out.push(row('Subject', select(shot.subject, subjOpts, v => S('subject', v)), K('subject')));
  if (['two_shot', 'ots', 'pov'].includes(shot.framing)) {
    out.push(row(shot.framing === 'pov' ? 'Seen by' : shot.framing === 'ots' ? 'Over' : 'With', select(shot.subject2, chars().filter(c => c.id !== shot.subject).map(c => [c.id, c.name]), v => S('subject2', v)), K('subject2')));
    out.push(row('Side', select(shot.side ?? 1, [[1, 'This side of the line'], [-1, 'Other side']], v => S('side', +v)), K('side')));
  }
  const gal = (param, label, control) => {
    out.push(row(label, control, K(param)));
    out.push(el('div', { class: 'btns', style: 'margin:-2px 0 6px 104px' }, showMe(param, shot), el('span', { class: 'note', text: GALLERIES[param].label })));
    if (state.gallery === param) out.push(galleryEl(param, shot, v => applyGalleryPick(param, v, shot)));
  };
  if (shot.framing !== 'insert') gal('size', 'Size', select(shot.size, Object.keys(G.SIZES).filter(k => k !== 'INSERT').map(k => [k, `${SIZE_PLAIN[k]} (${k})`]), v => S('size', v)));
  gal('elevation', 'Height', select(shot.level ? 'level:' + shot.level : shot.elevation, Object.keys(G.ELEVATIONS).map(k => [k, ELEV_PLAIN[k]]).concat(Object.keys(G.LEVELS).map(k => ['level:' + k, 'Lens at ' + k + ' height'])), v => { if (v.startsWith('level:')) { shot.level = v.slice(6); mark(K('level'), 'you'); } else { delete shot.level; delete shot.elevation_deg; shot.elevation = v; } mark(K('elevation'), 'you'); changed(); }));
  if (!['ots', 'pov'].includes(shot.framing)) gal('azimuth', 'Around °', numIn(shot.azimuth, v => S('azimuth', clamp(num(v, 0), -180, 180)), 5));
  gal('lens', 'Lens mm', numIn(shot.lens, v => S('lens', clamp(num(v, 35), 8, 400)), 1));
  gal('screen', 'Frame x,y', el('div', { class: 'pair' }, ...[0, 1].map(i => numIn((shot.screen || shot.camera?.start.screen || [0.5, 0.4])[i], v => { const s = (shot.screen || shot.camera.start.screen).slice(); s[i] = clamp(num(v, 0.5), 0.02, 0.98); S('screen', s); }, 0.01))));
  if (['two_shot', 'ots'].includes(shot.framing) && shot.subject2) {
    const nm2 = findChar(shot.subject2)?.name || shot.subject2;
    const cur2 = shot.screen2 || shot.camera?.start.screen2 || [shot.framing === 'ots' ? 0.12 : 0.3, 0.4];
    out.push(row(`${nm2} x,y`, el('div', { class: 'pair' }, ...[0, 1].map(i => numIn(cur2[i], v => { const s2 = cur2.slice(); s2[i] = clamp(num(v, 0.5), -0.2, 1.2); if (!shot.screen) shot.screen = shot.camera.start.screen.slice(); S('screen2', s2); }, 0.01)),
      shot.screen2 ? el('button', { class: 'mini', title: 'Let Dable place them', onclick: () => S('screen2', null) }, 'Auto') : null), K('screen2')));
    out.push(el('p', { class: 'note', style: 'margin:-2px 0 6px 104px', text: shot.screen2 ? `Both people are placed exactly: ${subjName(shot)} on the big ring, ${nm2} on the small one. Lens and position follow.` : `Drag ${nm2}'s small ring to place both people exactly.` }));
  }
  gal('dutch', 'Tilt °', numIn(shot.dutch || 0, v => S('dutch', num(v, 0) || null), 1));
  out.push(row('Move', el('div', { class: 'pair' }, select(shot.move?.type || 'static', MOVES.map(m => [m, m === 'static' ? 'Locked off' : MOVE_WORDS[m]]), v => S('move', v === 'static' ? null : { type: v, amount: shot.move?.amount ?? 0.3 })),
    numIn(shot.move?.amount ?? 0.3, v => shot.move && S('move', { ...shot.move, amount: clamp(num(v, 0.3), 0, 1) }), 0.05, { title: 'How far, 0 to 1', style: 'max-width:70px' })), K('move')));
  out.push(row('Focus', el('div', { class: 'pair' }, el('label', { class: 'toggle' }, el('input', { type: 'checkbox', checked: !!shot.focus?.dof, onchange: e => S('focus', e.target.checked ? { dof: true, fstop: shot.focus?.fstop || 2.8 } : null) }), 'Shallow'),
    shot.focus?.dof ? numIn(shot.focus.fstop, v => S('focus', { dof: true, fstop: clamp(num(v, 2.8), 0.9, 22) }), 0.1, { title: 'f-stop' }) : null), K('focus')));
  if (shot.camera) out.push(el('h3', {}, 'Camera report', el('span', { class: 'aside', text: 'measured, not guessed' })), reportEl([...cameraReport(shot), ['Subject looks', screenDirection(shot)]]));
  out.push(el('div', { class: 'btns' },
    el('button', { class: 'mini', onclick: () => { const i = state.packet.shots.indexOf(shot); const c = clone(shot); delete c.camera; c.id = nextShotId(); state.packet.shots.splice(i + 1, 0, c); state.shotId = c.id; changed(); } }, 'Duplicate'),
    el('button', { class: 'mini', onclick: () => moveShot(shot, -1) }, 'Earlier'), el('button', { class: 'mini', onclick: () => moveShot(shot, 1) }, 'Later'),
    confirmBtn('Delete', `Delete ${shot.id}?`, () => { state.packet.shots = state.packet.shots.filter(s => s !== shot); state.shotId = state.packet.shots[0]?.id || null; changed(); }, 'mini')));
  // references: the web, your own pictures, and matching a still
  out.push(el('h3', { text: 'References' }));
  out.push(el('div', { class: 'btns' }, el('button', { class: 'btn', disabled: !caps.sample || state.busy.refs, onclick: () => run('refs', () => findShotRefs(shot)) }, 'Find films with this shot')));
  if (state.busy.refs) out.push(el('p', { class: 'note', 'data-busy': 'refs' }, el('span', { class: 'spin' }), 'Searching shot libraries…'));
  out.push(searchLinks(shotTerms(shot)));
  out.push(refList(state.refs[shot.id]));
  out.push(pinsEl(shot.id, u => run('match', () => matchStill(shot, u))));
  if (state.busy.match) out.push(el('p', { class: 'note', 'data-busy': 'match' }, el('span', { class: 'spin' }), 'Reading the still…'));
  const MT = state.matched;
  if (MT && MT.shotId === shot.id) {
    out.push(el('p', { class: 'note', text: `Claude’s read (${Math.round(num(MT.json.confidence, 0.5) * 100)}% sure): ${MT.json.notes || ''}` }));
    const grid = el('div', { class: 'gallery' });
    for (const v of MT.variants) {
      const p = clone(state.packet); delete p._dable; const s = p.shots.find(x => x.id === shot.id);
      Object.assign(s, v.set); delete s.elevation; delete s.level; if (!v.set.dutch) delete s.dutch;
      grid.append(el('button', { class: 'opt', onclick: () => { Object.assign(shot, v.set); delete shot.level; for (const f of ['size', 'lens', 'azimuth', 'screen', 'dutch', 'elevation_deg']) mark(K(f), 'you'); state.matched = null; changed(); toast('Shot set from the still'); } },
        el('img', { src: renderStill(s, p, 360), alt: v.label }), el('div', { class: 'cap' }, v.label, el('small', { text: `${v.set.size} · ${Math.round(v.set.elevation_deg)}° · ${v.set.lens} mm` }))));
    }
    out.push(grid);
  }
  return out;
}
function nextShotId() { let i = state.packet.shots.length + 1, id; do { id = `S${String(i++).padStart(2, '0')}`; } while (state.packet.shots.some(s => s.id === id)); return id; }
function moveShot(shot, d) { const a = state.packet.shots, i = a.indexOf(shot), j = i + d; if (j < 0 || j >= a.length) return; [a[i], a[j]] = [a[j], a[i]]; changed(); }

function stageLightReport() { return [el('h3', {}, 'Light report', el('span', { class: 'aside', text: 'what Blender builds' })), reportEl(lightReport())]; }
function stageLight() {
  const L = state.packet.light, shot = curShot(), out = [];
  out.push(el('h2', { text: 'Light' }), el('p', { class: 'lede', text: 'Mood first, then where the key comes from. The viewfinder is a preview; the Blender kit renders the same rig properly.' }));
  const K = f => `light:${f}`, S = (f, v) => { L[f] = v; mark(K(f), 'you'); changed(); };
  out.push(row('Mood', select(L.mood, Object.keys(G.MOODS).map(k => [k, MOOD_PLAIN[k]]), v => S('mood', v)), K('mood')));
  out.push(el('div', { class: 'btns', style: 'margin:-2px 0 6px 104px' }, showMe('mood', shot)));
  if (state.gallery === 'mood' && shot) out.push(galleryEl('mood', shot, v => applyGalleryPick('mood', v, shot)));
  out.push(row('Lit subject', select(L.subject, chars().map(c => [c.id, c.name]), v => S('subject', v)), K('subject')));
  out.push(row('Key from °', numIn(L.key_azimuth, v => S('key_azimuth', num(v, 45)), 5), K('key_azimuth')));
  out.push(el('div', { class: 'btns', style: 'margin:-2px 0 6px 104px' }, showMe('key_azimuth', shot), el('span', { class: 'note', text: keyWord(L) })));
  if (state.gallery === 'key_azimuth' && shot) out.push(galleryEl('key_azimuth', shot, v => applyGalleryPick('key_azimuth', v, shot)));
  out.push(row('Key height °', numIn(L.key_elevation, v => S('key_elevation', clamp(num(v, 35), -30, 85)), 5), K('key_elevation')));
  out.push(row('Colour K', el('div', { class: 'pair' }, el('input', { type: 'range', min: 2000, max: 9000, step: 100, value: L.key_temp, onchange: e => S('key_temp', +e.target.value) }), el('span', { class: 'note', text: `${L.key_temp} K · ${tempWord(L.key_temp)}` })), K('key_temp')));
  out.push(row('Strength', numIn(L.key_power, v => S('key_power', clamp(num(v, 300), 5, 5000)), 10), K('key_power')));
  out.push(row('Rim light', el('label', { class: 'toggle' }, el('input', { type: 'checkbox', checked: L.rim !== false, onchange: e => S('rim', e.target.checked) }), 'Edge light from behind'), K('rim')));
  out.push(...stageLightReport());
  return out;
}

// ---------------------------------------------------------------- visibility
// DableVis (visibility.js) casts rays from the camera to the subject against every other body and set piece.
const VIS = () => globalThis.DableVis || null;
const visCache = new Map();
function visOf(shot) {
  const v = VIS(); if (!v || !shot || !shot.camera) return null;
  const c = { ...shot }; delete c.camera;
  const key = JSON.stringify([state.packet.world, c, (state.packet.shots || []).map(s => s.blocking ? [s.id, s.blocking, s.reset_marks] : s.id)]);
  const hit = visCache.get(shot.id);
  if (hit && hit.key === key) return hit.res;
  let res = null; const t0 = performance.now();
  try { res = v.check(shot, state.packet, { solved: shot.camera }); } catch (e) { console.warn('visibility failed', e); }
  state.hud.vis = performance.now() - t0;
  visCache.set(shot.id, { key, res });
  return res;
}
function clearView(shot) {
  const v = VIS(); if (!v) return;
  const lockedF = new Set(CAM_FIELDS.filter(f => locked(shotKey(shot, f))));
  const t0 = performance.now();
  let r = null;
  try { r = v.findClearView(shot, state.packet, { locked: lockedF }); } catch (e) { console.warn(e); }
  const ms = performance.now() - t0;
  if (!r || !r.patch) { state.clearMsg = { shotId: shot.id, text: `No clear view within small changes${r && r.reason ? ' (' + r.reason + ')' : ''}. Move the blocker in the plan, or unlock a field you locked.` }; renderInspector(); return; }
  for (const [f, val] of Object.entries(r.patch)) { if (val == null) delete shot[f]; else shot[f] = clone(val); mark(shotKey(shot, f), 'ai'); }
  dropOverride(shot);
  state.clearMsg = { shotId: shot.id, text: `Changed ${Object.keys(r.patch).map(f => f.replace('_', ' ')).join(', ')} to clear the view (searched in ${ms.toFixed(0)} ms). Undo by setting it back; it is marked as a proposal, not locked.` };
  changed();
}

// ---------------------------------------------------------------- cut: film grammar across shots
// DableGrammar (grammar.js) checks every cut and can cover and cut a dialogue scene.
const GR = () => globalThis.DableGrammar || null;
let cutCache = { key: null, issues: [], ms: 0 };
function cutIssues() {
  const g = GR(); if (!g || !state.packet || (state.packet.shots || []).length < 2) return [];
  const key = JSON.stringify([state.packet.world, state.packet.shots.map(s => { const c = { ...s }; delete c.camera; return c; })]);
  if (cutCache.key !== key) {
    const t0 = performance.now();
    let issues = [];
    try { issues = g.checkCuts(state.packet) || []; } catch (e) { console.warn('checkCuts failed', e); }
    cutCache = { key, issues, ms: performance.now() - t0 };
  }
  return cutCache.issues;
}
function dialogue() { return state.packet.dialogue || (state.packet.dialogue = []); }
function nextLineId() { let i = dialogue().length + 1, id; do { id = `L${i++}`; } while (dialogue().some(l => l.id === id)); return id; }
function parseDialogue(text) {
  const names = new Map(chars().flatMap(c => [[c.name.toLowerCase(), c.id], [c.id.toLowerCase(), c.id]]));
  const out = [];
  for (const raw of String(text).split(/\n+/)) {
    const m = raw.match(/^\s*([A-Za-z][\w .'-]{0,30}?)\s*(?:\(([^)]*)\))?\s*[:]\s*(.+)$/);
    if (!m) continue;
    const id = names.get(m[1].trim().toLowerCase());
    if (!id) continue;
    const note = (m[2] || '').toLowerCase();
    const beat = /tense|angry|sharp/.test(note) ? 'tense' : /turn|realis|beat/.test(note) ? 'turn' : /quiet|soft|whisper/.test(note) ? 'quiet' : null;
    out.push({ speaker: id, text: m[3].trim(), ...(beat ? { beat } : {}) });
  }
  return out;
}
function applyFix(fix) {
  const shot = state.packet.shots.find(s => s.id === fix.shotId); if (!shot) return;
  for (const [f, v] of Object.entries(fix.patch || {})) { if (v == null) delete shot[f]; else shot[f] = clone(v); mark(shotKey(shot, f), 'you'); }
  if (Object.keys(fix.patch || {}).some(f => CAM_FIELDS.includes(f))) dropOverride(shot);
  state.shotId = shot.id; changed(); toast(`${shot.id}: ${fix.label}`);
}
function useCut(shots, mode) {
  const P = state.packet;
  const fresh = clone(shots).map(s => { delete s.camera; return s; });
  const taken = new Set(P.shots.map(s => s.id));
  if (mode === 'replace') { const old = P.shots.filter(s => s.line != null).map(s => s.id); old.forEach(id => taken.delete(id)); }
  for (const s of fresh) { if (taken.has(s.id)) { let i = 1, id; do { id = `C${String(i++).padStart(2, '0')}`; } while (taken.has(id)); s.id = id; } taken.add(s.id); }
  if (mode === 'replace') {
    const at = P.shots.findIndex(s => s.line != null);
    const kept = P.shots.filter(s => s.line == null);
    kept.splice(at < 0 ? kept.length : Math.min(at, kept.length), 0, ...fresh);
    P.shots = kept;
  } else P.shots.push(...fresh);
  for (const s of fresh) for (const f of ['framing', 'subject', 'subject2', 'size', 'azimuth', 'lens', 'duration']) if (s[f] != null) mark(shotKey(s, f), 'ai');
  state.cut = null; state.shotId = fresh[0]?.id || state.shotId;
  state.packet = Object.assign(state.packet, normalize(state.packet));
  changed(); toast(`${fresh.length} shots from the dialogue`);
}
function editListZip() {
  const g = GR(), P = exportPacket();
  return zip([{ name: 'cut.edl', data: g.edl(P) }, { name: 'cut.otio', data: g.otio(P) }]);
}
function stageCut() {
  const out = [], g = GR();
  out.push(el('h2', { text: 'Cut' }), el('p', { class: 'lede', text: 'Shots only work in order. Dable checks every cut the way an editor would (the line, jump cuts, which way people move and look) and can cover and cut a dialogue scene for you.' }));
  if (!g) { out.push(el('p', { class: 'note warn', text: 'The film-grammar module did not load in this view.' })); return out; }
  const P = state.packet, shots = P.shots || [];
  // ---- continuity at each cut
  const issues = cutIssues();
  out.push(el('h3', {}, 'Every cut', el('span', { class: 'aside', text: shots.length > 1 ? `${shots.length - 1} cuts · checked in ${cutCache.ms.toFixed(1)} ms` : 'needs two shots' })));
  if (shots.length > 1 && !issues.length) out.push(el('p', { class: 'note ok', text: 'No grammar problems at any cut.' }));
  const byCut = new Map();
  for (const it of issues) { const k = (it.cut || []).join('→'); if (!byCut.has(k)) byCut.set(k, []); byCut.get(k).push(it); }
  for (const [k, list] of byCut) {
    const [a, b] = k.split('→');
    const box = el('div', { class: 'cutbox' }, el('button', { class: 'cutlabel', onclick: () => selectShot(b), title: `Go to ${b}` }, `${a} → ${b}`));
    for (const it of list) {
      box.append(el('div', { class: 'issue', 'data-sev': it.severity },
        el('b', { text: it.title }), el('p', { text: it.detail }),
        (it.fixes || []).length ? el('div', { class: 'btns' }, ...(it.fixes || []).map(fx => el('button', { class: 'mini', onclick: () => applyFix(fx) }, fx.label))) : null));
    }
    out.push(box);
  }
  // ---- dialogue
  const D = dialogue();
  out.push(el('h3', {}, 'Dialogue', el('span', { class: 'aside', text: D.length ? `${D.length} lines` : 'type or paste lines' })));
  const people = chars().map(c => [c.id, c.name]);
  for (const l of D) {
    out.push(el('div', { class: 'line-row' },
      select(l.speaker, people, v => { l.speaker = v; changed(); }),
      el('input', { type: 'text', value: l.text, 'aria-label': 'Line', onchange: e => { l.text = e.target.value; changed({ quiet: true }); } }),
      select(l.beat || 'neutral', BEATS, v => { if (v === 'neutral') delete l.beat; else l.beat = v; changed(); }),
      el('button', { class: 'mini', title: 'Remove this line', onclick: () => { state.packet.dialogue = D.filter(x => x !== l); changed(); } }, '×')));
  }
  out.push(el('div', { class: 'btns' },
    el('button', { class: 'mini', disabled: !people.length, onclick: () => { const last = D[D.length - 1]; const who = last ? (chars().find(c => c.id !== last.speaker) || chars()[0]).id : chars()[0].id; D.push({ id: nextLineId(), speaker: who, text: '' }); changed(); } }, '+ Line')));
  const paste = el('textarea', { rows: 4, placeholder: chars().slice(0, 2).map((c, i) => `${c.name}: ${i ? 'And the answer.' : 'A line of dialogue.'}`).join('\n') });
  out.push(el('details', {}, el('summary', { text: 'Paste a dialogue' }), paste,
    el('div', { class: 'btns' }, el('button', { class: 'mini', onclick: () => {
      const got = parseDialogue(paste.value);
      if (!got.length) { toast('No lines found. Write them as NAME: line'); return; }
      for (const l of got) D.push({ id: nextLineId(), ...l });
      changed(); toast(`${got.length} lines added`);
    } }, 'Add these lines'), el('span', { class: 'note', text: 'One line each, as NAME: line. "(tense)" or "(quiet)" after the name sets the beat.' }))));
  // ---- cover and cut
  if (D.length && chars().length >= 1) {
    out.push(el('h3', {}, 'Cover and cut', el('span', { class: 'aside', text: 'idioms, not guesses' })));
    out.push(el('p', { class: 'note', text: 'Dable sets up the standard coverage on one side of the line (wide, two-shot, over each shoulder, singles, close-ups), then picks a shot for each line: open wide, keep the speaker in view, avoid jump cuts, go tighter on tense beats, cut to the listener when it lands.' }));
    out.push(el('div', { class: 'btns' }, el('button', { class: 'btn primary', onclick: () => {
      const t0 = performance.now();
      try { state.cut = { ...g.autoEdit(state.packet, D, {}), ms: performance.now() - t0 }; }
      catch (e) { state.cut = null; toast(e.message || 'Could not cut this dialogue'); }
      renderInspector();
    } }, state.cut ? 'Cut it again' : 'Cover and cut this dialogue')));
    const C = state.cut;
    if (C && Array.isArray(C.shots)) {
      const prev = clone(state.packet); delete prev._dable; prev.shots = clone(C.shots);
      const errs = (() => { try { return g.checkCuts(prev).filter(i => i.severity === 'error').length; } catch { return null; } })();
      const total = C.shots.reduce((a, s) => a + (+s.duration || 0), 0);
      out.push(el('p', { class: 'note', text: `${C.shots.length} shots · ${total.toFixed(1)} s · ${errs === 0 ? 'no grammar errors' : errs == null ? 'not checked' : errs + ' grammar errors'} · ${C.ms.toFixed(0)} ms` }));
      const grid = el('div', { class: 'gallery cutlist' });
      for (const s of C.shots.slice(0, 40)) {
        const line = D.find(l => l.id === s.line);
        grid.append(el('div', { class: 'opt' }, el('img', { src: renderStill(s, prev, 280), alt: s.id }),
          el('div', { class: 'cap' }, `${SIZE_PLAIN[s.size] || s.size} · ${(chars().find(c => c.id === s.subject) || {}).name || s.subject}`, el('small', { text: `${(+s.duration).toFixed(1)} s · ${line ? '“' + line.text.slice(0, 60) + (line.text.length > 60 ? '…' : '') + '”' : s.action || ''}` }))));
      }
      out.push(grid);
      out.push(el('div', { class: 'btns' },
        confirmBtn(shots.some(s => s.line != null) ? 'Use this cut (replaces the last one)' : 'Use this cut', 'Click again to replace the dialogue shots', () => useCut(C.shots, 'replace'), 'btn primary'),
        el('button', { class: 'btn', onclick: () => useCut(C.shots, 'append') }, 'Add after my shots'),
        el('button', { class: 'mini', onclick: () => { state.cut = null; renderInspector(); } }, 'Discard')));
    }
  }
  // ---- edit list
  out.push(el('h3', {}, 'Edit list', el('span', { class: 'aside', text: 'for Resolve, Premiere or Blender' })));
  out.push(el('div', { class: 'btns' }, el('button', { class: 'btn', disabled: !caps.downloads || shots.length < 1, onclick: () => save_(`${slugTitle()}_edit.zip`, editListZip()) }, 'EDL + OTIO', el('span', { class: 'k', text: '.zip' }))));
  out.push(el('p', { class: 'note', text: 'Each event points at renders/<shot>.mp4, the files the Blender kit renders. Both lists are also in the kit.' }));
  return out;
}

// ---------------------------------------------------------------- compile: prompts
const LOOSE = { ECU: 'CU', CU: 'MCU', MCU: 'MS', MS: 'COWBOY', COWBOY: 'MWS', MWS: 'FS', FS: 'WS', WS: 'EWS', EWS: 'EWS', INSERT: 'INSERT' };
// ---------------------------------------------------------------- camera report (numbers straight from the solver)
const COC_MM = 0.03; // circle of confusion for a 36 mm sensor
function dofRange(fmm, N, sM) {
  const s = sM * 1000, H = (fmm * fmm) / (N * COC_MM) + fmm;
  const near = s * (H - fmm) / (H + s - 2 * fmm), far = s >= H ? Infinity : s * (H - fmm) / (H - s);
  return { near: near / 1000, far: far / 1000, hyper: H / 1000 };
}
function tc(frame, fps) { const f = frame - 1, sec = Math.floor(f / fps); return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}:${String(f % fps).padStart(2, '0')}`; }
const xyz = v => `(${v.map(r2).join(', ')})`;
function cameraReport(shot) {
  const c = shot.camera?.start; if (!c) return [];
  const P = state.packet, fps = Math.trunc(+(P.project.fps ?? 24)), e = shot.camera.end;
  const fr = G.shotFrames(P).find(([s]) => s.id === shot.id) || [shot, 1, 1];
  const rows = [
    ['Frames', `${fr[1]}–${fr[2]} (${fr[2] - fr[1] + 1} at ${fps} fps) · ${tc(fr[1], fps)} → ${tc(fr[2] + 1, fps)}`],
    ['Lens', `${r2(c.lens)} mm on 36 mm sensor · ${r2(c.hfov)}° × ${r2(c.vfov)}° view`],
    ['Camera at', `${xyz(c.position)} m · ${r2(c.position[2])} m off the floor`],
    ['Looks at', `${xyz(c.target)} m · ${r2(c.distance)} m away (${r2(Math.hypot(c.position[0] - c.target[0], c.position[1] - c.target[1]))} m along the floor)`],
    ['Heading', `pan ${r2(c.yaw)}° (CCW from +X) · tilt ${r2(c.pitch)}°${c.roll ? ` · roll ${r2(c.roll)}°` : ''}`],
    ['Lens vs aim', `${r2(Math.abs(c.position[2] - c.target[2]))} m ${c.position[2] >= c.target[2] ? 'above' : 'below'} the aim point (${shot.framing === 'insert' ? 'object centre' : shot.framing === 'two_shot' ? 'between the two' : G.SIZES[shot.size]?.mode === 'wide' ? 'body centre' : 'eyes'})`],
    ['Frame covers', `${r2(c.frame_height)} m tall at the subject · eyes at ${Math.round(c.screen[0] * 100)}% across, ${Math.round(c.screen[1] * 100)}% down`],
  ];
  if (shot.focus?.dof) {
    const N = +shot.focus.fstop || 2.8, d = dofRange(c.lens, N, c.distance);
    rows.push(['Focus', `f/${N} at ${r2(c.distance)} m · sharp ${r2(d.near)}–${d.far === Infinity ? '∞' : r2(d.far)} m · hyperfocal ${r2(d.hyper)} m (CoC ${COC_MM} mm)`]);
  } else rows.push(['Focus', 'deep focus (depth of field off in Blender)']);
  const ww = walkWords(shot); if (ww.length) rows.push(['Blocking', ww.join(' · ')]);
  if (shot.camera_override) rows.push(['Set in Blender', 'camera placed by hand in Blender; Dable keeps it exactly']);
  if (e) {
    const travel = Math.hypot(...e.position.map((v, i) => v - c.position[i]));
    let pan = e.yaw - c.yaw; while (pan > 180) pan -= 360; while (pan < -180) pan += 360;
    const bits = [MOVE_WORDS[shot.move.type]];
    if (travel > 0.005) bits.push(`travels ${r2(travel)} m to ${xyz(e.position)}, ${r2(travel / (shot.duration || 1))} m/s average, eased`);
    if (Math.abs(pan) > 0.05) bits.push(`pans ${r2(pan)}°`);
    if (Math.abs(e.pitch - c.pitch) > 0.05) bits.push(`tilts ${r2(e.pitch - c.pitch)}°`);
    if (Math.abs(e.lens - c.lens) > 0.05) bits.push(`zooms ${r2(c.lens)} → ${r2(e.lens)} mm`);
    rows.push(['Move', bits.join(' · ')]);
  } else rows.push(['Move', shot.move?.type === 'handheld' ? 'handheld (add shake in Blender or the video model)' : 'locked off']);
  return rows;
}
function lightReport() {
  const L = state.packet.light, rig = G.lightRig(state.packet), key = rig[0];
  const rows = rig.map(r => [r.name, `${xyz(r.position)} m · ${Math.round(r.power)} W area light, ${r2(r.size)} m wide`]);
  rows.unshift(['Mood', `${MOOD_WORDS[L.mood]} · key:fill ${G.MOODS[L.mood]?.ratio ?? 3}:1 · key ${Math.round(+(L.key_temp ?? 4300))} K`]);
  rows.push(['Sun / sky', `${state.packet.world.time_of_day} · ${G.TIME_OF_DAY[state.packet.world.time_of_day]?.[2] ?? '-'} K sun`]);
  return key ? rows : [];
}
function reportEl(rows) { return el('div', { class: 'kv' }, ...rows.flatMap(([k, v]) => [el('span', { text: k }), el('span', { text: v })])); }
function cameraReportMd() {
  const P = state.packet, out = [`# ${P.project.title}: camera report`, '', `${P.project.aspect} · ${Math.trunc(+(P.project.fps ?? 24))} fps · metres, Z up, angles in degrees · all numbers come from Dable's solver, the same one the Blender script uses.`, '', '## Light', ''];
  for (const [k, v] of lightReport()) out.push(`- **${k}:** ${v}`);
  for (const s of P.shots) {
    out.push('', `## ${s.id} ${s.title || ''}`.trim(), '', `${SIZE_PLAIN[s.size] || s.size} · ${s.framing}${s.action ? ' · ' + s.action : ''}`, '');
    for (const [k, v] of cameraReport(s)) out.push(`- **${k}:** ${v}`);
  }
  return out.join('\n') + '\n';
}
function compilePrompt(shot, { tool = 'generic', loose = false } = {}) {
  const P = state.packet, L = P.light, w = P.world, c = shot.camera?.start;
  const size = loose ? LOOSE[shot.size] : shot.size;
  const people = [shot.subject, shot.subject2].map(findChar).filter(Boolean).map(ch => `${ch.name} (${ch.pose.replace('_', ' ')})`);
  const lines = [];
  lines.push(`${SIZE_WORDS[size]} of ${shot.framing === 'insert' ? subjName(shot) : people.join(' and ') || subjName(shot)}${shot.framing === 'ots' ? `, over ${findChar(shot.subject2)?.name}'s shoulder` : ''}${shot.framing === 'pov' ? `, seen from ${findChar(shot.subject2)?.name}'s eyes` : ''}.`);
  if (shot.action) lines.push(`${shot.action}.`);
  const ww = walkWords(shot); if (ww.length) lines.push(`${ww.join('; ')} during the shot.`);
  lines.push(`Camera ${elevWord(shot)}, ${azWord(shot)}; ${lensWord(c ? c.lens : shot.lens)} (${Math.round(c ? c.lens : shot.lens)} mm on full frame).`);
  lines.push(`Composition: ${subjName(shot)} ${placeWord(c?.screen || shot.screen)}; facing ${screenDirection(shot)}.${shot.dutch ? ` Dutch tilt ${Math.abs(shot.dutch)}°.` : ''}`);
  lines.push(`Camera move: ${shot.move ? MOVE_WORDS[shot.move.type] : 'locked off, no movement'}.${shot.focus?.dof ? ` Shallow depth of field, about f/${shot.focus.fstop}, focus on the eyes.` : ''}`);
  lines.push(`Setting: ${w.name}${w.name.toLowerCase().includes(w.time_of_day) ? '' : ', ' + TOD_WORDS[w.time_of_day]}. Light: ${MOOD_WORDS[L.mood]}, ${keyWord(L)}, ${tempWord(L.key_temp)}${L.rim !== false ? ', rim light from behind' : ''}.`);
  if (loose) lines.push(`Frame slightly wider than final (${shot.size} will be cropped from this ${size}); keep the whole subject inside the frame.`);
  const nums = c ? `Measured: camera ${r2(c.position[2])} m above the floor (${r2(c.position[2] - c.target[2])} m relative to the aim point), ${r2(c.distance)} m from ${subjName(shot)}, tilt ${r2(c.pitch)}°, ${r2(c.hfov)}° × ${r2(c.vfov)}° view, frame ${r2(c.frame_height)} m tall at the subject, ${shot.duration} s, ${P.project.aspect}.` : '';
  const keep = 'Keep the camera position, height and framing of the reference frame. No cuts, no extra people, no text.';
  if (tool === 'wan') return [`[Wan 2.2 VACE / Fun-Control]`, `Control: Dable depth + line passes rendered from Blender for this shot, ${Math.max(1, 4 * Math.round((shot.duration * 16 - 1) / 4) + 1)} frames at 16 fps (4n+1). Reference image: your styled first frame.`, '', ...lines, keep, nums].join('\n');
  if (tool === 'flow') return [`[Frames to video: start frame = styled Dable keyframe${shot.move ? ', end frame = styled end-of-move keyframe' : ''}]`, '', ...lines, keep, nums].join('\n');
  if (tool === 'image') return [`[Still: restyle the Dable frame, change nothing about where things are]`, '', ...lines.filter(l => !l.startsWith('Camera move')), 'Keep every shape, position and the camera exactly as in the input image; change only materials, faces, clothing and light quality.'].join('\n');
  return [...lines, keep, nums].join('\n');
}
function qaPrompt(shot) {
  const c = shot.camera?.start, size = SIZE_WORDS[shot.size];
  return `Check this generated shot against its contract. For each item answer PASS or FAIL with what you see and, for video, the timestamp.
Contract for ${shot.id}${shot.title ? ` (${shot.title})` : ''}:
1. Size: ${size}.
2. ${subjName(shot)}'s eyes sit at ${c ? `${Math.round(c.screen[0] * 100)}% across, ${Math.round(c.screen[1] * 100)}% down` : 'the planned point'} of the frame (allow ±5%).
3. Camera ${elevWord(shot)}, ${azWord(shot)}${c ? `, about ${r2(c.position[2])} m high` : ''}.
4. ${subjName(shot)} faces ${screenDirection(shot)}.
5. Lens feel: ${lensWord(shot.lens)}.
6. Move: ${shot.move ? MOVE_WORDS[shot.move.type] : 'none, camera locked off'}.
7. Light: ${MOOD_WORDS[state.packet.light.mood]}, ${keyWord(state.packet.light)}.
8. Nothing extra: no added people, objects, cuts or text.${walkWords(shot).length ? `
9. Movement: ${walkWords(shot).join('; ')}; nobody else moves from their mark.` : ''}
Reply as JSON: {"items":[{"n":1,"pass":true,"seen":"","t":"0:00"}],"fixable_by_reframe":true,"regenerate_because":""}`;
}

// ---------------------------------------------------------------- storyboard and animatic
function drawShotFrame(ctx, shot, x, y, w, t, r = thumbRenderer()) {
  const solved = shot.camera; if (!solved) return 0;
  const h = Math.round(w / solved.aspect);
  r.setSize(w, h, false);
  r.render(poseCast(sceneFor(state.packet, $('#flatToggle')?.checked), state.packet, shot, t), threeCamera(G.cameraAt(solved, t, shot, state.packet), solved.aspect));
  ctx.drawImage(r.domElement, x, y, w, h);
  return h;
}
function wrapLines(ctx, text, maxW, maxLines) {
  const words = String(text || '').split(/\s+/).filter(Boolean), lines = [];
  let line = '';
  for (const w of words) {
    const t = line ? line + ' ' + w : w;
    if (ctx.measureText(t).width > maxW && line) { lines.push(line); line = w; } else line = t;
  }
  if (line) lines.push(line);
  if (lines.length > maxLines) { lines.length = maxLines; lines[maxLines - 1] = lines[maxLines - 1].replace(/\s*\S*$/, '') + '…'; }
  return lines;
}
const fontFamily = () => (getComputedStyle(document.body).getPropertyValue('--font') || '').trim() || 'sans-serif';
// One sheet, a panel per shot: the opening frame, the closing frame for anything that moves, and the numbers.
async function storyboardCanvas() {
  try { await document.fonts.ready; } catch { /* draw with what we have */ }
  const P = state.packet, shots = P.shots.filter(s => s.camera), F = fontFamily();
  const fps = Math.trunc(+(P.project.fps ?? 24)), frames = new Map(G.shotFrames(P).map(([s, a]) => [s.id, a]));
  const cols = shots.length <= 4 ? 2 : 3, pw = 480, gut = 28, ih = Math.round(pw / aspect()), capH = 112, top = 128;
  const W = cols * pw + (cols + 1) * gut, rows = Math.max(1, Math.ceil(shots.length / cols)), H = top + rows * (ih + capH + gut) + 36;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'), ink = '#1b1c1f', mute = '#66655f', tally = '#e5322d';
  g.fillStyle = '#f3f1ec'; g.fillRect(0, 0, W, H);
  g.fillStyle = ink; g.font = `700 34px ${F}`; g.fillText(P.project.title, gut, 58);
  g.font = `400 16px ${F}`; g.fillStyle = mute;
  wrapLines(g, P.project.logline, W * 0.62, 2).forEach((l, i) => g.fillText(l, gut, 88 + i * 20));
  const total = shots.reduce((a, s) => a + s.duration, 0);
  const info = `${shots.length} shots · ${r2(total)} s · ${P.project.aspect} · ${fps} fps`;
  g.textAlign = 'right'; g.fillText(info, W - gut, 58); g.textAlign = 'left';
  shots.forEach((s, i) => {
    const x = gut + (i % cols) * (pw + gut), y = top + Math.floor(i / cols) * (ih + capH + gut);
    drawShotFrame(g, s, x, y, pw, 0);
    const moves = !!(s.camera.end || s.blocking);
    if (moves) {
      const iw = Math.round(pw / 3), ihh = Math.round(iw / aspect()), ix = x + pw - iw - 8, iy = y + ih - ihh - 8;
      g.fillStyle = '#fff'; g.fillRect(ix - 2, iy - 2, iw + 4, ihh + 4);
      drawShotFrame(g, s, ix, iy, iw, 1);
      g.fillStyle = 'rgba(0,0,0,.6)'; g.fillRect(ix, iy, 34, 18); g.fillStyle = '#fff'; g.font = `600 12px ${F}`; g.fillText('END', ix + 5, iy + 13);
    }
    g.strokeStyle = '#c9c6bd'; g.lineWidth = 1; g.strokeRect(x + 0.5, y + 0.5, pw - 1, ih - 1);
    g.fillStyle = tally; g.fillRect(x, y, 52, 24); g.fillStyle = '#fff'; g.font = `700 14px ${F}`; g.fillText(s.id, x + 8, y + 17);
    const c = s.camera.start, ty = y + ih + 24;
    g.fillStyle = ink; g.font = `700 16px ${F}`;
    g.fillText(`${SIZE_PLAIN[s.size] || s.size} (${s.size}) · ${r2(c.lens)} mm · ${s.duration} s`, x, ty);
    g.fillStyle = mute; g.font = `400 13px ${F}`;
    g.fillText(`${elevWord(s)} · ${s.move ? MOVE_WORDS[s.move.type] : 'locked off'}${s.camera_override ? ' · set in Blender' : ''} · TC ${tc(frames.get(s.id) || 1, fps)}`, x, ty + 19);
    g.fillStyle = ink; g.font = `400 14px ${F}`;
    const text = [s.title, s.action].filter(Boolean).join(': ') + (walkWords(s).length ? ` (${walkWords(s).join('; ')})` : '');
    wrapLines(g, text, pw, 3).forEach((l, k) => g.fillText(l, x, ty + 41 + k * 18));
  });
  g.fillStyle = mute; g.font = `400 12px ${F}`;
  g.fillText(`Dable storyboard · every frame rendered from the plan · ${new Date().toISOString().slice(0, 10)}`, gut, H - 14);
  return cv;
}
const canvasBlob = (cv, type = 'image/png') => new Promise((res, rej) => cv.toBlob(b => b ? res(b) : rej(new Error('Could not draw the sheet')), type));
async function saveStoryboard() { await save_(`${slugTitle()}_storyboard.png`, await canvasBlob(await storyboardCanvas())); }
// Every shot played at its real length, moves and walks included, slate burned in.
async function recordAnimatic() {
  const P = state.packet, shots = P.shots.filter(s => s.camera); if (!shots.length) return;
  const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const type = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  if (!type) throw new Error('This browser cannot record video');
  const fps = Math.trunc(+(P.project.fps ?? 24)), F = fontFamily();
  const W = 960, H = Math.round(W / aspect() / 2) * 2;
  const cv = document.createElement('canvas'); cv.width = W; cv.height = H; const g = cv.getContext('2d');
  const r = makeRenderer(document.createElement('canvas'), true); r.setPixelRatio(1);
  const starts = []; let acc = 0; for (const s of shots) { starts.push(acc); acc += s.duration; }
  const total = acc, frames = new Map(G.shotFrames(P).map(([s, a]) => [s.id, a]));
  const rec = new MediaRecorder(cv.captureStream(fps), { mimeType: type, videoBitsPerSecond: 6e6 }), parts = [];
  rec.ondataavailable = e => e.data.size && parts.push(e.data);
  const done = new Promise(res => (rec.onstop = res));
  rec.start(500);
  const t0 = performance.now();
  await new Promise(resolve => {
    const step = now => {
      const el_ = Math.min((now - t0) / 1000, total - 1e-6);
      let i = starts.length - 1; while (i > 0 && starts[i] > el_) i--;
      const s = shots[i], t = clamp((el_ - starts[i]) / s.duration, 0, 1);
      g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
      drawShotFrame(g, s, 0, Math.round((H - W / s.camera.aspect) / 2), W, t, r);
      const f = (frames.get(s.id) || 1) + Math.floor(t * s.duration * fps);
      g.fillStyle = 'rgba(0,0,0,.55)'; g.fillRect(0, H - 30, W, 30);
      g.fillStyle = '#fff'; g.font = `600 15px ${F}`;
      g.fillText(`${s.id}  ${tc(f, fps)}  ${s.size} · ${r2(G.cameraAt(s.camera, t, s, P).lens)} mm${s.move ? ' · ' + MOVE_WORDS[s.move.type] : ''}`, 12, H - 10);
      g.textAlign = 'right'; g.fillText(P.project.title, W - 12, H - 10); g.textAlign = 'left';
      state.busy.animatic = `Recording the animatic… ${Math.floor(el_)} of ${Math.ceil(total)} s`;
      const n = document.querySelector('[data-busy="animatic"]'); if (n) n.textContent = state.busy.animatic;
      if ((now - t0) / 1000 < total) requestAnimationFrame(step); else resolve();
    };
    requestAnimationFrame(step);
  });
  rec.stop(); await done; r.dispose();
  await save_(`${slugTitle()}_animatic.webm`, new Blob(parts, { type: 'video/webm' }));
}

// ---------------------------------------------------------------- export: zip kit
const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
function zip(files) {
  const enc = new TextEncoder(), chunks = [], central = [];
  let off = 0;
  const d = new Date(), time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  for (const f of files) {
    const name = enc.encode(f.name), data = typeof f.data === 'string' ? enc.encode(f.data) : f.data, crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    [[0, 0x04034b50, 4], [4, 20, 2], [6, 0x0800, 2], [8, 0, 2], [10, time, 2], [12, date, 2], [14, crc, 4], [18, data.length, 4], [22, data.length, 4], [26, name.length, 2], [28, 0, 2]].forEach(([o, v, n]) => n === 4 ? h.setUint32(o, v, true) : h.setUint16(o, v, true));
    chunks.push(new Uint8Array(h.buffer), name, data);
    const c = new DataView(new ArrayBuffer(46));
    [[0, 0x02014b50, 4], [4, 20, 2], [6, 20, 2], [8, 0x0800, 2], [10, 0, 2], [12, time, 2], [14, date, 2], [16, crc, 4], [20, data.length, 4], [24, data.length, 4], [28, name.length, 2], [30, 0, 2], [32, 0, 2], [34, 0, 2], [36, 0, 2], [38, 0, 4], [42, off, 4]].forEach(([o, v, n]) => n === 4 ? c.setUint32(o, v, true) : c.setUint16(o, v, true));
    central.push(new Uint8Array(c.buffer), name);
    off += 30 + name.length + data.length;
  }
  const cdSize = central.reduce((a, b) => a + b.length, 0), e = new DataView(new ArrayBuffer(22));
  [[0, 0x06054b50, 4], [4, 0, 2], [6, 0, 2], [8, files.length, 2], [10, files.length, 2], [12, cdSize, 4], [16, off, 4], [20, 0, 2]].forEach(([o, v, n]) => n === 4 ? e.setUint32(o, v, true) : e.setUint16(o, v, true));
  return new Blob([...chunks, ...central, new Uint8Array(e.buffer)], { type: 'application/zip' });
}
function b64utf8(s) { const b = new TextEncoder().encode(s); let out = ''; for (let i = 0; i < b.length; i += 0x8000) out += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(out); }
function exportPacket() { const p = clone(state.packet); for (const s of p.shots) delete s.camera; return p; }
function bridgeWithPacket() {
  const line = /^EMBEDDED_PACKET = None.*$/m;
  if (!line.test(BRIDGE_SRC)) throw new Error('bridge source is missing its packet slot');
  return BRIDGE_SRC.replace(line, `import base64 as _b64\nEMBEDDED_PACKET = json.loads(_b64.b64decode("${b64utf8(JSON.stringify(exportPacket()))}").decode("utf-8"))`);
}
function promptsMd(opts) {
  const P = state.packet, out = [`# ${P.project.title}: shot prompts`, '', P.project.logline, ''];
  for (const s of P.shots) out.push(`## ${s.id} ${s.title || ''}`.trim(), '', '```', compilePrompt(s, opts), '```', '', '**Check the take**', '', '```', qaPrompt(s), '```', '');
  return out.join('\n');
}
const NEGATIVE = 'cut, scene change, extra people, text, captions, watermark, camera shake, warped faces, extra limbs, flicker';
function promptsJson() {
  const out = {};
  for (const s of state.packet.shots) out[s.id] = { positive: compilePrompt(s, { tool: 'generic' }).split('\n').filter(l => l && !l.startsWith('Measured:')).join(' '), negative: NEGATIVE };
  return JSON.stringify(out, null, 1);
}
function slugTitle() { return slug(state.packet.project.title, 'dable'); }
async function save_(filename, data) {
  if (!caps.downloads) { toast('Saving files is not available in this view'); return; }
  try { await caps.downloads.save({ filename, data }); toast('Saved ' + filename); }
  catch (e) { if (e && e.code !== 'declined') toast(e.message || 'Could not save'); }
}
const README = t => `Dable kit: ${t}

What is here
  dable_scene.py   Blender script with your plan inside. It is also an add-on (File > Import > Dable shot packet).
  packet.json      The plan itself: world, people, light, shots and what you locked.
  prompts.md       One prompt per shot for image/video models, and a checklist to grade each take.
  storyboard.png   One panel per shot: opening frame, closing frame for moves and walks, size, lens, timecode.
  camera_report.md Exact numbers per shot: frames and timecode, lens and view angle, camera and target
                   position, height, pan/tilt, focus range, move distance and speed, light rig.

Build the scene (tested with Blender 5.3 only)
  Open Blender, Scripting tab, open dable_scene.py, Run Script.
  Or from a terminal:  blender -P dable_scene.py
  Every shot becomes a camera bound to a timeline marker, so Play shows the animatic.

Render previz and control passes (beauty, depth, lines, mask, normal)
  blender -b -P dable_scene.py -- --out renders --engine CYCLES --samples 16
  Options: --shots S01,S03  --frames first|ends|all  --passes beauty,depth  --save-blend

Back to Dable after editing in Blender
  Move cameras, props or people, then File > Export > Dable shot packet (.json), or:
  blender -b dable_previz.blend -P dable_scene.py -- --export-packet edited.json
  Open the file in Dable: Story > Start over or open a file > Open a packet. Moved cameras come back as "set in Blender",
  moved props and people as new marks, all locked as yours.

Real models instead of boxes
  Put a .glb/.fbx/.obj next to dable_scene.py and name it in the object's "Model file" field in Dable,
  or pick a Poly Haven model (downloaded on build). Each model is fitted to its box, so cameras stay right.

Final pixels
  Fastest, exact: render beauty in EEVEE or Cycles.
  AI look, still exact: style the first frame (prompts.md, "still"), then drive Wan 2.2 VACE with the depth/lines
  passes (16 fps, 4n+1 frames), or use frames-to-video in your video tool. Grade each take with the checklist,
  reframe in Dable's Deliver > Conform, and regenerate only what a reframe cannot fix.
`;
async function exportKit(opts) {
  const sheet = new Uint8Array(await (await canvasBlob(await storyboardCanvas())).arrayBuffer());
  const files = [
    { name: 'storyboard.png', data: sheet },
    { name: 'dable_scene.py', data: bridgeWithPacket() },
    { name: 'packet.json', data: JSON.stringify(exportPacket(), null, 1) },
    { name: 'prompts.md', data: promptsMd(opts) },
    { name: 'camera_report.md', data: cameraReportMd() },
    { name: 'README.txt', data: README(state.packet.project.title) },
    { name: 'prompts.json', data: promptsJson() },
  ];
  if (GR() && state.packet.shots.length) { const P = exportPacket(); files.push({ name: 'cut.edl', data: GR().edl(P) }, { name: 'cut.otio', data: GR().otio(P) }); }
  await save_(`${slugTitle()}_blender_kit.zip`, zip(files));
}

// ---------------------------------------------------------------- conform
function anchorKind(shot) { return ['EWS', 'WS', 'FS'].includes(shot.size) ? 'feet' : 'neck'; }
function contractPoints(shot) {
  const c = findChar(shot.subject); if (!c || !shot.camera) return null;
  const j = G.characterJoints(c), st = shot.camera.start, asp = shot.camera.aspect;
  const anchor = anchorKind(shot) === 'feet' ? [(j.ankle_l[0] + j.ankle_r[0]) / 2, (j.ankle_l[1] + j.ankle_r[1]) / 2, 0] : j.neck;
  const e = G.project(j.eyes, st, asp), a = G.project(anchor, st, asp);
  return e && a ? [[e[0], e[1]], [a[0], a[1]]] : null;
}
// Similarity transform that puts the take's eyes and anchor where the contract wants them.
function solveReframe(shot, w, h) {
  const cp = contractPoints(shot), pts = state.conform.pts;
  if (!cp || pts.length < 2) return null;
  const W = w, H = Math.round(w / shot.camera.aspect);
  const E = [cp[0][0] * W, cp[0][1] * H], A = [cp[1][0] * W, cp[1][1] * H];
  const e = [pts[0][0] * w, pts[0][1] * h], a = [pts[1][0] * w, pts[1][1] * h];
  const ve = [A[0] - E[0], A[1] - E[1]], vm = [a[0] - e[0], a[1] - e[1]];
  const k = Math.hypot(...ve) / Math.max(1e-6, Math.hypot(...vm));
  const th = Math.atan2(ve[1], ve[0]) - Math.atan2(vm[1], vm[0]);
  const cs = Math.cos(th), sn = Math.sin(th);
  const tx = E[0] - k * (cs * e[0] - sn * e[1]), ty = E[1] - k * (sn * e[0] + cs * e[1]);
  // does the moved take still cover the whole output frame?
  const inv = (X, Y) => { const x = (X - tx) / k, y = (Y - ty) / k; return [cs * x + sn * y, -sn * x + cs * y]; };
  const corners = [[0, 0], [W, 0], [0, H], [W, H]].map(([X, Y]) => inv(X, Y));
  const covered = corners.every(([x, y]) => x >= -0.5 && y >= -0.5 && x <= w + 0.5 && y <= h + 0.5);
  const sizeErr = Math.abs(1 - 1 / k), posErr = Math.hypot((e[0] / w) - cp[0][0], (e[1] / h) - cp[0][1]);
  return { k, th, tx, ty, W, H, covered, sizeErr, posErr, E, A };
}
function ffmpegFor(R) {
  if (!R) return '';
  const deg_ = deg(R.th);
  if (Math.abs(deg_) < 0.3) {
    return `ffmpeg -i take.mp4 -vf "scale=iw*${R.k.toFixed(4)}:-2,crop=${R.W}:${R.H}:${Math.max(0, Math.round(-R.tx))}:${Math.max(0, Math.round(-R.ty))}" -c:a copy conformed.mp4`;
  }
  return `ffmpeg -i take.mp4 -vf "scale=iw*${R.k.toFixed(4)}:-2,rotate=${R.th.toFixed(5)}:c=black,crop=${R.W}:${R.H}" -c:a copy conformed.mp4\n# rotation present: use Dable's in-browser export for an exact result, or check the crop offset by eye`;
}
function drawConform() {
  const cf = state.conform, shot = curShot(), cv = cf.canvas; if (!cv || !shot) return;
  const src = cf.video || cf.img; if (!src) return;
  const w = cf.video ? cf.video.videoWidth : cf.img.naturalWidth, h = cf.video ? cf.video.videoHeight : cf.img.naturalHeight;
  if (!w || !h) return;
  const g = cv.getContext('2d');
  const R = cf.preview ? solveReframe(shot, w, h) : null;
  if (R) {
    cv.width = R.W; cv.height = R.H; g.fillStyle = '#000'; g.fillRect(0, 0, R.W, R.H);
    g.setTransform(R.k * Math.cos(R.th), R.k * Math.sin(R.th), -R.k * Math.sin(R.th), R.k * Math.cos(R.th), R.tx, R.ty); g.drawImage(src, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0);
  } else { cv.width = w; cv.height = h; g.drawImage(src, 0, 0); }
  const cp = contractPoints(shot), W = cv.width, H = cv.height;
  if (cp) {
    g.strokeStyle = '#e5322d'; g.lineWidth = Math.max(2, W / 400);
    const [E, A] = cp.map(p => [p[0] * W, p[1] * H]);
    g.setLineDash([6, 6]); g.beginPath(); g.moveTo(0, E[1]); g.lineTo(W, E[1]); g.stroke(); g.setLineDash([]);
    for (const p of [E, A]) { g.beginPath(); g.arc(p[0], p[1], W / 90, 0, 7); g.stroke(); }
  }
  if (!R) {
    g.fillStyle = '#fff'; g.strokeStyle = '#000';
    cf.pts.forEach((p, i) => { g.beginPath(); g.arc(p[0] * W, p[1] * H, W / 140, 0, 7); g.fill(); g.stroke(); g.font = `${Math.round(W / 60)}px sans-serif`; g.fillText(i ? 'anchor' : 'eyes', p[0] * W + 8, p[1] * H - 8); });
  }
}
async function exportConformedVideo(shot) {
  const cf = state.conform, v = cf.video; if (!v) return;
  const R = solveReframe(shot, v.videoWidth, v.videoHeight); if (!R) { toast('Mark the eyes and the anchor first'); return; }
  const cv = document.createElement('canvas'); cv.width = R.W; cv.height = R.H; const g = cv.getContext('2d');
  const types = ['video/webm;codecs=vp9', 'video/webm;codecs=vp8', 'video/webm'];
  const type = types.find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
  if (!type) { toast('This browser cannot record video; use the ffmpeg line'); return; }
  const rec = new MediaRecorder(cv.captureStream(30), { mimeType: type, videoBitsPerSecond: 8e6 }), parts = [];
  rec.ondataavailable = e => e.data.size && parts.push(e.data);
  const done = new Promise(res => (rec.onstop = res));
  v.pause(); v.currentTime = 0; await new Promise(r => (v.onseeked = r));
  rec.start();
  const draw = () => { g.fillStyle = '#000'; g.fillRect(0, 0, R.W, R.H); g.setTransform(R.k * Math.cos(R.th), R.k * Math.sin(R.th), -R.k * Math.sin(R.th), R.k * Math.cos(R.th), R.tx, R.ty); g.drawImage(v, 0, 0); g.setTransform(1, 0, 0, 1, 0, 0); if (!v.ended) requestAnimationFrame(draw); };
  v.muted = true; await v.play(); draw();
  await new Promise(r => (v.onended = r)); rec.stop(); await done;
  await save_(`${shot.id}_conformed.webm`, new Blob(parts, { type: 'video/webm' }));
}
function conformEl(shot) {
  const cf = state.conform, out = [];
  out.push(el('h3', {}, 'Conform a take', el('span', { class: 'aside', text: 'generate loose, crop to the contract' })));
  out.push(el('p', { class: 'note', text: `Load a frame or clip your video tool made for ${shot.id}. Click the eyes, then ${anchorKind(shot) === 'feet' ? 'the floor between the feet' : 'the base of the neck'}. Dable moves and scales the take until both sit where this shot says.` }));
  const input = el('input', { type: 'file', accept: 'image/*,video/*', onchange: e => {
    const f = e.target.files[0]; if (!f) return;
    cf.pts = []; cf.preview = false; cf.img = null; cf.video = null;
    const url = URL.createObjectURL(f);
    if (f.type.startsWith('video/')) { const v = document.createElement('video'); v.src = url; v.muted = true; v.playsInline = true; v.preload = 'auto'; v.onloadeddata = () => { cf.video = v; renderInspector(); }; v.onseeked = drawConform; }
    else { const im = new Image(); im.onload = () => { cf.img = im; renderInspector(); }; im.src = url; }
  } });
  out.push(input);
  if (cf.img || cf.video) {
    const cv = el('canvas', {}); cf.canvas = cv;
    cv.addEventListener('click', e => {
      if (cf.preview) return;
      const r = cv.getBoundingClientRect(), p = [(e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height];
      cf.pts = cf.pts.length >= 2 ? [p] : cf.pts.concat([p]); drawConform(); renderInspector();
    });
    out.push(el('div', { class: 'conform' }, cv));
    if (cf.video) out.push(el('input', { type: 'range', min: 0, max: 1000, value: 0, style: 'width:100%', oninput: e => { cf.video.currentTime = cf.video.duration * e.target.value / 1000; } }));
    out.push(el('div', { class: 'btns' },
      el('button', { class: 'mini', disabled: !caps.sample || !caps.limits.images || state.busy.pts, onclick: () => run('pts', () => proposeConformPoints(shot)) }, 'Let Claude find the points'),
      el('button', { class: 'mini', onclick: () => { cf.pts = []; cf.preview = false; renderInspector(); } }, 'Clear'),
      el('button', { class: 'mini', disabled: cf.pts.length < 2, onclick: () => { cf.preview = !cf.preview; renderInspector(); } }, cf.preview ? 'Show original' : 'Show conformed')));
    const w = cf.video ? cf.video.videoWidth : cf.img.naturalWidth, h = cf.video ? cf.video.videoHeight : cf.img.naturalHeight;
    const R = solveReframe(shot, w, h);
    if (R) {
      const verdict = !R.covered ? ['bad', `Cannot fix by cropping: the take is ${R.k < 1 ? 'tighter than the shot' : 'off-centre past the edge'}. Regenerate ${R.k < 1 ? `about ${Math.round((1 / R.k - 1) * 100)}% wider` : 'with the subject nearer the planned spot'}.`]
        : R.sizeErr < 0.03 && R.posErr < 0.03 && Math.abs(deg(R.th)) < 1 ? ['ok', 'Already matches the shot.'] : ['ok', 'Fixable by reframing. Preview it, then export.'];
      out.push(el('div', { class: 'kv' }, el('span', { text: 'Scale' }), el('span', { text: `${R.k.toFixed(3)}×` }), el('span', { text: 'Turn' }), el('span', { text: `${deg(R.th).toFixed(2)}°` }),
        el('span', { text: 'Eyes off by' }), el('span', { text: `${Math.round(R.posErr * 100)}% of frame` })), el('p', { class: 'note ' + verdict[0], text: verdict[1] }));
      if (R.covered) {
        out.push(el('pre', { class: 'out', text: ffmpegFor(R) }));
        if (cf.video) out.push(el('div', { class: 'btns' }, el('button', { class: 'btn', disabled: !caps.downloads, onclick: () => exportConformedVideo(shot) }, 'Export conformed clip (.webm)')));
      }
    }
    requestAnimationFrame(drawConform);
  }
  return out;
}

function stageDeliver() {
  const shot = curShot(), cf = state.conform, out = [];
  out.push(el('h2', { text: 'Deliver' }), el('p', { class: 'lede', text: 'One plan, three outputs: a Blender scene that matches this viewfinder exactly, prompts that describe the same shot in words, and a check that holds every take to it.' }));
  if (!caps.downloads) out.push(el('p', { class: 'note warn', text: 'Saving files is not available in this view. Copy the text below instead.' }));
  out.push(el('div', { class: 'btns' },
    el('button', { class: 'btn primary', disabled: !caps.downloads, onclick: () => exportKit({ tool: cf.tool, loose: cf.loose }) }, 'Blender kit', el('span', { class: 'k', text: '.zip' })),
    el('button', { class: 'btn', disabled: !caps.downloads, onclick: () => save_(`${slugTitle()}.packet.json`, JSON.stringify(exportPacket(), null, 1)) }, 'Packet', el('span', { class: 'k', text: '.json' })),
    el('button', { class: 'btn', disabled: !caps.downloads, onclick: () => save_(`${slugTitle()}_prompts.md`, promptsMd({ tool: cf.tool, loose: cf.loose })) }, 'Prompts', el('span', { class: 'k', text: '.md' })),
    el('button', { class: 'btn', disabled: !caps.downloads, onclick: () => save_(`${slugTitle()}_camera_report.md`, cameraReportMd()) }, 'Camera report', el('span', { class: 'k', text: '.md' })),
    el('button', { class: 'btn', disabled: !caps.downloads || !shot, onclick: () => save_(`${shot.id}_frame.jpg`, dataUrlBlob(renderStill(shot, null, 1280))) }, 'This frame', el('span', { class: 'k', text: '.jpg' })),
    el('button', { class: 'btn', disabled: !caps.downloads || state.busy.board, onclick: () => run('board', saveStoryboard) }, 'Storyboard', el('span', { class: 'k', text: '.png' })),
    el('button', { class: 'btn', disabled: !caps.downloads || state.busy.animatic, onclick: () => run('animatic', recordAnimatic) }, 'Animatic', el('span', { class: 'k', text: '.webm' }))));
  if (state.busy.animatic) out.push(el('p', { class: 'note', 'data-busy': 'animatic' }, el('span', { class: 'spin' }), state.busy.animatic === true ? 'Recording the animatic in real time…' : state.busy.animatic));
  if (!shot) return out;
  out.push(el('h3', {}, `Prompt · ${shot.id}`, el('span', { class: 'aside', text: 'built from the plan, not written by AI' })));
  out.push(el('div', { class: 'chips' }, ...[['generic', 'Any video model'], ['image', 'Restyle a still'], ['flow', 'Frames to video'], ['wan', 'Wan 2.2 VACE']].map(([k, t]) => el('button', { class: 'chip', 'aria-pressed': cf.tool === k ? 'true' : 'false', onclick: () => { cf.tool = k; renderInspector(); } }, t))));
  out.push(el('label', { class: 'toggle note' }, el('input', { type: 'checkbox', checked: cf.loose, onchange: e => { cf.loose = e.target.checked; renderInspector(); } }), 'Generate one size wider, then conform (recommended)'));
  const text = compilePrompt(shot, { tool: cf.tool, loose: cf.loose });
  out.push(el('pre', { class: 'out', text }), el('div', { class: 'btns' }, el('button', { class: 'mini', onclick: () => copy(text) }, 'Copy prompt'), el('button', { class: 'mini', onclick: () => copy(qaPrompt(shot)) }, 'Copy take checklist')));
  out.push(el('p', { class: 'note', text: 'Checklist works with any model that watches video (for example ChatGPT) or with Claude on still frames.' }));
  out.push(...conformEl(shot));
  out.push(el('details', {}, el('summary', { text: 'How the pieces fit' }), el('ol', { class: 'note' },
    el('li', { text: 'Run dable_scene.py in Blender: same cameras, same framing as here, plus depth, line, mask and normal passes.' }),
    el('li', { text: 'Either render the beauty pass as final (exact), or restyle the first frame and drive a video model with the passes.' }),
    el('li', { text: 'Grade each take with the checklist. Conform what a crop can fix; regenerate only the rest.' }),
    el('li', { text: 'Cut in Blender’s video editor or DaVinci Resolve.' }))));
  return out;
}
function dataUrlBlob(u) { const [h, b] = u.split(','), bin = atob(b), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type: h.slice(5, h.indexOf(';')) }); }
async function copy(t) { try { await navigator.clipboard.writeText(t); toast('Copied'); } catch { toast('Copy blocked here; select the text and copy it'); } }

// ---------------------------------------------------------------- persistence
const DOC = 'dable/project';
async function save() {
  const data = JSON.stringify({ packet: exportPacket(), answers: state.answers, questions: state.questions, notes: state.notes, refs: state.refs, models: state.models, shotId: state.shotId, at: Date.now() });
  try { localStorage.setItem('dable:project', data); } catch { /* storage may be blocked */ }
  if (caps.db) { try { await caps.db.doc(DOC).set({ json: data, at: Date.now() }); } catch (e) { console.warn('db save', e); } }
}
function restore(d) {
  try {
    const o = JSON.parse(d);
    state.packet = normalize(o.packet); state.answers = o.answers || {}; state.questions = o.questions || []; state.notes = o.notes || [];
    state.refs = o.refs || {}; state.models = o.models || {}; state.shotId = o.shotId || state.packet.shots[0]?.id || null;
    return true;
  } catch { return false; }
}
function blankPacket() { return { project: { title: 'Untitled', aspect: '2.39:1' }, world: { name: 'Set', time_of_day: 'afternoon', ground: { size: [20, 20] }, objects: [], characters: [{ id: 'a', name: 'A', position: [0, 0, 0], facing: 270 }] }, light: { mood: 'natural' }, shots: [{ id: 'S01', framing: 'single', subject: 'a', size: 'MS' }] }; }
function loadPacket(p) {
  const d = p._dable;
  state.packet = normalize(p); state.packet._dable = d || { origin: {}, script: '' };
  state.shotId = state.packet.shots[0]?.id || null; state.questions = []; state.answers = {}; state.notes = []; state.refs = {}; state.models = {}; state.matched = null;
  thumbs.clear(); vfSize = layoutViewport(); changed();
}

// ---------------------------------------------------------------- boot
function initControls() {
  $('#projTitle').addEventListener('change', e => { state.packet.project.title = e.target.value || 'Untitled'; mark('project:title', 'you'); changed({ quiet: true }); });
  $('#addShot').addEventListener('click', () => {
    const base = curShot(), id = nextShotId();
    const s = base ? Object.assign(clone(base), { id, title: '', action: '' }) : { id, framing: 'single', subject: chars()[0]?.id, size: 'MS', lens: 35 };
    delete s.camera; state.packet.shots.push(s); state.shotId = id; state.stage = 'camera'; changed();
  });
  $('#flatToggle').addEventListener('change', () => { thumbs.clear(); changed({ quiet: true }); });
  $('#guideToggle').addEventListener('change', drawViewfinder);
  $('#scrub').addEventListener('input', e => { state.t = e.target.value / 1000; drawViewfinder(); drawPlan(); });
  $('#playBtn').addEventListener('click', () => {
    const shot = curShot(); if (!shot || state.playing) return;
    state.playing = true; const dur = shot.duration * 1000, t0 = performance.now();
    const step = now => { state.t = clamp((now - t0) / dur, 0, 1); $('#scrub').value = state.t * 1000; drawViewfinder(); drawPlan(); if (state.t < 1 && state.playing) requestAnimationFrame(step); else state.playing = false; };
    requestAnimationFrame(step);
  });
  new MutationObserver(() => drawPlan()).observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
  matchMedia('(prefers-color-scheme: light)').addEventListener?.('change', drawPlan);
  addEventListener('keydown', e => {
    if (/INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName || '')) return;
    const a = state.packet.shots, i = a.findIndex(s => s.id === state.shotId);
    if (e.key === 'ArrowDown' || e.key === 'j') { e.preventDefault(); if (i < a.length - 1) selectShot(a[i + 1].id); }
    if (e.key === 'ArrowUp' || e.key === 'k') { e.preventDefault(); if (i > 0) selectShot(a[i - 1].id); }
    if (e.key === ' ') { e.preventDefault(); $('#playBtn').click(); }
    if (/^[1-6]$/.test(e.key)) { state.stage = STAGES[+e.key - 1][0]; state.gallery = null; renderRail(); renderInspector(); }
  });
  let rz = 0;
  new ResizeObserver(() => { cancelAnimationFrame(rz); rz = requestAnimationFrame(() => { vfSize = layoutViewport(); drawViewfinder(); drawPlan(); }); }).observe($('.stage-center'));
}
function boot() {
  let saved = null; try { saved = localStorage.getItem('dable:project'); } catch { /* ignore */ }
  if (!(saved && restore(saved))) { state.packet = normalize(clone(EXAMPLE)); state.packet._dable = { origin: {}, script: EXAMPLE_SCRIPT }; state.shotId = state.packet.shots[0].id; state.stage = 'camera'; state.shotId = 'S04'; }
  initControls(); initPlan();
  vfSize = layoutViewport();
  changed();
  // the shared copy, if this view has one, wins over the local copy
  useCap('db').then(db => {
    caps.db = db || null; if (!db) return;
    const timer = setTimeout(() => {}, 10000);
    db.doc(DOC).get().then(snap => { clearTimeout(timer); if (snap.exists && !snap.metadata?.fromCache) { const d = snap.data(); if (d && d.json && restore(d.json)) { thumbs.clear(); vfSize = layoutViewport(); changed(); } } }).catch(e => { clearTimeout(timer); console.warn('db load', e); });
  });
}
const EXAMPLE_SCRIPT = 'A rooftop at dusk. Maya has a one-way train ticket in her pocket. Her older brother Ravi thinks she came up to watch the sunset like when they were kids. She tells him she is leaving the city for good. He does not argue. She leaves the ticket on the ledge and goes down the stairs.';
boot();
