// KAIRO — setting cameras up for auto framing: the decisions, with no page or network in them (camera_control.js draws).
//
// A camera Kairo can move has the same id as its input in Inputs, so nothing else has to say which is which.
'use strict';
(function () {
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

  const api = { KINDS, kindOf, cameraFinds, view, withCamera, withoutCamera };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.KairoCameraLogic = api;
})();
