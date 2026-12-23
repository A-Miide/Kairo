// KAIRO — a camera that follows a person: the decisions, with no page or network in them (camera_follow.js draws and sends).
//
// The server decides how the camera moves (docs/CAMERA_FOLLOW.md). The page's part is to say who was clicked, to send
// the camera's picture while it follows, and to show what the server answers.
'use strict';
(function () {
  const EVERY_MS = 100;     // ten pictures a second at the most
  const RETRY_MS = 1000;    // after a picture that couldn't be taken or sent

  const SIZES = [['shoulders', 'Close'], ['waist', 'Waist up'], ['full', 'Full length']];

  // Where the whole of a camera's picture is drawn, from the box it fills: with 'cover' it reaches past the box.
  function pictureIn(box, w, h, fit) {
    if (!(w > 0 && h > 0 && box.width > 0 && box.height > 0)) return null;
    const scale = (fit === 'contain' ? Math.min : Math.max)(box.width / w, box.height / h);
    const width = w * scale, height = h * scale;
    return { left: box.left + (box.width - width) / 2, top: box.top + (box.height - height) / 2, width, height };
  }
  // A click as shares of the picture from its top left; null beside it.
  function shareOf(x, y, pic) {
    if (!pic) return null;
    const at = [(x - pic.left) / pic.width, (y - pic.top) / pic.height];
    return at.every((v) => v >= 0 && v <= 1) ? at : null;
  }
  const boxOf = (r, pic) => ({ left: pic.left + r.x * pic.width, top: pic.top + r.y * pic.height, width: r.w * pic.width, height: r.h * pic.height });

  // What a camera that follows is doing, in the operator's words.
  function words(follow) {
    if (follow.phase === 'following') return 'Following.';
    if (follow.nobody) return 'Nobody in the picture. The camera waits.';
    if (follow.phase === 'starting') return 'Looking for someone…';
    if (follow.phase === 'searching') return 'Lost sight of them. Holding still.';
    return 'Can’t find them. The camera waits until they are back, or click someone.';
  }

  // Pictures of one camera, one at a time: the next is taken when the last has answered. `take` gives a picture or null,
  // `send` answers false when the camera no longer follows.
  function pump({ take, send, later = setTimeout, now = Date.now }) {
    let on = true;
    const turn = async () => {
      const from = now();
      let wait = EVERY_MS;
      try {
        const picture = await take();
        if (!on) return;
        if (!picture) wait = RETRY_MS;
        else if (await send(picture) === false) on = false;
      } catch { wait = RETRY_MS; }
      if (on) later(turn, Math.max(0, wait - (now() - from)));
    };
    turn();
    return () => { on = false; };
  }

  const api = { EVERY_MS, RETRY_MS, SIZES, pictureIn, shareOf, boxOf, words, pump };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.KairoFollowLogic = api;
})();
