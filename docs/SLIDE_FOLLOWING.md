# Following a slide deck

A deck with its Auto-Deploy switch on moves with the preacher. This is how, and how to check a change to it.

## Who does what

| Part | File |
|---|---|
| Which slide the preacher is on | `kairo-detect/src/engine/deck_follow.rs` |
| Ties that to the transcript, the slides' Bible verses and the meaning model | `kairo-detect/src/engine/deck.rs` |
| Whether it goes up, is only offered, or waits | `src/auto_show.js` |
| Carries it out; one deck is followed at a time, the one on screen | `src/service_follower.js` |

## How it decides

Every slide holds a share of belief. Each word heard moves belief towards the slides that have the word, more for a rare word than
for one said all the time. Words said in the slide's order, a whole line of it, and nearness in meaning (when the meaning model is
there) add to it. The next slide goes up at 90%. A slide further on needs more, and one already shown the most.

After a jump the sermon's place is remembered, so a verse quoted early doesn't lose it.

`data/spoken_words.txt` holds how often preachers say each word, counted from five sermons that have no test deck.

## Checking a change

```
node scripts/slide-follow-eval.js            # in order
node scripts/slide-follow-eval.js --jumps    # skipping ahead and going back
node scripts/slide-loop-eval.js --two        # through the page's rules, with two decks following
```

"Caught" is a slide up from 2 seconds before it is due until the next is due. "Early" is a slide up before that. Both matter: an early slide is a wrong slide
in front of the church. Tune on the decks in `eval/slide_decks`, and check on sermons nobody has looked at.

## Tried, and left out

- Moving on "secondly", "my next point": hardly ever followed by the slide's words.
- Extra weight for long word-for-word runs, and lower bars all round: more slides, but as many early ones.
- Always keeping the next slide in mind: 7 more slides, 8 more early. Kept for headings of one or two words only.

## Weak

Headings of one word, and a slide put in quite different words.
