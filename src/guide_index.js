// KAIRO — "how to …": every task and setting in the app, found by what a person types, then walked to.
//
// Type "how to add a picture to a slide" in search (⌘F) or in Help. Picking a result opens the right screen and
// highlights the control to use; clicking that control moves on to the next step. The walking is kairo_tours.js.
// Settings are indexed from the page itself (settings_search.js); the tasks on the other screens are listed here,
// so a new feature needs a line here to be found. Nothing is changed by looking.
(function (root) {
  'use strict';

  // [title after "How to", other words people use, steps]. A step: [screen, control, what to do].
  // screen: 'main', a tab ('bible' 'slides' 'timer' 'songs' 'media'), 'looks', 'screens', 'lights', a Settings page,
  // or '' to stay where the last step led. control: a CSS selector, or [selector, words on it].
  const menu = (words) => ['#svc-popover .svc-popover-item, #svc-popover .svc-submenu button', words];
  const deckRow = '#svc-items-list > *';
  const slide = '#svc-stack-list .svc-slide, #svc-stack-list .svc-card-head';
  const add = (screen, then, say) => [[screen, '#svc-add-section-btn', 'Press + Add content.'], ['', menu(then), say]];
  const deckMenu = (words, say) => [['main', deckRow, 'Right-click the item in the playlist.'], ['', menu(words), say]];
  const slideMenu = (words, say) => [['slides', slide, 'Open a deck, then right-click a slide.'], ['', menu(words), say]];
  const editor = (control, say) => [['slides', slide, 'Open a deck, right-click a slide and choose Design.'], ['', control, say]];

  const TASKS = [
    // Listening and verses
    ['start listening', 'mic begin hear sermon transcribe stop', [['main', '#listen-btn', 'Press Start Listening. Press it again to stop.']]],
    ['pick the microphone', 'mic input audio device interface mixer sound choose', [['audio', '.au-input-row', 'Choose the device that hears the preacher. The input is chosen only here.']]],
    ['choose how Kairo hears', 'speech engine offline internet accuracy model', [['audio', '#offline-models', 'Kairo listens on this computer. Download the model your language needs.']]],
    ['search for a verse', 'bible scripture reference find passage lookup type', [['bible', '#scripture-search-input', 'Type a reference or words from the verse, then pick it to put it on screen.']]],
    ['change the Bible version', 'translation kjv niv esv version', [['bible', '#translation-select', 'Pick the version here.']]],
    ['change the look of Bible verses', 'theme background colour font scripture style', [['bible', '#bible-theme-btn', 'Press Theme and pick one.']]],
    ['clear the transcript', 'log text remove words heard', [['main', '#clear-transcript', 'Press Clear above the transcript.']]],
    // What is on screen
    ['clear everything off the screen', 'blank hide remove black output stop showing', [['main', '#clear-all-layers-btn', 'Takes everything off the output.']]],
    ['take the verse off the screen', 'clear hide remove bible scripture', [['main', '#clear-bible-layer-btn', 'Clears the Bible layer only.']]],
    ['take the slide off the screen', 'clear hide remove lyrics words text', [['main', '#clear-slide-layer-btn', 'Clears the slide layer only.']]],
    ['stop a video or picture on screen', 'clear hide remove media background', [['main', '#clear-media-layer-btn', 'Clears the media layer only.']]],
    ['take the timer off the screen', 'clear hide stop countdown', [['main', '#clear-timer-layer-btn', 'Takes it off the screens. It keeps running, and Monitors keep it.']]],
    ['change the screen transition', 'fade slide cut animation speed', [['main', '#rs-anim-picker', 'Choose Fade, Slide or Cut.']]],
    ['see another screen in the preview', 'monitor preview screens dropdown main watch', [['main', '#monitor-view-select', 'Main is the default. Pick another screen to watch it here, one at a time.']]],
    ['see all your screens and change them', 'monitor screens room reroute quick edit all', [['main', '#monitor-screens-btn', 'Press Screens beside the preview. Room → Screens shows every screen.']]],
    ['send an alert to the stage monitor or the audience', 'message alert announcement pastor team nursery notice preacher time car park', [['main', '#monitor-message-input', 'Type the message, then press Enter. With more than one screen taking alerts, tick where it goes, then press Send. F6 takes it down. Audience screens show a crawl on a dark band once Alerts is on for them in Outputs.']]],
    ['see what needs attention', 'problems warnings errors red dot status stats speed slow memory', [['main', '.ls-bcast-pill', 'Point at the status beside Transcript: it shows how listening is running, and any problem with a button to fix it.']]],
    // Playlists and decks
    ['make a new playlist', 'service order sunday create add folder', [['main', '#svc-add-menu-btn', 'Press New, then name the playlist.']]],
    ['switch playlists', 'change open service rename delete playlist', [['main', '#ls-playlists-list', 'Pick, rename or delete a playlist here.']]],
    ['add a slide deck', 'new create slides presentation announcement', add('slides', /^Slides$/, 'Choose Slides to start a blank deck.')],
    ['add a scripture to the service', 'bible verse reading playlist', add('slides', /^Scripture/, 'Choose Scripture and type the reference.')],
    ['add a song to the service', 'lyrics hymn worship playlist', add('slides', /^Song/, 'Choose Song and pick one.')],
    ['add pictures as slides', 'image photo upload new', add('slides', /^Image/, 'Choose Image. You can also drag pictures from a folder onto the slides.')],
    ['make sermon slides from notes', 'sermon notes outline points word document paste preacher deck', add('slides', /^Sermon slides from notes/, 'Choose Sermon slides from notes, paste your notes or pick a Word or text file, then press Make slides.')],
    ['import a PowerPoint or ProPresenter file', 'pptx keynote pro slides bring in open import', [['slides', '#svc-add-section-btn', 'Press + Add content and pick an import choice at the bottom.']]],
    ['rename a deck or song', 'title name change', deckMenu(/^Rename/, 'Choose Rename and type the new name.')],
    ['copy a deck', 'duplicate song item', deckMenu(/^Duplicate/, 'Choose Duplicate.')],
    ['change the theme of a deck or song', 'look background font colour style', deckMenu(/^Theme/, 'Choose Theme and pick one.')],
    ['move slides on by themselves', 'timer seconds auto advance loop announcements rotate', deckMenu(/^Deck timer/, 'Choose Deck timer and type the seconds.')],
    ['set how many lines show on each slide', 'split lines per slide lyrics', deckMenu(/^Lines per slide/, 'Choose Lines per slide.')],
    ['export a whole playlist', 'powerpoint pptx propresenter kairo save share files all decks recap transcript verses', [['main', '#ls-playlists-list .svc-playlist-row', 'Press the ⋯ on the playlist, or right-click it.'], ['', menu(/^Export playlist/, 'Point at Export playlist and choose the file type. Every deck, song and picture in it becomes its own file.')]]],
    ['export a deck', 'powerpoint pptx propresenter save share file', deckMenu(/^Export/, 'Choose Export and the file type.')],
    ['put a deck in another playlist', 'move copy add to playlist', deckMenu(/to playlist/, 'Point at Add to playlist or Move to playlist.')],
    ['remove a deck or song from the playlist', 'delete', deckMenu(/^Delete/, 'Choose Delete.')],
    ['find a slide', 'search words lyrics in decks', [['slides', '#svc-slide-search', 'Type words from the slide.']]],
    ['make the slide thumbnails bigger', 'size zoom smaller grid', [['slides', '#svc-view-chips', 'Point at the grid button, then drag the size slider.']]],
    ['edit the words on a slide', 'change text type quick edit', [['slides', '.svc-card-quick-btn', 'Press Quick edit on the deck and type.']]],
    ['show fewer words on one screen', 'short version slide shorter text screen layout', slideMenu(/^Short version$/, 'Choose Short version and type the words for screens set to Screen layout.')],
    ['edit a slide', 'design layout editor open', slideMenu(/^Design$/, 'Choose Design to open the slide editor.')],
    ['duplicate or copy a slide', 'paste repeat', slideMenu(/^Duplicate/, 'Choose Duplicate, or Copy and then Paste.')],
    ['delete a slide', 'remove', slideMenu(/^Delete this slide/, 'Choose Delete this slide. ⌘Z or Ctrl+Z brings it back.')],
    ['undo a deleted slide', 'restore recover bring back deleted', [['slides', slide, 'Press ⌘Z or Ctrl+Z, or right-click a slide and choose Undo delete.']]],
    ['add a picture to a slide', 'image photo logo insert', editor('#ts-add-image-btn', 'Press Image, or drag a picture onto the slide.')],
    ['add text to a slide', 'text box type words', editor('.ts-tool-btn[data-tool="type"]', 'Press Text, then drag a box on the slide.')],
    ['add a shape to a slide', 'rectangle circle box line', editor('#ts-tool-shape-btn', 'Press Shape and draw it.')],
    ['add a QR code', 'giving link scan', editor('#ts-add-qr-btn', 'Press QR and paste the link.')],
    ['reorder, hide or delete layers', 'front back bring send order', editor('#ts-layers-list', 'Drag to reorder. Click the eye to hide. Select one and press Delete to remove it.')],
    ['animate text on a slide', 'animation motion entrance', editor('#ts-props-tab-animate', 'Pick the layer, then Animate.')],
    // Finding things and keys
    ['search everything', 'find search command f ctrl f edit find help bible songs settings', [['help', '#help-search', 'Press ⌘F (Ctrl+F) anywhere, or choose Edit → Find…. Help has its own box here.']]],
    ['use the F-keys', 'f1 f2 f3 f4 f6 key keys hotkey shortcut', [['shortcuts', '.settings-pane[data-pane="shortcuts"] .settings-section', 'F1 Clear All, F2 Slide, F3 Media, F4 Timer, F6 Alert, ⌘K Bible.']]],
    ['switch the audience or stage screens on and off', 'audience stage screens toggle shortcut moods', [['shortcuts', '.settings-pane[data-pane="shortcuts"] .settings-section', '⌘1 audience screens, ⌘2 stage screens, ⇧⌘1 Moods. Ctrl on Windows.']]],
    // Songs
    ['find a song', 'lyrics hymn search worship', [['songs', '#hymn-search', 'Type the title, the writer or a line.']]],
    ['type a new song', 'add write lyrics words create song library', [['songs', '#song-import-btn', 'Press Add song.'], ['', menu(/^New song/), 'Choose New song, then type the title and the words.']]],
    ['change the words of a song', 'edit fix typo lyrics spelling song library', [['songs', '.hymn-more', 'Press ⋯ on one of your own songs.'], ['', menu(/^Edit/), 'Choose Edit.']]],
    ['import songs', 'add new lyrics file song library', [['songs', '#song-import-btn', 'Press Add song, then Import or Paste from clipboard.']]],
    // Media
    ['add videos and pictures to the media library', 'upload import media image video background', [['media', '#media-upload-btn', 'Press Upload and choose the files.']]],
    ['link a folder of media', 'smart folder watch dropbox drive', [['media', '#media-add-folder-btn', 'New files in that folder appear by themselves.']]],
    ['show or hide the media bin', 'media strip drawer background video', [['main', '#media-bin-toggle-btn', 'Press Media Bin.']]],
    ['change the media transition', 'video fade cut background', [['bible', '#media-bin-transition', 'Choose how media changes.']]],
    // Timers and order of service
    ['add a countdown timer', 'segment clock stopwatch time new', [['timer', '#segment-add-btn', 'Press Countdown, give it a name and a length, press Add, then press Start on its card.']]],
    ['start a timer', 'countdown run begin stop segment', [['timer', '.timer-card-go', 'Press Start on the timer’s card. Press Stop to end it.']]],
    ['plan the order of service', 'run sheet programme schedule segments card next part start', [['main', '#svp-strip', 'Click the Order of service card to open the editor. Press Start service on it when the service begins, and Next part to move on.']]],
    ['move to the next part of the service', 'order of service card next part extend add time five minutes countdown', [['main', '#svp-strip', 'Press Next part on the card. Add time gives the part more or less time and shows what it moves. The countdown is a guide: you decide when to move on.']]],
    // Themes
    ['make a theme', 'design new look background font colour theme studio', [['main', '#looks-btn', 'Open Theme Studio.'], ['looks', '#new-look-btn', 'Press New for a blank design.']]],
    ['save a theme change to the screens', 'update save held back live badge used by not now', [['looks', '#new-look-btn', 'A theme that is on screen keeps its old look until you press Save, which appears beside New.']]],
    ['import or export a theme', 'kairotheme share save bring', [['looks', '#theme-more-btn', 'Import a theme, or save yours.']]],
    // Screens and lights
    ['set up screens', 'room led wall projector tv canvas join add screen', [['screens', '.ls-overlay .ls-col', 'Every screen in the room is listed here. Add one from here.']]],
    ['control the lights', 'lighting look scene dmx blackout', [['lights', '.ls-overlay .ls-col', 'Looks are here. Pick one and press GO.']]],
    ['undo a change to the lights', 'redo mistake back revert look', [['lights', '.ls-overlay .ls-col', 'Press ⌘Z (Ctrl+Z on Windows) to undo, ⇧⌘Z (Ctrl+Y) to redo.']]],
    ['make a mood', 'new mood background colours look room atmosphere displays screens', [['screens', ['.ss-tabs button', /^Moods$/], 'Open Moods, then press New mood.']]],
    ['find help and guides', 'learn app tour tutor walkthrough helper assistant logo show me around', [['main', '#kairo-helper', 'Press the Kairo logo and say what you want to do.']]],
    ['undo a change to the screens', 'redo mistake back revert mood canvas', [['screens', '.ls-overlay .ss-tabs', 'Press ⌘Z (Ctrl+Z on Windows) to undo, ⇧⌘Z (Ctrl+Y) to redo.']]],
    ['add lights', 'fixtures usb dmx art-net network find', [['lights', ['.ls-overlay button', /^Add lights/], 'Find lights on the network or a USB adapter, or add them by hand.']]],
    // Outputs and settings
    ['set up the projector or second screen', 'external display output hdmi tv monitor turn on', [['outputs', '.out-card', 'Open the screen you want.'], ['', '#outputs-detail .output-screen-select', 'Pick the physical screen, then switch Enable on.']]],
    ['show one picture across several screens', 'canvas join wall led panels blend projectors span into one picture', [['screens', '.ls-overlay .ls-col', 'Shift-click two or more screens, then press Join into one picture on the right. Monitors can’t be joined.']]],
    ['use a split LED wall as one screen', 'led wall pieces one screen kind stage setup', [['screens', '.ls-overlay .ss-tabs', 'Open Stage setup, pick the wall and press Use as one screen. Any other Kind does the same.']]],
    ['add another output', 'ndi syphon screen new', [['outputs', '#outputs-add-btn', 'Press Add a screen.']]],
    ['send to OBS', 'streaming browser source link output', [['outputs', '.out-card[data-type="obs"]', 'Open OBS, then copy its link.']]],
    ['choose what each screen shows', 'layers routing matrix output control', [['outputs', '#outputs-routing-btn', 'Each open output has its own switches. Routing shows them all together.']]],
    ['show a second language on screen', 'translate translation bilingual multilingual', [['language', '#bible-translate-to-select', 'Pick the second language.']]],
    ['change the language the preacher speaks', 'yoruba igbo french spanish listen language', [['language', '#stt-language', 'Pick the language.']]],
    ['go live to YouTube or Facebook', 'stream streaming broadcast twitch rtmp', [['streaming', '#streaming-panel .st-card', 'Add the destination here, then start the stream.']]],
    ['record the service', 'recording save video file', [['streaming', '#streaming-panel .st-card:nth-child(4)', 'Choose the folder and start recording.']]],
    ['play background music', 'audio tracks before service', [['audio', '#audio-out-host', 'Add sound files and pick where they play.']]],
    ['add a logo or lower third', 'overlay watermark banner picture on top', [['overlays', '#overlays-panel', 'Overlays sit on top of everything on the screen.']]],
    ['make a macro', 'one button many actions automate', [['macros', '#macros-panel', 'Build the steps here, then run it from the Macros button or a MIDI note.']]],
    ['change keyboard shortcuts', 'hotkey keys binding', [['shortcuts', '.settings-pane[data-pane="shortcuts"] .settings-section', 'Click a key to change it.']]],
    ['connect another computer', 'linked pc director worker pair sync', [['linked', '#link-root', 'Make one PC the director, then join from the others.']]],
    ['let an AI assistant help', 'mcp claude connect access', [['integrations', '#mcp-enabled', 'Switch it on and choose what it may do.']]],
    ['check for updates', 'upgrade new version about', [['about', '#upd-check-btn', 'Press Check for updates.']]],
    ['report a problem', 'bug help support feedback broken', [['help', '#report-problem-btn', 'Press Report a problem.']]],
    ['take the first-run tour again', 'onboarding welcome setup start', [['help', '#replay-onboarding-btn', 'Press Take the tour again.']]],
  ];

  const ASKS = /^\s*(how|where|show me|can i|i want to|help me)\b/i;
  const STOP = new Set(['a', 'an', 'and', 'the', 'how', 'to', 'do', 'does', 'i', 'can', 'my', 'of', 'on', 'in', 'is', 'it',
    'where', 'me', 'show', 'what', 'with', 'for', 'want', 'help', 'you', 'your', 'from', 'this', 'that']);
  const SAME = ['delete remove', 'add new create make insert', 'picture image photo', 'slide deck presentation', 'mic microphone',
    'screen projector display output', 'change set choose switch pick', 'song lyric hymn', 'verse scripture bible', 'timer countdown',
    'clear hide blank', 'copy duplicate', 'colour color', 'video media', 'light lighting'].map((g) => g.split(' '));
  const stem = (w) => w.replace(/(?<=\w{3})(ing|ed|es|s)$/, '').replace(/(?<=\w{3})e$/, '');
  const words = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((w) => w && !STOP.has(w)).map(stem);
  const same = (w) => new Set([w, ...SAME.filter((g) => g.map(stem).includes(w)).flat().map(stem)]);

  // The tasks that answer a query, best first: a word in the title counts most; a task must cover most of the query.
  function find(query, limit = 6) {
    const q = words(query);
    if (!q.length) return [];
    return TASKS.map(([title, extra, steps]) => {
      const t = words(title), x = words(extra);
      let score = 0, hit = 0;
      for (const w of q) {
        const alike = [...same(w)];
        const near = (list) => list.some((v) => v === w || (w.length > 2 && v.startsWith(w)));
        const got = near(t) ? 3 : near(x) ? 2 : alike.some((a) => t.includes(a)) ? 1.8 : alike.some((a) => x.includes(a)) ? 1 : 0;
        score += got;
        if (got) hit++;
      }
      return { title: 'How to ' + title, steps, score: hit / q.length >= 0.6 ? score - t.length * 0.05 : 0 };
    }).filter((r) => r.score > 0).sort((a, b) => b.score - a.score).slice(0, limit);
  }

  const api = { TASKS, find, asks: (q) => ASKS.test(q) };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoGuide = api;
  if (typeof document === 'undefined') return;

  const control = (sel) => () => {
    const [css, on] = Array.isArray(sel) ? sel : [sel];
    // The first that shows, of each alternative in the order written.
    // A list Kairo draws its own dropdown for is hidden: the dropdown beside it is what the operator uses.
    return css.split(', ').flatMap((c) => [...document.querySelectorAll(c)])
      .map((e) => (e.tagName === 'SELECT' && !e.getClientRects().length && e.nextElementSibling?.matches('.cs-select-wrapper') ? e.nextElementSibling : e))
      .find((e) => e.getClientRects().length && (!on || on.test(e.textContent.trim()))) || null;
  };
  const tour = (title, steps) => ({
    title,
    steps: steps.map(([screen, sel, text]) => {
      const s = { sel: typeof sel === 'function' ? sel : control(sel), title, text };
      if (['main', 'looks', 'screens', 'lights'].includes(screen)) s.app = screen;
      else if (['bible', 'slides', 'timer', 'songs', 'media'].includes(screen)) { s.app = 'main'; s.tab = screen; }
      else if (screen) s.pane = screen;
      return s;
    }),
  });
  const walk = (title, steps) => root.KairoTours?.walk(tour(title, steps));

  // Tasks first, then the settings that match, each ready to walk to.
  function results(query) {
    const tasks = find(query).map((r) => ({ title: r.title, sub: 'Show me', steps: r.steps, run: () => walk(r.title, r.steps) }));
    const settings = (root.KairoSettingsSearch?.find?.(query) || []).map((e) => ({
      title: e.name,
      sub: 'Settings · ' + e.pageName + (e.section ? ' · ' + e.section : ''),
      run: () => walk(e.name, [[e.page, () => e.el, e.hint || 'This is the setting.']]),
    }));
    return [...tasks, ...settings].slice(0, 8);
  }
  api.results = results;
  api.tour = tour;

  // Help's own search box lists the same answers above the topics.
  function addToHelp() {
    const box = document.getElementById('help-search');
    if (!box || document.getElementById('help-howto')) return;
    const list = document.createElement('div');
    list.id = 'help-howto';
    list.className = 'help-howto';
    box.insertAdjacentElement('afterend', list);
    box.addEventListener('input', () => {
      list.replaceChildren(...(box.value.trim() ? results(box.value) : []).map((r) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'modal-btn secondary';
        b.textContent = r.title;
        b.addEventListener('click', r.run);
        return b;
      }));
    });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', addToHelp); else addToHelp();
})(typeof window !== 'undefined' ? window : globalThis);
