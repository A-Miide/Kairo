// KAIRO — a timer for camera_follow.js, as a worker: the page's own timers slow to one a second while its window is covered,
// and a camera would lose the person it follows.
'use strict';
self.onmessage = (e) => setTimeout(() => self.postMessage(e.data.id), e.data.ms);
