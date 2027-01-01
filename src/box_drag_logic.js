// Where a box goes when it is dragged or stretched on the canvas: the sums only, no page. Used by theme_studio_canvas.js.
// The rules are the ones image editors share: the handle stays under the pointer, the point opposite it stays put, and a box is
// measured once, when the drag begins.
(function (root, factory) {
  const api = factory();
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.KairoBoxDrag = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const MIN_W = 40, MIN_H = 24;
  const sideX = (dir) => (dir.includes('e') ? 1 : dir.includes('w') ? -1 : 0);
  const sideY = (dir) => (dir.includes('s') ? 1 : dir.includes('n') ? -1 : 0);

  // `start` is the box as the drag began ({x, y, w, h}, h as drawn), `dx`/`dy` how far the pointer has gone since.
  // rotation: degrees, the box stretches along its own sides. centre: both sides move, from the middle.
  // aspect: width over height to keep (corners only), or 0 to stretch freely. minW: as narrow as it goes.
  function resize(start, dir, dx, dy, { rotation = 0, centre = false, aspect = 0, minW = MIN_W } = {}) {
    const sx = sideX(dir), sy = sideY(dir), k = centre ? 2 : 1;
    const rot = rotation * Math.PI / 180, cos = Math.cos(rot), sin = Math.sin(rot);
    const lx = dx * cos + dy * sin, ly = -dx * sin + dy * cos;
    let w = sx ? start.w + sx * lx * k : start.w;
    let h = sy ? start.h + sy * ly * k : start.h;
    if (aspect && sx && sy) {
      // How far the corner went along the box's own diagonal.
      const diag = Math.hypot(start.w, start.h) || 1;
      const along = (sx * lx * start.w + sy * ly * start.h) / diag;
      w = start.w * Math.max(MIN_W / start.w, 1 + (along * k) / diag);
      h = w / aspect;
    }
    if (sx) w = Math.max(minW, w);
    h = Math.max(MIN_H, h);
    // The opposite point (or the middle) stays where it was.
    const fixed = (bw, bh) => (centre ? [0, 0] : [-sx * bw / 2, -sy * bh / 2]);
    const [ax, ay] = fixed(start.w, start.h), [bx, by] = fixed(w, h);
    const cx = start.x + start.w / 2 + (ax - bx) * cos - (ay - by) * sin;
    const cy = start.y + start.h / 2 + (ax - bx) * sin + (ay - by) * cos;
    return { x: cx - w / 2, y: cy - h / 2, w, h };
  }

  // Shift while moving keeps to one line: across or up and down, whichever the pointer went further along.
  function straight(dx, dy) { return Math.abs(dx) >= Math.abs(dy) ? { dx, dy: 0 } : { dx: 0, dy }; }

  // The box round several boxes.
  function around(boxes) {
    const x = Math.min(...boxes.map(b => b.x)), y = Math.min(...boxes.map(b => b.y));
    return { x, y, w: Math.max(...boxes.map(b => b.x + b.w)) - x, h: Math.max(...boxes.map(b => b.y + b.h)) - y };
  }

  // The resize arrow for a handle on a turned box: it points the way the handle goes on screen.
  const ARROWS = ['ew-resize', 'nwse-resize', 'ns-resize', 'nesw-resize'];
  function cursor(dir, rotation = 0) {
    const turn = Math.atan2(sideY(dir), sideX(dir)) * 180 / Math.PI + rotation;
    return ARROWS[((Math.round(turn / 45) % 4) + 4) % 4];
  }

  return { resize, straight, around, cursor };
});
