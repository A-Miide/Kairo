// The Outputs settings keep their two-column fields (Physical screen beside Resolution, Keying beside Scaling).
// A guard: this layout has been lost to merges more than once.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const css = fs.readFileSync(path.join(__dirname, 'settings_redesign.css'), 'utf8');

test('Outputs cards place their fields side by side', () => {
  assert.match(css, /out-card>\.setting-group\{grid-column:auto/);
  assert.match(css, /#outputs-detail \.out-card\{display:grid;grid-template-columns:repeat\(3,minmax\(0,1fr\)\)/);
});
