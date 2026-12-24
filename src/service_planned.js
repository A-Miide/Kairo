'use strict';

// The songs planned for the service: those of the open playlist. The engine is given their words and looks for them first, while a
// line is still being sung (kairo-detect planned.rs), since a praise leader sings a song a minute. The one that is clearly being sung
// is put on the song card, or goes up by itself when its Auto-Deploy switch is on; only when it is none of them does Kairo turn to
// all the songs it knows (service_follower.js onSongHeard).

let plannedSentKey = '';
let plannedHeard = window.KairoSongChoice.planned();
let plannedSong = null;    // the planned song being sung: { id, title, author, line }, or null
let plannedPutUp = '';     // the one that went up by itself: taken down again, it stays down while it is still being sung

function syncPlannedSongs(force) {
  if (!service) return;
  const songs = service.items.filter((it) => it.type === 'song' && it.title)
    .map((it) => ({ id: it.id, title: it.title, author: it.author || '', lang: it.lang, lines: (it.blocks || []).flatMap((b) => b.lines || []).map(String) }))
    .filter((s) => s.lines.length);
  const body = JSON.stringify({ songs });
  if (!force && body === plannedSentKey) return;
  if (body !== plannedSentKey) { plannedHeard = window.KairoSongChoice.planned(); plannedSong = null; }
  plannedSentKey = body;
  fetchWithTimeout(`${SERVER}/api/detect/planned-songs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body }, 15000)
    .catch(() => { plannedSentKey = ''; });   // not delivered: the next change or start sends it again
}

// The planned song to put to the operator: not the one that is live or was just opened from its card. While the song on screen is
// being followed, only when that one is planned too: the two were then compared with each other.
function plannedToOffer(live) {
  const known = (title) => !!title && window.KairoSongChoice.sameSong(title, plannedSong.title);
  if (!plannedSong || known(live?.type === 'song' && live.title) || known(justAdded(Date.now()))) return null;
  if (songLocked(Date.now()) && !service.items.some((it) => it.id === live?.id)) return null;
  return plannedSong;
}

function onPlannedHeard(msg) {
  const now = Date.now(), before = plannedSong, heard = plannedHeard.hear(msg.songs || [], now);
  const item = heard && itemAnywhere(heard.id);
  plannedSong = item ? { source: 'library', author: item.author || '', line: before?.id === item.id ? before.line : '', ...heard, title: item.title } : null;
  if (plannedSong?.id !== before?.id) debugLog('planned-song', { title: plannedSong?.title || '' });
  if (plannedPutUp && plannedPutUp !== plannedSong?.id) plannedPutUp = '';
  const live = liveItemAnywhere(), song = plannedToOffer(live);
  if (!song) return;
  if (plannedPutUp !== item.id && autoShow(item, { kind: 'sung', index: slideIndexForLine(item, song.line), strength: 1 }) === 'show') {
    plannedPutUp = item.id;
    showLikelySong(null);
    return;
  }
  offerSong(song, false, []);
}
