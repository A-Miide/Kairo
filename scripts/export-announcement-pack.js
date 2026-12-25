// Writes the "Shapes" and "Lines" templates' slides (src/preservice_looks.js) into the timer templates the Rust server
// ships. The rest of that file (Reach, Highlands, the pace, the retired design old timers are compared with) is kept as it is.
//   node scripts/export-announcement-pack.js
'use strict';
const fs = require('fs'), path = require('path');
const looks = require('../src/preservice_looks.js');
const out = path.join(__dirname, '..', 'src-tauri', 'crates', 'kairo-server', 'data', 'announcement_pack.json');
const data = JSON.parse(fs.readFileSync(out, 'utf8'));
data.shapes = looks.shapesScenes();
data.lines = looks.linesScenes();
fs.writeFileSync(out, JSON.stringify(data, null, 1) + '\n');
console.log(`wrote ${path.relative(process.cwd(), out)}`);
