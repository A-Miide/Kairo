// The keyboard shortcuts' rules: one default is right on a Mac and on Windows, and a saved one keeps working.
const test = require('node:test');
const assert = require('node:assert/strict');
const K = require('./shortcuts_logic.js');

const press = (key, mods = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, shiftKey: false, ...mods });

test('on a Mac ⌘ is cmd and Control stays ctrl; on Windows Ctrl is the main key', () => {
  assert.equal(K.comboFromEvent(press('ArrowLeft', { metaKey: true }), true), 'cmd+arrowleft');
  assert.equal(K.comboFromEvent(press('k', { metaKey: true, shiftKey: true }), true), 'shift+cmd+k');
  assert.equal(K.comboFromEvent(press('k', { ctrlKey: true }), true), 'ctrl+k');
  assert.equal(K.comboFromEvent(press('ArrowLeft', { ctrlKey: true }), false), 'cmd+arrowleft', 'Ctrl+← is the default ⌘← on Windows');
  assert.equal(K.comboFromEvent(press('K', { ctrlKey: true, shiftKey: true }), false), 'shift+cmd+k');
  assert.equal(K.comboFromEvent(press('x', { metaKey: true }), false), 'win+x', 'the Windows key is not the main key');
});

test('a bare modifier is not a combo yet', () => {
  assert.equal(K.comboFromEvent(press('Control', { ctrlKey: true }), false), '');
  assert.equal(K.comboFromEvent(press('Shift', { shiftKey: true }), true), 'shift');
});

test('a combo saved as ctrl+… on Windows still fires, and a Mac keeps ctrl apart from ⌘', () => {
  assert.equal(K.canonical('ctrl+shift+k', false), 'shift+cmd+k');
  assert.equal(K.canonical('cmd+k', false), 'cmd+k');
  assert.equal(K.canonical('ctrl+k', true), 'ctrl+k');
  assert.equal(K.canonical('shift+cmd+k', true), 'shift+cmd+k');
  assert.equal(K.canonical('/', false), '/');
  assert.equal(K.canonical('', false), '');
});

test('keycaps read ⌘ ⇧ ⌥ on a Mac and Ctrl Shift Alt on Windows', () => {
  assert.deepEqual(K.keycaps('shift+cmd+k', true), ['⇧', '⌘', 'K']);
  assert.deepEqual(K.keycaps('shift+cmd+k', false), ['Ctrl', 'Shift', 'K']);
  assert.deepEqual(K.keycaps('cmd+arrowleft', true), ['⌘', '←']);
  assert.deepEqual(K.keycaps('cmd+arrowleft', false), ['Ctrl', '←']);
  assert.deepEqual(K.keycaps('ctrl+l', false), ['Ctrl', 'L'], 'saved on Windows with ctrl');
  assert.deepEqual(K.keycaps(' ', true), ['Space']);
  assert.deepEqual(K.keycaps('cmd+alt+1–4', false), ['Ctrl', 'Alt', '1–4']);
});

test('every fixed shortcut belongs to a listed group and has keys', () => {
  const groups = K.GROUPS.map(g => g[0]);
  for (const f of K.FIXED) {
    assert.ok(groups.includes(f.group), f.label);
    assert.ok(f.keys.length && f.label, f.label);
  }
  assert.deepEqual(groups, ['live', 'around', 'editing']);
});

test('the tab keys are Control+digit on a Mac and Alt+digit on Windows; ⌘1 and Ctrl+1 are the screens', () => {
  assert.equal(K.comboFromEvent(press('1', { ctrlKey: true, code: 'Digit1' }), true), 'ctrl+1');
  assert.equal(K.comboFromEvent(press('1', { altKey: true, code: 'Digit1' }), false), 'alt+1');
  assert.equal(K.comboFromEvent(press('1', { ctrlKey: true, code: 'Digit1' }), false), 'cmd+1', 'Ctrl+1 on Windows is the main key');
  assert.deepEqual(K.keycaps('ctrl+1', true), ['⌃', '1']);
  assert.deepEqual(K.keycaps('alt+1', false), ['Alt', '1']);
  assert.deepEqual(K.keycaps('cmd+1', false), ['Ctrl', '1']);
});

test('a digit with Shift or Alt is read as the key pressed, not the character it types', () => {
  assert.equal(K.comboFromEvent(press('!', { metaKey: true, shiftKey: true, code: 'Digit1' }), true), 'shift+cmd+1');
  assert.equal(K.comboFromEvent(press('¡', { metaKey: true, altKey: true, shiftKey: true, code: 'Digit1' }), true), 'alt+shift+cmd+1');
  assert.deepEqual(K.keycaps('cmd+shift+alt+1', true), ['⌥', '⇧', '⌘', '1']);
  assert.equal(K.comboFromEvent(press('1', { code: 'Digit1' }), true), '1', 'a bare digit stays the character');
});

test('the function keys read as F1, F2 …', () => {
  assert.equal(K.comboFromEvent(press('F1'), true), 'f1');
  assert.deepEqual(K.keycaps('f1', true), ['F1']);
  assert.deepEqual(K.keycaps('f6', false), ['F6']);
});

test('the tab, New playlist and Import keys moved to the changeable list, not the fixed one', () => {
  const keys = K.FIXED.flatMap(f => f.keys);
  for (const n of [1, 2, 3, 4, 5, 6]) assert.ok(!keys.includes(`cmd+${n}`), `cmd+${n}`);
  assert.ok(!K.FIXED.some(f => /New playlist|^Import$/.test(f.label)));
});

test('keys with ⌘, Ctrl, Alt or F1–F12 are never bare; letters, arrows and Space are', () => {
  assert.equal(K.isBare({ key: 'k' }), true);
  assert.equal(K.isBare({ key: 'ArrowRight' }), true);
  assert.equal(K.isBare({ key: ' ', shiftKey: true }), true);
  assert.equal(K.isBare({ key: 'k', metaKey: true }), false);
  assert.equal(K.isBare({ key: 'k', ctrlKey: true }), false);
  assert.equal(K.isBare({ key: '1', altKey: true }), false);
  assert.equal(K.isBare({ key: 'F1' }), false);
  assert.equal(K.isBare({ key: 'F12' }), false);
  assert.equal(K.isBare({ key: 'F13' }), true);
  assert.equal(K.isBare({ key: 'F' }), true);
});

test('in a text box the caret and edit keys are the box’s, even with ⌘, Ctrl or Alt held', () => {
  const box = { tagName: 'INPUT', type: 'text' };
  for (const key of ['ArrowRight', 'ArrowLeft', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown', 'Backspace', 'Delete']) {
    assert.equal(K.blockedWhileTyping({ key, metaKey: true }, box, true), true, key);
  }
  assert.equal(K.blockedWhileTyping({ key: 'ArrowRight', ctrlKey: true }, { tagName: 'TEXTAREA' }, false), true);
  assert.equal(K.blockedWhileTyping({ key: 'ArrowRight', metaKey: true }, { tagName: 'DIV', isContentEditable: true }, true), true);
});

test('in a text box other ⌘ keys and the F-keys still run; Alt+digit is blocked on Windows only', () => {
  const box = { tagName: 'INPUT', type: 'search' };
  assert.equal(K.blockedWhileTyping({ key: 'k', metaKey: true }, box, true), false);
  assert.equal(K.blockedWhileTyping({ key: 'F1' }, box, true), false);
  assert.equal(K.blockedWhileTyping({ key: '1', altKey: true, code: 'Digit1' }, box, false), true);
  assert.equal(K.blockedWhileTyping({ key: '4', altKey: true, code: 'Numpad4' }, box, false), true);
  assert.equal(K.blockedWhileTyping({ key: '1', ctrlKey: true, code: 'Digit1' }, box, false), false);
  assert.equal(K.blockedWhileTyping({ key: '1', ctrlKey: true, code: 'Digit1' }, box, true), false);
});

test('outside a text box nothing is blocked, and a slider or checkbox is not a text box', () => {
  assert.equal(K.blockedWhileTyping({ key: 'ArrowRight', metaKey: true }, null, true), false);
  assert.equal(K.blockedWhileTyping({ key: 'ArrowRight', metaKey: true }, { tagName: 'BUTTON' }, true), false);
  for (const type of ['range', 'checkbox', 'color', 'radio']) {
    assert.equal(K.isTextField({ tagName: 'INPUT', type }), false, type);
    assert.equal(K.blockedWhileTyping({ key: 'ArrowRight', metaKey: true }, { tagName: 'INPUT', type }, true), false, type);
  }
  assert.equal(K.isTextField({ tagName: 'INPUT', type: 'number' }), true);
});

test('pcText turns Mac glyphs into Windows key names', () => {
  const { pcText, platformText } = require('./shortcuts_logic.js');
  assert.equal(pcText('Press ⇧⌘L to lock'), 'Press Ctrl+Shift+L to lock');
  assert.equal(pcText('⌘Return, ⌘⇧B and ⌘⌥1–4'), 'Ctrl+Enter, Ctrl+Shift+B and Ctrl+Alt+1–4');
  assert.equal(pcText('⌘← (Ctrl+← on Windows) goes back'), 'Ctrl+← goes back');
  assert.equal(pcText('⌃1–6 (Alt+1–6 on Windows)'), 'Alt+1–6');
  assert.equal(pcText('Keys without ⌘ (Ctrl) pause'), 'Keys without Ctrl pause');
  assert.equal(pcText('⌘Z or Ctrl+Z brings it back'), 'Ctrl+Z brings it back');
  assert.equal(pcText('Clear the Bible layer (⌘K)'), 'Clear the Bible layer (Ctrl+K)');
  assert.equal(pcText('Click Change. On Windows, ⌘ is Ctrl.'), 'Click Change.');
  assert.equal(platformText('⌘K', true), '⌘K');
  assert.equal(platformText('⌘K', false), 'Ctrl+K');
});
