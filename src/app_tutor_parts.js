// KAIRO — "Show me around" for one screen (app_tutor.js draws it): the parts of the screen someone is on, and only those.
// Each part: what it is called, where it is, what it is for. A part that isn't on show is left out.
(function (root) {
  'use strict';
  const PARTS = {
    bible: { title: 'Bible', parts: [
      ['Search', '.cs-search-wrap', 'Type a reference like Jn 3:16, or words from the verse. Press Enter to put it up.'],
      ['Theme', '#bible-theme-btn', 'How Bible verses look on the screens.'],
      ['Live Queue', '#live-queue-section', 'Verses that went up, newest first. Click one to show it again. Auto-send puts new ones up by itself.'],
      ['Possible Matches', '.rs-candidates', 'Verses Kairo thinks it heard but is not sure of. Click one to send it.'],
      ['Preview', '.rs-preview-card', 'What the screens show now. Fade, Slide and Cut set how the next one arrives.'],
      ['Clear', '.rs-layer-clear-bar', 'Takes one thing off the screens. All takes off everything.'],
      ['Media Bin', '#media-bin', 'Pictures and videos to put behind the words. Click one to show it.'],
      ['Transcript', '.ls-transcript-section', 'The words Kairo is hearing. Check it moves when the preacher speaks.'],
      ['Start Listening', '#listen-btn', 'Press when the preaching starts. Press again to stop.'],
    ] },
    slides: { title: 'Slides', parts: [
      ['Your slides', '#svc-stack-list', 'Every set of slides in this playlist. Click a slide to put it on the screens.'],
      ['Follow speaker', '.svc-auto-switch.in-head', 'On: the slides move with the preacher by themselves.'],
      ['Search', '.svc-slide-search-wrap', 'Find a slide by any words on it.'],
      ['Add content', '#svc-add-section-btn', 'Type or paste the slides, or bring in a file.'],
      ['Playlist', '.ls-playlist-section', 'The service in order. Drag to move things.'],
      ['Clear', '.rs-layer-clear-bar', 'Slide takes the slide off. All takes off everything.'],
    ] },
    songs: { title: 'Songs', parts: [
      ['Search', '#hymn-search', 'Find a song by its title or any line of it.'],
      ['Your songs', '#hymn-list', 'Every song you have. Open one to see its slides.'],
      ['Folders', '#song-folder-rail', 'Keep songs together: a choir, a season, a language.'],
      ['Add song', '#song-import-btn', 'Search online, paste the words, or bring in a file.'],
    ] },
    media: { title: 'Media', parts: [
      ['Your media', '#media-grid', 'Pictures and videos. Click one to put it on the screens.'],
      ['Folders', '#media-folder-rail', 'Choose which folder you are looking at.'],
      ['Smart folder', '#media-add-folder-btn', 'Follows a folder on this computer: what you put there shows up here.'],
      ['Upload', '#media-upload-btn', 'Bring in a picture, video or sound.'],
    ] },
    timer: { title: 'Timer', parts: [
      ['Your timers', '#timer-grid', 'Click one to put its countdown on the screens.'],
      ['Countdown', '#segment-add-btn', 'Makes a new countdown.'],
      ['Order of service', '#segment-plan-btn', 'Set when the service starts and how long each part runs.'],
    ] },
    looks: { title: 'Theme Studio', parts: [
      ['Themes', '#ts-pane-themes', 'Every design you have, by what it is for. Click one to work on it.'],
      ['New', '#new-look-btn', 'Starts a new theme.'],
      ['The design', '#looks-preview-stage', 'Click any part of it to pick it. Drag it to move it, or pull a corner to resize it.'],
      ['Add to it', '.ts-tools', 'Text, shapes, pictures and more.'],
      ['Layers', '#ts-layers-list', 'Everything in this design. The top one is in front. Drag to reorder.'],
      ['Properties', '#ts-props-panel', 'Size, colour, font and background of what you picked. With nothing picked, it is about the whole design.'],
      ['Animate', '#ts-props-tab-animate', 'How the words arrive on the screen.'],
      ['Save', '#ts-save-btn', 'Your screens change when you save, not before.'],
    ] },
    room: { title: 'Room', parts: [
      ['Your screens', '.ls-overlay .ss-col', 'Every screen Kairo sends to. Add a screen is at the top.'],
      ['The room', '.ls-overlay .ss-stage', 'What each screen shows right now. Click one to change it.'],
      ['The picked screen', '.ls-overlay .ss-props', 'Its background, theme and what it is allowed to show.'],
      ['Moods and Stage setup', '.ls-overlay .ss-tabs', 'Moods set the whole room at once. Stage setup is where each screen stands.'],
    ] },
    moods: { title: 'Moods', parts: [
      ['Your moods', '.mw-list', 'The switch turns a mood on or off. Parts of your service can each have their own.'],
      ['The room', '.mw-stage', 'How the room will look. Press Change to pick the screens this mood covers.'],
      ['The picked mood', '.mw-controls', 'Its background, colours, lights and sound.'],
    ] },
    stage: { title: 'Stage setup', parts: [
      ['Your screens', '.ls-overlay .ss-col', 'Every screen, and its real size.'],
      ['The stage', '.ls-overlay .ss-stage', 'Drag each screen to where it stands in the room.'],
      ['Arrange', '.ls-overlay .ss-tools-side', 'Puts them in rows for you, or works it out from a photo.'],
      ['The picked screen', '.ls-overlay .ss-props', 'Its exact size and place.'],
    ] },
    lights: { title: 'Lights', parts: [
      ['Looks and lights', '.ls-overlay .ls-col', 'A look is how the lights are set for a moment. Your lights are listed under them.'],
      ['The rig', '.ls-stage-wrap', 'Click a light to pick it, or drag a box round several.'],
      ['Colour and level', '.ls-overlay .ls-props', 'Sets the lights you picked.'],
      ['Going live', '.ls-livebar', 'GO puts the picked look up. Blackout and the master level are here too.'],
    ] },
    director: { title: 'Director mode', parts: [
      ['Inputs', '.vd-section-inputs', 'Your cameras. Click one to get it ready, or double-click to put it on air.'],
      ['Preview', '.vd-screen-pvw', 'What goes out next. Nobody sees it yet.'],
      ['Send', '.vd-send', 'Puts Preview on the Output. The Space key does the same.'],
      ['Output', '#vd-band .vd-screen:not(.vd-screen-pvw)', 'What everyone sees now.'],
      ['Looks', '.vd-lkrow-list', 'How the camera and the words share the screen.'],
      ['Playlist', '.vd-pl-list', 'The service in order. Click one to see its slides.'],
      ['Slides, timers and media', '.vd-grid', 'Click one to get it ready in Preview.'],
      ['Scripture', '.vd-section-sends', 'Search for a verse, or use the ones Kairo heard.'],
    ] },
  };
  // Which screen someone is on, from what is open.
  function screenOf(is) {
    if (is.director) return 'director';
    if (is.themes) return 'looks';
    if (is.moods) return 'moods';
    if (is.screens) return is.tab === 'Stage setup' ? 'stage' : 'room';
    if (is.lights) return 'lights';
    return { stack: 'slides', songs: 'songs', media: 'media', timer: 'timer' }[is.view] || 'bible';
  }
  const api = { PARTS, screenOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  root.KairoTutorParts = api;
})(typeof window !== 'undefined' ? window : globalThis);
