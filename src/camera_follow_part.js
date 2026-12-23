// KAIRO — order of service: a part that has a camera follow the preacher, from the part's menu (service_strip.js).
// Kept on the part, as its mood is, and saved as it is chosen. Loaded only with the camera controls
// (video_director_boot.js). What happens when the part starts is the server's (docs/CAMERA_FOLLOW.md).
'use strict';
(function () {
  const { el, popover } = window.KairoUI;
  const SIZES = [['shoulders', 'Close'], ['waist', 'Waist up'], ['full', 'Full length']];
  const row = (name, control) => { const r = el('label', 'cf-part-row'); r.append(el('span', 'setting-label', name), control); return r; };
  function select(options, value, onChange) {
    const s = el('select', 'setting-input');
    options.forEach(([v, name]) => { const o = el('option', '', name); o.value = v; s.append(o); });
    s.value = value;
    s.addEventListener('change', () => onChange(s.value));
    return s;
  }

  async function open(anchor, part) {
    let cameras;
    try {
      const r = await fetch(`${SERVER}/api/video-control`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      cameras = (await r.json()).config.cameras;
    } catch (err) {
      kairoLogFailure('camera-follow-part')(err);
      window.kairoProblem?.('Kairo couldn’t read its cameras.', 'camera-follow-part');
      return;
    }
    const now = part.follow || {};
    let camera = cameras.some((c) => c.id === now.camera) ? now.camera : '', size = now.size || 'waist';
    const save = async () => {
      const follow = camera ? { camera, size } : null;
      try {
        const r = await fetch(`${SERVER}/api/segments/${encodeURIComponent(part.id)}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ follow }) });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        part.follow = follow;
      } catch (err) {
        kairoLogFailure('camera-follow-part-save')(err);
        window.kairoProblem?.('The part’s camera wasn’t saved.', 'camera-follow-part');
      }
    };
    const box = el('div', 'cf-part');
    if (cameras.length) {
      box.append(
        row('Camera', select([['', 'None'], ...cameras.map((c) => [c.id, c.name])], camera, (v) => { camera = v; save(); })),
        row('Framing', select(SIZES, size, (v) => { size = v; save(); })),
        el('p', 'setting-hint', 'It starts with this part, live or not, and ends with it. It follows the person marked “This is the preacher” in Director mode, or whoever is nearest the middle. Director mode must be on.'),
      );
    } else box.append(el('p', 'setting-hint', 'No camera to move yet. Set one up in Director mode, under Inputs.'));
    popover(anchor, box, { cls: 'cf-part-pop', label: 'Follow the preacher', width: 320 });
  }

  window.KairoFollowPart = { open };
})();
