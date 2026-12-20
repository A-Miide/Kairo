// KAIRO — the bundled background pool: original backgrounds that ship
// with the app (src/backgrounds/), reusable by any theme or slide. Written by
// scripts/make-backgrounds.js — edit the recipes there and re-run it rather
// than editing this list by hand. tone: which text reads on it ('dark' takes
// light text); color: the picture's average colour.
(function (root) {
  'use strict';
  const BACKGROUNDS = [
    {
      "id": "starfield",
      "name": "Starfield",
      "tone": "dark",
      "tags": [
        "night",
        "stars"
      ],
      "color": "#0e132f",
      "src": "backgrounds/starfield.jpg",
      "thumb": "backgrounds/thumbs/starfield.jpg"
    }
  ];
  root.KairoBackgrounds = BACKGROUNDS;
  if (typeof module !== 'undefined' && module.exports) module.exports = BACKGROUNDS;
})(typeof globalThis !== 'undefined' ? globalThis : this);
