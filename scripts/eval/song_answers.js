#!/usr/bin/env node
// The one song Kairo shows while a recording is sung, as the page decides it (song_choice.js), and when each came up.
//
//   SONG_PACK=<pack> MUSIC_DIR=<dir> SONGS_LOG=json replay --offline <recording> > heard.txt
//   node scripts/eval/song_answers.js heard.txt
'use strict';
const fs = require('fs');
const Choice = require('../../src/song_choice.js');

const listeners = new Map();   // recording -> { listener, song }
for (const line of fs.readFileSync(process.argv[2], 'utf8').split('\n')) {
  if (!line.startsWith('[song-heard] ')) continue;
  const { recording, t, heard } = JSON.parse(line.slice(13));
  if (!listeners.has(recording)) listeners.set(recording, { listener: Choice.listener(), song: null });
  const r = listeners.get(recording);
  const { song, sure } = r.listener.hear(heard.suggestions, t);
  if (song && !(r.song && Choice.sameSong(r.song.title, song.title))) console.log(`${recording}  ${(t / 60000).toFixed(1).padStart(5)}m  ${song.title} / ${song.author}${sure ? '  (sure)' : ''}`);
  if (song) r.song = song;
}
