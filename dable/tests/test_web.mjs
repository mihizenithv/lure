// End-to-end check of the web desk in headless Chromium.
// Claude, downloads and storage are replaced by stand-ins so every path runs
// offline; three.js and the font are served from a local npm install.
//
//   THREE_DIR=/path/to/node_modules/three FONT_DIR=/path/to/archivo/package \
//   OUT=/tmp/dable_web node tests/test_web.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import fs from 'node:fs';
import path from 'node:path';

const WEB = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', 'web');
const THREE_DIR = process.env.THREE_DIR, FONT_DIR = process.env.FONT_DIR, OUT = process.env.OUT || '/tmp/dable_web';
fs.mkdirSync(OUT, { recursive: true });
const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.json': 'application/json', '.woff2': 'font/woff2' };
const fail = []; const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fail.push(m); };

const mock = () => {
  window.__calls = []; window.__saved = [];
  const b64 = buf => { let s = ''; const u = new Uint8Array(buf); for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000)); return btoa(s); };
  const reply = p => {
    if (p.includes("Dable's interviewer")) return { questions: [
      { id: 'q1', ask: 'When Maya says it, how close are we?', why: 'decides how private the moment feels', kind: 'visual', visual_param: 'size', shot_id: 'S04', options: [{ label: 'Waist up', value: 'MS' }, { label: 'Chest up', value: 'MCU' }, { label: 'Just her face', value: 'CU' }] },
      { id: 'q2', ask: 'Does Ravi try to stop her?', why: 'sets the ending', kind: 'choice', options: [{ label: 'No, he lets her go', value: 'no' }, { label: 'He reaches for her', value: 'reach' }] }],
      assumptions: ['Two characters only', 'One location'] };
    if (p.includes("Dable's planner")) return { project: { title: 'The Last Stair', logline: 'x', aspect: '2.39:1' },
      world: { name: 'Rooftop, golden hour', time_of_day: 'golden', sun_azimuth: 240, ground: { size: [24, 24], color: '#5d5a55' },
        objects: [{ id: 'ledge', name: 'Parapet', kind: 'wall', size: [10, 0.3, 1], position: [0, 3.2, 0], color: '#8a8278' }, { id: 'tank', name: 'Water tank', kind: 'tank', size: [2.2, 2.2, 3.2], position: [-4.5, 0.5, 0] }, { id: 'bogus', kind: 'spaceship', size: [1, 1, 1], position: [2, 2, 0] }],
        characters: [{ id: 'maya', name: 'Maya', height: 1.68, position: [0.2, 2.5, 0], facing: 250, pose: 'stand' }, { id: 'ravi', name: 'Ravi', height: 1.8, position: [-0.9, 0.6, 0], facing: 62, pose: 'reach' }] },
      light: { mood: 'natural', subject: 'maya', key_azimuth: 40 },
      shots: [{ id: 'S01', framing: 'single', subject: 'maya', size: 'WS', elevation: 'high', azimuth: 140, lens: 24 }, { id: 'S04', framing: 'single', subject: 'maya', size: 'MS', elevation: 'eye', lens: 50 }, { id: 'S08', framing: 'single', subject: 'ravi', size: 'CU', lens: 85, move: { type: 'teleport' } }],
      notes: ['Moved to golden hour'] };
    if (p.includes('Find real film shots')) return { refs: [{ film: 'In the Mood for Love', year: '2000', url: 'https://example.org/still', what: 'tight framing', match: 'private moment' }, { film: 'Bad', year: '', url: 'javascript:alert(1)', what: 'x' }], search_terms: ['low angle medium close up dusk'] };
    if (p.includes('downloadable 3D models')) return { models: [{ title: 'Water tank', site: 'Poly Haven', url: 'https://polyhaven.com/a/water_tank_test', license: 'CC0', format: 'glb', polyhaven_id: 'water_tank_test', why: 'right shape' }], image_to_3d: 'Not needed.' };
    if (p.includes('Find real photographs')) return { refs: [{ film: 'Rooftops', url: 'https://example.org/roof', what: 'palette' }], search_terms: ['rooftop dusk'], props: ['antenna', 'pigeon coop'] };
    if (p.includes('Estimate the camera setup')) return { size: 'CU', elevation: 'low', elevation_deg: -20, lens_mm: 40, azimuth: 30, screen: [0.4, 0.4], dutch: 0, framing: 'single', confidence: 0.6, notes: 'lens is a guess' };
    if (p.includes('In this frame')) return { eyes: [0.4, 0.4], anchor: [0.4, 0.6], visible: true };
    return {};
  };
  const sample = async (prompt, opts = {}) => { window.__calls.push({ prompt: prompt.slice(0, 80), webSearch: !!opts.webSearch, images: (opts.images || []).length, tier: opts.modelTier }); if (opts.onText) opts.onText({ text: '{"q', delta: '{"q' }); await new Promise(r => setTimeout(r, 30)); return { text: '```json\n' + JSON.stringify(reply(prompt)) + '\n```', sources: opts.webSearch ? [{ url: 'https://example.org/src', title: 'A source' }] : [] }; };
  sample.limits = async () => ({ images: true, webSearch: true });
  window.claude = { use: async name => {
    if (name === 'sample') return sample;
    if (name === 'downloads') return { save: async ({ filename, data }) => { const b = data instanceof Blob ? data : new Blob([data]); window.__saved.push({ filename, b64: b64(await b.arrayBuffer()) }); return { status: 'saved' }; } };
    return null;
  } };
};

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1500, height: 940 } });
const errors = [];
page.on('pageerror', e => errors.push(String(e)));
page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
await page.route('**/*', async route => {
  const u = new URL(route.request().url());
  let file = null;
  if (u.host === 'dable.test') file = path.join(WEB, u.pathname === '/' ? 'index.html' : u.pathname);
  else if (u.host === 'cdn.jsdelivr.net' && u.pathname.startsWith('/npm/three@')) file = path.join(THREE_DIR, u.pathname.replace(/^\/npm\/three@[^/]+\//, ''));
  else if (u.host === 'cdn.jsdelivr.net' && u.pathname.includes('fontsource-variable/archivo')) file = path.join(FONT_DIR, u.pathname.replace(/^.*archivo@[^/]+\//, ''));
  if (file && fs.existsSync(file)) return route.fulfill({ body: fs.readFileSync(file), contentType: MIME[path.extname(file)] || 'application/octet-stream' });
  return route.fulfill({ status: 404, body: '' });
});
await page.addInitScript(mock);
const t0 = Date.now();
await page.goto('http://dable.test/');
await page.waitForFunction(() => document.querySelectorAll('#shotList li').length === 7);
await page.waitForFunction(() => [...document.querySelectorAll('#shotList img')].every(i => i.src.startsWith('data:image/jpeg')), null, { timeout: 20000 });
ok(true, `loaded, 7 shots with rendered thumbnails in ${Date.now() - t0} ms`);
await page.screenshot({ path: `${OUT}/01_desk_camera.png` });
const rep = await page.textContent('#inspector .kv');
ok(['Frames', 'Lens', 'Camera at', 'Looks at', 'Heading', 'Focus', 'Move'].every(k => rep.includes(k)) && /\d+:\d\d:\d\d/.test(rep), 'camera report shows frames/timecode, lens, position, target, pan/tilt, focus, move');
const hud0 = await page.textContent('#hud'); console.log('     HUD:', hud0);

// show, don't ask: size gallery rendered from this scene
await page.click('button:has-text("Show me") >> nth=0');
await page.waitForSelector('.gallery .opt img');
const nOpts = await page.$$eval('.gallery .opt', a => a.length);
ok(nOpts === 5, `size gallery shows ${nOpts} renders of S04`);
await page.screenshot({ path: `${OUT}/02_size_gallery.png` });
await page.click('.gallery .opt:has-text("Face")');
let st = await page.evaluate(() => { const p = JSON.parse(localStorage.getItem('dable:project') || 'null'); return null; });
await page.waitForTimeout(1400);
st = await page.evaluate(() => JSON.parse(localStorage.getItem('dable:project')));
const s04 = st.packet.shots.find(s => s.id === 'S04');
ok(s04.size === 'CU' && st.packet._dable.origin['shot:S04:size'] === 'you', 'picking "Face" sets S04 to CU and locks it');

// drag the eye target in the viewfinder
const vp = await page.$('#viewport'); const box = await vp.boundingBox();
const ring = await page.$('#overlay circle.hit'); const rb = await ring.boundingBox();
await page.mouse.move(rb.x + rb.width / 2, rb.y + rb.height / 2); await page.mouse.down();
await page.mouse.move(box.x + box.width * 0.62, box.y + box.height * 0.33, { steps: 6 }); await page.mouse.up();
await page.waitForTimeout(1400);
st = await page.evaluate(() => JSON.parse(localStorage.getItem('dable:project')));
const scr = st.packet.shots.find(s => s.id === 'S04').screen;
ok(Math.abs(scr[0] - 0.62) < 0.02 && Math.abs(scr[1] - 0.33) < 0.02, `dragging the ring moves the eyes to ${scr.map(v => v.toFixed(3))}`);
const landed = await page.evaluate(() => { const D = globalThis.DableGeo; return null; });
void landed;

// story: interview, visual answer, build plan; your lock survives
await page.click('#rail button:has-text("Story")');
await page.click('text=Interview me');
await page.waitForSelector('.q');
const nq = await page.$$eval('.q', a => a.length), nqImg = await page.$$eval('.q .gallery img', a => a.length);
ok(nq === 2 && nqImg === 3, `interview: ${nq} questions, the visual one rendered as ${nqImg} frames`);
await page.screenshot({ path: `${OUT}/03_interview.png` });
await page.click('.q .chip:has-text("No, he lets her go")');
await page.click('text=Build the plan from');
await page.waitForFunction(() => document.querySelectorAll('#shotList li').length >= 7 && !document.querySelector('.spin'));
await page.waitForTimeout(1400);
st = await page.evaluate(() => JSON.parse(localStorage.getItem('dable:project')));
const ids = st.packet.shots.map(s => s.id), S4 = st.packet.shots.find(s => s.id === 'S04');
ok(S4.size === 'CU' && Math.abs(S4.screen[0] - 0.62) < 0.02, `plan merge kept your locked S04 size (${S4.size}) and framing`);
ok(S4.lens === 50 && st.packet.world.time_of_day === 'golden', 'plan merge applied Claude’s unlocked changes (lens 50, golden hour)');
ok(!st.packet.world.objects.some(o => o.kind === 'spaceship') && !st.packet.shots.find(s => s.id === 'S08').move, 'unknown kinds and moves from Claude are cleaned up');
ok(ids.join(',') === 'S01,S04,S08', `untouched shots follow Claude's plan, touched ones stay: ${ids.join(',')}`);

// camera: references through web search
await page.click('#rail button:has-text("Camera")');
await page.click('#shotList li[data-id="S04"]');
await page.click('text=Find films with this shot');
await page.waitForSelector('.ref');
const refLinks = await page.$$eval('.ref a', a => a.map(x => x.href));
ok(refLinks.includes('https://example.org/still') && !refLinks.some(h => h.startsWith('javascript')), 'references listed, unsafe link dropped');
const call = await page.evaluate(() => window.__calls.find(c => c.prompt.startsWith('Find real film shots')));
ok(call && call.webSearch, 'reference search asked Claude with web search on');
await page.screenshot({ path: `${OUT}/04_refs.png` });

// world: models for a prop
await page.click('#rail button:has-text("World")');
await page.click('.list-item:has-text("Water tank") >> div >> nth=0');
await page.click('text=Find models on the web');
await page.waitForSelector('text=Use in Blender');
await page.click('text=Use in Blender');
await page.waitForTimeout(1400);
st = await page.evaluate(() => JSON.parse(localStorage.getItem('dable:project')));
ok(st.packet.world.objects.find(o => o.id === 'tank').asset.polyhaven === 'water_tank_test', 'Poly Haven model attached to the tank');
await page.screenshot({ path: `${OUT}/05_world_models.png` });

// deliver: export the kit
await page.click('#rail button:has-text("Deliver")');
await page.click('text=Blender kit');
await page.waitForFunction(() => window.__saved.length > 0);
const saved = await page.evaluate(() => window.__saved);
const kit = saved.find(s => s.filename.endsWith('.zip'));
fs.writeFileSync(`${OUT}/kit.zip`, Buffer.from(kit.b64, 'base64'));
ok(!!kit, `kit saved as ${kit.filename} (${Buffer.from(kit.b64, 'base64').length} bytes)`);
const kitText = Buffer.from(kit.b64, 'base64').toString('latin1');
ok(kitText.includes('camera_report.md') && kitText.includes('## S04'), 'kit includes camera_report.md with every shot');
ok(kitText.includes('storyboard.png') && kitText.includes('\x89PNG'), 'kit includes storyboard.png');
await page.click('button:has-text("This frame")');
await page.waitForFunction(() => window.__saved.some(s => s.filename.endsWith('_frame.jpg')));
const fr = (await page.evaluate(() => window.__saved)).find(s => s.filename.endsWith('_frame.jpg'));
fs.writeFileSync(`${OUT}/${fr.filename}`, Buffer.from(fr.b64, 'base64'));
const prompt = await page.textContent('pre.out');
ok(prompt.includes('Camera') && prompt.includes('Measured:'), 'prompt compiled from the plan');
await page.screenshot({ path: `${OUT}/06_deliver.png` });

// conform: a fake "AI take" = the viewfinder frame shrunk to 80% and shifted
const cp = await page.evaluate(() => {
  const D = globalThis.DableGeo, p = JSON.parse(localStorage.getItem('dable:project')).packet, s = p.shots.find(x => x.id === 'S04');
  const cam = D.solveShot(s, p), c = p.world.characters.find(x => x.id === s.subject), j = D.characterJoints(c);
  return [D.project(j.eyes, cam.start, cam.aspect), D.project(j.neck, cam.start, cam.aspect)].map(v => [v[0], v[1]]);
});
const take = await page.evaluate(async b64 => {
  const im = new Image(); im.src = 'data:image/jpeg;base64,' + b64; await im.decode();
  const w = 1280, h = Math.round(1280 / 2.39), c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d'); g.fillStyle = '#222'; g.fillRect(0, 0, w, h);
  g.drawImage(im, 0.1 * w + 40, 0.1 * h - 10, 0.8 * w, 0.8 * h);
  return { w, h, draw: c.toDataURL('image/png') };
}, fr.b64);
fs.writeFileSync(`${OUT}/take.png`, Buffer.from(take.draw.split(',')[1], 'base64'));
await page.setInputFiles('.inspector input[type=file]', `${OUT}/take.png`);
await page.waitForSelector('.conform canvas');
await page.waitForTimeout(300);
await (await page.$('.conform canvas')).scrollIntoViewIfNeeded();
const cv = await (await page.$('.conform canvas')).boundingBox();
const tp = cp.map(([x, y]) => [(0.1 * take.w + 40 + 0.8 * take.w * x) / take.w, (0.1 * take.h - 10 + 0.8 * take.h * y) / take.h]);
for (const [x, y] of tp) { await page.mouse.click(cv.x + x * cv.width, cv.y + y * cv.height); await page.waitForTimeout(150); }
await page.waitForSelector('.kv');
const kv = await page.textContent('.inspector .kv:last-of-type');
const scale = parseFloat(/Scale([\d.]+)/.exec(kv)?.[1] || 'NaN');
ok(Math.abs(scale - 1.25) < 0.02, `conform recovers the take's scale: ${scale} (expected 1.25)`);
const ff = await page.textContent('.inspector pre.out:last-of-type');
ok(/ffmpeg .*scale=iw\*1\.2[45]/.test(ff), 'ffmpeg reframe command produced');
await page.click('text=Show conformed');
await page.waitForTimeout(300);
await page.screenshot({ path: `${OUT}/07_conform.png` });

// latency
await page.click('#rail button:has-text("Camera")');
const lat = await page.evaluate(async () => {
  const D = globalThis.DableGeo, p = JSON.parse(localStorage.getItem('dable:project')).packet;
  const t0 = performance.now(); for (let i = 0; i < 200; i++) for (const s of p.shots) D.solveShot(s, p); return (performance.now() - t0) / (200 * p.shots.length);
});
for (const b of await page.$$('button:has-text("Show me")')) { await b.click(); break; }
await page.waitForSelector('.gallery .opt img');
const hud = await page.textContent('#hud');
console.log(`     solver: ${(lat * 1000).toFixed(1)} µs per shot; HUD: ${hud}`);
fs.writeFileSync(`${OUT}/latency.txt`, `solver_us_per_shot=${(lat * 1000).toFixed(2)}\nhud=${hud}\n`);

// ---------------- prototype 2: walks, Blender overrides, storyboard, animatic
const ringAt = async () => page.evaluate(() => { const c = document.querySelector('#overlay circle.target'); return c ? [+c.getAttribute('cx'), +c.getAttribute('cy')] : null; });
await page.click('#rail button:has-text("Story")');
await page.click('summary:has-text("Start over or open a file")');
await page.click('button:has-text("Example: The Last Stair")'); await page.click('button:has-text("Replace my plan")');
await page.waitForFunction(() => document.querySelectorAll('#shotList li').length === 7);
await page.click('#shotList li[data-id="S07"]');
await page.waitForTimeout(200);
ok((await page.textContent('#slate')).includes('walking'), 'S07 slate says Maya is walking');
const ring0 = await ringAt(), img0 = await page.evaluate(() => document.querySelector('#vf').toDataURL('image/png').length);
await page.$eval('#scrub', e => { e.value = 1000; e.dispatchEvent(new Event('input')); });
await page.waitForTimeout(150);
const ring1 = await ringAt();
await page.screenshot({ path: `${OUT}/09_walk_end.png` });
ok(ring0 && ring1 && Math.hypot(ring0[0] - ring1[0], ring0[1] - ring1[1]) < 1.5, `pan_with keeps walking Maya's mark on the same screen spot (t=0 ${ring0?.map(Math.round)}, t=1 ${ring1?.map(Math.round)})`);
await page.waitForFunction(() => (JSON.parse(localStorage.getItem('dable:project')).packet.shots || []).some(s => s.id === 'S07' && s.blocking));
const shift = await page.evaluate(() => { const D = globalThis.DableGeo, p = JSON.parse(localStorage.getItem('dable:project')).packet, s = p.shots.find(x => x.id === 'S07');
  const a = D.cameraAt(D.solveShot(s, p), 0, s, p), b = D.cameraAt(D.solveShot(s, p), 1, s, p); let d = b.yaw - a.yaw; while (d > 180) d -= 360; while (d < -180) d += 360; return Math.abs(d); });
ok(shift > 20, `the camera turned ${shift.toFixed(1)}° to follow her`);
await page.$eval('#scrub', e => { e.value = 0; e.dispatchEvent(new Event('input')); });
await page.click('#rail button:has-text("Blocking")');
await page.locator('.row:has(label:text-is("Ravi")) button:has-text("Walks")').click();
await page.waitForTimeout(1500);
let p2 = await page.evaluate(() => JSON.parse(localStorage.getItem('dable:project')).packet);
const b7 = p2.shots.find(s => s.id === 'S07').blocking || [];
ok(b7.length === 2 && b7.some(b => b.char === 'ravi') && p2._dable.origin['shot:S07:blocking'] === 'you', 'Blocking stage: "Walks" adds Ravi to S07 and locks it');
await page.screenshot({ path: `${OUT}/10_blocking_walks.png` });

// a packet coming back from Blender with a hand-placed camera on S05
const D = createRequire(import.meta.url)(path.join(WEB, 'solver.js'));
const back = JSON.parse(fs.readFileSync(path.join(WEB, '..', 'examples', 'rooftop.packet.json'), 'utf8'));
const s5 = back.shots.find(s => s.id === 'S05'), cam5 = D.solveShot(s5, back).start;
s5.camera_override = { position: [cam5.position[0] + 0.3, cam5.position[1] - 0.1, cam5.position[2] + 0.12], quaternion: cam5.quaternion, lens: 60 };
back._dable = { origin: { 'shot:S05:camera_override': 'you' }, script: '' };
fs.writeFileSync(`${OUT}/from_blender.packet.json`, JSON.stringify(back));
await page.click('#rail button:has-text("Story")');
if (!(await page.isVisible('button:has-text("Open a packet")'))) await page.click('summary:has-text("Start over or open a file")');
await page.setInputFiles('input[type=file][accept=".json,application/json"]', `${OUT}/from_blender.packet.json`);
await page.waitForFunction(() => document.querySelectorAll('#shotList li').length === 7);
await page.click('#shotList li[data-id="S05"]');
await page.click('#rail button:has-text("Camera")');
await page.waitForSelector('text=Camera set in Blender');
const vfLens = await page.textContent('#slate');
ok(vfLens.includes('60 mm') && vfLens.includes('set in Blender'), 'packet from Blender: S05 keeps the hand-placed 60 mm camera and says so');
await page.screenshot({ path: `${OUT}/11_set_in_blender.png` });
await page.click('button:has-text("Back to Dable’s solve")');
await page.waitForTimeout(1500);
p2 = await page.evaluate(() => JSON.parse(localStorage.getItem('dable:project')).packet);
ok(!p2.shots.find(s => s.id === 'S05').camera_override && !(await page.isVisible('text=Camera set in Blender')), '"Back to Dable’s solve" drops the override');

// storyboard and animatic
await page.click('#rail button:has-text("Deliver")');
const nSaved = (await page.evaluate(() => window.__saved.length));
await page.click('button:has-text("Storyboard")');
await page.waitForFunction(n => window.__saved.length > n && window.__saved.at(-1).filename.endsWith('_storyboard.png'), nSaved, { timeout: 20000 });
const sb = (await page.evaluate(() => window.__saved.at(-1)));
const sbBuf = Buffer.from(sb.b64, 'base64'); fs.writeFileSync(`${OUT}/storyboard.png`, sbBuf);
const sbW = sbBuf.readUInt32BE(16), sbH = sbBuf.readUInt32BE(20);
ok(sbBuf.subarray(1, 4).toString() === 'PNG' && sbW > 1400 && sbH > 900, `storyboard sheet saved (${sbW}×${sbH} px)`);
const tA = Date.now();
await page.click('button:has-text("Animatic")');
await page.waitForSelector('[data-busy="animatic"]');
await page.waitForFunction(() => window.__saved.at(-1).filename.endsWith('_animatic.webm'), null, { timeout: 90000 });
const an = Buffer.from((await page.evaluate(() => window.__saved.at(-1))).b64, 'base64'); fs.writeFileSync(`${OUT}/animatic.webm`, an);
const secs = (Date.now() - tA) / 1000;
ok(an.readUInt32BE(0) === 0x1a45dfa3 && an.length > 20000 && secs > 24, `animatic recorded in real time: ${an.length} bytes of webm in ${secs.toFixed(1)} s (film is 25 s)`);

// light theme
await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; }); await page.waitForTimeout(200);
await page.screenshot({ path: `${OUT}/08_dark_theme.png` });

ok(errors.length === 0, `no page errors${errors.length ? ': ' + errors.slice(0, 5).join(' | ') : ''}`);
await browser.close();
console.log(fail.length ? `${fail.length} failed` : 'all passed');
process.exit(fail.length ? 1 : 0);
