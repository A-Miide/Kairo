// Writes the Preservice countdown's scenes (src/announcement_pack.js) and the
// "Shapes" and "Lines" templates' (src/preservice_looks.js) into the
// timer templates the Rust server ships. The other templates in that file
// (Reach, Highlands) are kept as they are.
//   node scripts/export-announcement-pack.js
'use strict';
const fs = require('fs'), path = require('path');
const pack = require('../src/announcement_pack.js');
const looks = require('../src/preservice_looks.js');
const out = path.join(__dirname, '..', 'src-tauri', 'crates', 'kairo-server', 'data', 'announcement_pack.json');
const data = JSON.parse(fs.readFileSync(out, 'utf8'));
data.preservice = pack.preserviceScenes();
data.shapes = looks.shapesScenes();
data.lines = looks.linesScenes();
data.pace = pack.PACE;
fs.writeFileSync(out, JSON.stringify(data, null, 1) + '\n');
console.log(`wrote ${path.relative(process.cwd(), out)}`);
