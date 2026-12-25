// Reads the mission order from the built playground and writes src/data/missions.json.
// Also reads the electrical course (public/train/electrical): its lessons are saved as ec_<id>, and each workshop
// task as ec_ws<level>, which a mentor approves like a license. Names and pass lists go to src/data/course.json.
// Run after syncing a new playground build: node scripts/extract-missions.cjs
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path');
(async () => {
  const b = await chromium.launch(); const p = await b.newPage();
  await p.route('**/sync.js', r => r.fulfill({ body: '', contentType: 'text/javascript' }));
  await p.goto('file://' + path.resolve('public/train/app/index.html')); await p.waitForTimeout(500);
  const paths = await p.evaluate(() => { const o = {}; for (const k in PATHS) o[k] = PATHS[k].filter(m => m.play).map(m => m.id); return o; });
  const shop = await p.evaluate(() => typeof SHOPCFG === 'function' ? SHOPCFG() : null);
  if (shop) { fs.writeFileSync('src/data/shop.json', JSON.stringify(shop, null, 1) + '\n'); console.log('shop items:', Object.keys(shop.refund).length); }
  await p.goto('file://' + path.resolve('public/train/electrical/index.html')); await p.waitForTimeout(500);
  const course = await p.evaluate(() => ({ ids: PATHS.elec.filter(m => m.play).map(m => ['ec_' + m.id, (LEVELS[m.id] || m).title]), ws: Object.entries(WORKSHOP.elec).map(([lv, w]) => ['ec_ws' + lv, w.h, w.pass]) }));
  await b.close();
  const prev = {}, world = {}, lic = {}, min = {};
  for (const [w, ids] of Object.entries(paths)) ids.forEach((id, i) => { prev[id] = i ? ids[i - 1] : ''; world[id] = w; if (/lic$/.test(id)) lic[id] = true; min[id] = lic[id] ? 45 : 15; });
  paths.course = course.ids.map(x => x[0]);
  paths.course.forEach((id, i) => { prev[id] = i ? paths.course[i - 1] : ''; world[id] = 'course'; min[id] = 15; });
  // A request for approval can be sent at any time, and it is one tap, so no minimum time.
  course.ws.forEach(([id]) => { prev[id] = ''; world[id] = 'course'; min[id] = 0; lic[id] = true; });
  const names = Object.fromEntries([...course.ids, ...course.ws.map(([id, t]) => [id, t])]);
  fs.writeFileSync('src/data/course.json', JSON.stringify({ names, workshop: Object.fromEntries(course.ws.map(([id, title, pass]) => [id, { title, pass }])) }, null, 1) + '\n');
  fs.writeFileSync('src/data/missions.json', JSON.stringify({ paths, prev, world, lic, min }, null, 1) + '\n');
  console.log('missions:', Object.keys(prev).length);
})();
