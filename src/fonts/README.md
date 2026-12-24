# Bundled fonts

The faces the slide creator and the built-in timer templates use, kept in the app so a slide looks the same with or
without internet. `fonts.css` declares them; `index.html`, `display.html` and `monitor.html` load it, and
`loadGoogleFont` (in `client_common.js`) asks for these by name instead of fetching them.

| Family | Weights | Used by |
|---|---|---|
| Inter | 100–900 | slide creator body text |
| Montserrat | 100–900 | slide creator (Ember, Lagoon, Sky, Red Card), headings |
| Manrope | 200–800 | interface, timer templates |
| Raleway | 100–900 | slide creator (Lagoon) |
| Space Grotesk | 300–700 | slide creator (Deep Ocean) |
| Playfair Display | 400–900 | slide creator (Midnight), timer templates |
| EB Garamond | 400–800 | slide creator (Evergreen) |
| Cormorant Garamond | 300–700 | slide creator (Linen) |
| Fraunces | 100–900 | slide creator (Sunset, Honey), timer templates |
| Anton | 400 | slide creator (Royal Blue), timer templates |
| Bebas Neue | 400 | slide creator (Crimson Night) |
| Archivo Black | 400 | slide creator (Graphite) |
| DM Serif Display | 400 | slide creator (Forest Mint) |
| Yellowtail | 400 | slide creator script accent |
| Poppins | 400–900 (one file each) | slide creator (Plum Peach, Lavender) |
| Source Serif 4 | 200–900 | Numbered 1: its largest optical size only (`opsz` 60), so a small preview wraps as the screen does |
| Bricolage Grotesque | 200–800 | Numbered 2 words: its largest optical size only (`opsz` 96), as above |
| Fraunces Chunky | 900 | Numbered 2 number: Fraunces at its smallest optical size (`opsz` 9), under its own name |
| Barlow Semi Condensed | 400, 600, 800 (one file each) | Numbered 3 words |
| Big Shoulders | 100–900 | Numbered 3 number |
| Plus Jakarta Sans | 200–800 | Numbered 4 words |
| Lexend | 100–900 | Numbered 4 heading |
| Archivo Extra Condensed | 100–900 | Numbered 4 number: Archivo at its narrowest width (`wdth` 62), under its own name |

Subsets: latin and latin-ext (Western European languages, Yoruba and similar). Other scripts fall back to the system font.
Italics are not bundled; an italic is drawn by the browser from the upright face.

Source: Google Fonts, fetched 2026-11-11, the Numbered fonts 2026-12-24. Every family is released under the SIL Open Font License 1.1
(https://openfontlicense.org), which allows bundling and redistribution with software. Each family's own copyright
notice is at https://fonts.google.com/ (search the family name).

To add a family, add it to `BUNDLED_FONTS` in `client_common.js` and to `fonts.css` (woff2 from the Google Fonts CSS
API, one `@font-face` per subset).
