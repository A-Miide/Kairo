// KAIRO — moving cameras from the Director: the decisions, with no page or network in them (camera_control.js draws).
//
// A camera Kairo can move has the same id as its input in Inputs, so nothing else has to say which is which.
// The engine is on the server (docs/VIDEO_CONTROL.md): it stops a camera one second after the last order, so a
// direction is said again while the button is held.
'use strict';
(function () {
  const REPEAT_MS = 300;      // how often a held direction is said again
  const TAP_MS = 200;         // a tap still moves the camera a little
  const PAN = 0.5, ZOOM = 0.5; // half speed: slow enough to frame a person

  const WAYS = {
    up: { action: 'move', x: 0, y: PAN }, down: { action: 'move', x: 0, y: -PAN },
    left: { action: 'move', x: -PAN, y: 0 }, right: { action: 'move', x: PAN, y: 0 },
    in: { action: 'zoom', z: ZOOM }, out: { action: 'zoom', z: -ZOOM },
  };

  // The makes a church has, in the words on the camera's box.
  const KINDS = [
    { value: 'visca-tcp', label: 'PTZOptics and most others' },
    { value: 'visca-udp', label: 'Sony or BirdDog' },
    { value: 'canon', label: 'Canon' },
  ];
  const kindOf = (found) => (found.kind === 'canon-camera' ? 'canon' : /sony|birddog/i.test(found.name || '') ? 'visca-udp' : 'visca-tcp');
  // What a search found that could be a camera: a switcher or a plain web page isn't one.
  const cameraFinds = (found) => (found || []).filter((f) => f.kind === 'canon-camera' || f.kind === 'ndi-source');

  // What to show for the camera on Preview. `on`: the input on Preview ({ id, name }) or null; `live`: it is on a screen
  // now; `unlocked`: the operator said it may move while live; `cameras`: the server's cameras; `inputs`: how many there are.
  function view({ on, live, unlocked, cameras, inputs, tipOff }) {
    const all = cameras || [];
    const cam = on && all.find((c) => c.id === on.id);
    if (!cam) {
      if (all.length) return { kind: 'pick' };
      return inputs && !tipOff ? { kind: 'none' } : { kind: 'hidden' };
    }
    if (!cam.control) return { kind: 'away', cam };
    return { kind: live && !unlocked ? 'locked' : 'ready', cam };
  }

  // The whole list the server wants, each kept camera named by its id only so nothing in it changes.
  const without = (config, id) => (config.cameras || []).filter((c) => c.id !== id).map((c) => ({ id: c.id }));
  const withCamera = (config, cam) => ({ cameras: without(config, cam.id).concat(cam) });
  const withoutCamera = (config, id) => ({ cameras: without(config, id) });

  // One order at a time to a camera, the newest waiting: a "go left" that is slow on its way can't land after the stop.
  function sender(send) {
    let busy = false, next = null;
    const pump = async () => {
      if (busy) return;
      busy = true;
      while (next) { const o = next; next = null; await send(o); }
      busy = false;
    };
    return (order) => { next = order; return pump(); };
  }

  // A direction held down. `order` sends; `may` says whether the camera may still move (it may have gone live).
  function hold({ order, may, setTimer = setInterval, clearTimer = clearInterval, later = setTimeout, now = Date.now }) {
    let timer = null, from = 0;
    const stop = () => order({ action: 'stop' });
    const end = () => {
      if (timer == null) return;
      clearTimer(timer); timer = null;
      const left = TAP_MS - (now() - from);
      if (left > 0) later(() => { if (timer == null) stop(); }, left); else stop();
    };
    const start = (way) => {
      if (timer != null || !WAYS[way] || !may()) return;
      from = now();
      order(WAYS[way]);
      timer = setTimer(() => { if (may()) order(WAYS[way]); else end(); }, REPEAT_MS);
    };
    return { start, end, get held() { return timer != null; } };
  }

  const api = { WAYS, KINDS, REPEAT_MS, TAP_MS, kindOf, cameraFinds, view, withCamera, withoutCamera, sender, hold };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.KairoCameraLogic = api;
})();
