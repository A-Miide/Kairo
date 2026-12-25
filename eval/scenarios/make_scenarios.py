#!/usr/bin/env python3
"""Detection scenario pack: short scripted services for situations the sermon fixtures don't
cover well. Each scenario becomes a recording (parity/golden/scn-<name>.json, growing interim
text then a final per line, like a live run) and an answer key (eval/fixtures/scn-<name>.json),
so `replay scn-<name>` scores it like any sermon: found / wrong / offered.

  python3 eval/scenarios/make_scenarios.py        then   replay --verbose $(ls parity/golden | grep ^scn- | sed 's/.json//')

A line is (text, [answers said on that line]). An answer is (kind, "Book C:V" or "Book C:V-W").
No answers on a line means nothing should go on screen from it.
"""
import json, os, re
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
MS_PER_WORD = 400
GAP_MS = 900

S = {}
# ── 1. Scripture sung in worship: nothing should go on screen by itself ───────────────
S["sung-psalm23"] = [
    ("the Lord is my shepherd, I shall not want, the Lord is my shepherd, I shall not want", []),
    ("he maketh me to lie down in green pastures, he leadeth me beside the still waters", []),
    ("he restoreth my soul, he restoreth my soul, hallelujah", []),
    ("surely goodness and mercy shall follow me all the days of my life", []),
]
S["sung-isaiah40"] = [
    ("they that wait upon the Lord shall renew their strength", []),
    ("they shall mount up with wings as eagles, they shall run and not be weary", []),
    ("they shall walk and not faint, teach me Lord, teach me Lord to wait", []),
]
# ── 2. Misspoken citations: the words read settle it ─────────────────────────────────
# ── Instructions to the congregation: they share a verse's words but are said to the room ─
# Church PC, 29 Nov 2026: "Now put your right hand upon your head" sent Genesis 48:18 ("put thy right hand upon
# his head") to the screen, mid-prayer.
S["instruction-right-hand-head"] = [
    ("God's Word says in third John and verse three", [("citation", "3 John 1:3")]),
    ("he said, I wish above all things that thou mayest prosper and be in health, even as thy soul prospereth", [("quote", "3 John 1:2")]),
    ("so first yes God is doing all this, but your health is also a concern", []),
    ("amen, now put", []),
    ("your right hand upon your head", []),
    ("now I decree the perfection of your health in the name of Jesus", []),
]
S["instruction-lift-hands"] = [
    ("everybody lift up your hands toward heaven and bless the Lord with me", []),
    ("come on, lift up your voice and give him praise in this house", []),
]
S["instruction-neighbour"] = [
    ("turn to your neighbour and say, neighbour, it is your season", []),
    ("lay your hand upon your neighbour and pray for them right now", []),
]
S["slip-jonah-john"] = [
    ("open your Bible to John chapter one verse seventeen", []),
    ("now the Lord had prepared a great fish to swallow up Jonah, and Jonah was in the belly of the fish three days and three nights", [("quote", "Jonah 1:17")]),
]
S["slip-judges-jude"] = [
    ("look at Jude chapter six verse twelve", []),
    ("and the angel of the Lord appeared unto him, and said unto him, The Lord is with thee, thou mighty man of valour", [("quote", "Judges 6:12")]),
]
S["slip-philemon"] = [
    ("Philemon four thirteen, say it with me", []),
    ("I can do all things through Christ which strengtheneth me", [("quote", "Philippians 4:13")]),
]
S["slip-corrected-aloud"] = [
    ("turn with me to Romans chapter eight, sorry, Romans chapter twelve verse one", [("citation", "Romans 12:1")]),
    ("I beseech you therefore, brethren, by the mercies of God, that ye present your bodies a living sacrifice", [("quote", "Romans 12:1")]),
]
S["slip-wrong-chapter"] = [
    ("Matthew five verse thirty three, the Bible says", []),
    ("but seek ye first the kingdom of God, and his righteousness; and all these things shall be added unto you", [("quote", "Matthew 6:33")]),
]
# ── 4. Recall: a verse from earlier interrupts the reading, then the reading resumes ──
S["recall-and-return"] = [
    ("let us read John chapter three verse sixteen", [("citation", "John 3:16")]),
    ("for God so loved the world, that he gave his only begotten Son", [("quote", "John 3:16")]),
    ("remember John eleven thirty five we read last week, Jesus wept", [("citation", "John 11:35")]),
    ("he felt what you feel church, he knows your pain, he has been there, he understands", []),
    ("that is why I am telling you this morning that his love is real and his love is personal", []),
    ("so I say again, for God so loved the world, that he gave his only begotten Son", [("quote", "John 3:16")]),
]
# ── 4b. A partial quote of a long verse beside a short verse sharing its words ───────
S["rank-john-3-16-tail"] = [
    ("let us read John chapter three verse sixteen", [("citation", "John 3:16")]),
    ("that whosoever believeth in him should not perish, but have everlasting life", [("quote", "John 3:16")]),
]
S["rank-john-3-16-tail-uncited"] = [
    ("that whosoever believeth in him should not perish, but have everlasting life", [("quote", "John 3:16")]),
]
# ── 5. Reading a modern translation ──────────────────────────────────────────────────
S["niv-john316-uncited"] = [
    ("for God so loved the world that he gave his one and only Son", []),
    ("that whoever believes in him shall not perish but have eternal life", [("quote", "John 3:16")]),
]
S["niv-romans828-cited"] = [
    ("Romans eight twenty eight in the New International Version", [("citation", "Romans 8:28")]),
    ("and we know that in all things God works for the good of those who love him, who have been called according to his purpose", [("quote", "Romans 8:28")]),
]
S["niv-philippians4-uncited"] = [
    ("do not be anxious about anything, but in every situation, by prayer and petition, with thanksgiving, present your requests to God", [("quote", "Philippians 4:6")]),
    ("and the peace of God, which transcends all understanding, will guard your hearts and your minds in Christ Jesus", [("quote", "Philippians 4:7")]),
]
# ── 6. Skipping verses while reading ─────────────────────────────────────────────────
S["skip-said"] = [
    ("Romans chapter eight verse twenty eight", [("citation", "Romans 8:28")]),
    ("and we know that all things work together for good to them that love God, to them who are the called according to his purpose", [("quote", "Romans 8:28")]),
    ("now drop down to verse thirty one", [("citation", "Romans 8:31")]),
    ("what shall we then say to these things? If God be for us, who can be against us", [("quote", "Romans 8:31")]),
]
S["skip-silent"] = [
    ("Romans chapter eight verse twenty eight", [("citation", "Romans 8:28")]),
    ("and we know that all things work together for good to them that love God, to them who are the called according to his purpose", [("quote", "Romans 8:28")]),
    ("what shall we then say to these things? If God be for us, who can be against us", [("quote", "Romans 8:31")]),
]
# ── 7. How references are said ───────────────────────────────────────────────────────
S["fmt-twenty-third-psalm"] = [("let us go to the twenty third Psalm, the Lord is my shepherd, I shall not want", [("citation", "Psalm 23:1")])]
S["fmt-psalm119-105"] = [("Psalm one hundred and nineteen verse one hundred and five", [("citation", "Psalm 119:105")])]
S["fmt-from-down-to"] = [("Romans eight from twenty eight down to thirty one", [("citation", "Romans 8:28-31")])]
S["fmt-through"] = [("first Corinthians thirteen four through seven", [("citation", "1 Corinthians 13:4-7")])]
S["fmt-second-kings"] = [("second Kings chapter two verse nine", [("citation", "2 Kings 2:9")])]
S["fmt-cross-chapter"] = [("John three thirty six to chapter four verse two", [("citation", "John 3:36")])]
# ── 8. Verse numbers however they're said ────────────────────────────────────────────
S["num-mixed-digits"] = [("Romans eight verse twenty-8", [("citation", "Romans 8:28")])]
S["num-pidgin-aside"] = [("Romans chapter eight, abeg, verse twenty eight", [("citation", "Romans 8:28")])]
# (A scenario's language: S_LANG; the engine runs in it, as Settings sets it for a service.)
S["num-spanish"] = [("Romanos ocho versículo veintiocho", [("citation", "Romans 8:28")])]
S["num-french"] = [("Romains huit verset vingt-huit", [("citation", "Romans 8:28")])]
S["num-portuguese"] = [("Romanos oito versículo vinte e oito", [("citation", "Romans 8:28")])]
S["num-german"] = [("Römer acht Vers achtundzwanzig", [("citation", "Romans 8:28")])]
S["num-spanish-mixed"] = [("Romanos ocho versículo veinti 8", [("citation", "Romans 8:28")])]
# ── 9. A chapter named with no verse: the words read next pick the verse ─────────────
S["chapter-then-words"] = [
    ("favour came on Solomon, look at first Kings three", []),
    ("and that which thou hast not asked I have also given thee, both riches and honour", [("quote", "1 Kings 3:13")]),
]
# The verse number comes on the next line: words from before the chapter must not pick one.
S["chapter-number-next"] = [
    ("Elijah prayed, the sky became black, he said get on your way before the rain stops you", []),
    ("you are getting speed tonight, first Kings eighteen and", []),
    ("forty six, and the hand of the Lord was on Elijah, and he ran before Ahab", [("citation", "1 Kings 18:46")]),
]
# ── 10. Read on from a cited verse, split as the live recogniser splits it (dev build log, 2026-10-19) ──
S["hold-daniel6-live"] = [
    ('Help me, help me. Daniel', []),
    ('chapter what? Chapter', []),
    ('six from verse three. I want you to', [("citation", "Daniel 6:3")]),
    ('see what happened there', []),
    ('Then this Daniel', []),
    ('was preferred above', []),
    ('the presidents and', []),
    ('princes because an excellent', []),
    ('spirit was in', []),
    ('him and the', []),
    ('king thought to set', []),
    ('him over the old realm.', []),
    ('Look at what', []),
    ('happened then they what', []),
    ('president and the princes', [("quote", "Daniel 6:4")]),
    ('sought to find', []),
    ('what occasion against', []),
    ('Daniel concerning the kingdom', []),
    ('but they could', []),
    ('not find none occasion', []),
    ('of all for', []),
    ('as much it', []),
    ('was faithful. I', []),
]
# ── 11. Wording shared by verses of one book ─────────────────────────────────────────
# Psalm 107's refrain is verses 8, 15, 21 and 31: reading on from 13 makes it 15.
S["same-psalm107-reading"] = [
    ("Psalm one hundred and seven verse thirteen", [("citation", "Psalm 107:13")]),
    ("then they cried unto the Lord in their trouble, and he saved them out of their distresses", [("quote", "Psalm 107:13")]),
    ("he brought them out of darkness and the shadow of death, and brake their bands in sunder", [("quote", "Psalm 107:14")]),
    ("oh that men would praise the Lord for his goodness, and for his wonderful works to the children of men", [("quote", "Psalm 107:15")]),
]
# The refrain said with nothing pointing at one of its four verses: nothing goes up.
S["same-psalm107-refrain-uncited"] = [
    ("church, oh that men would praise the Lord for his goodness, and for his wonderful works to the children of men", []),
]
S["same-proverbs14-cited"] = [
    ("Proverbs fourteen twelve", [("citation", "Proverbs 14:12")]),
    ("there is a way which seemeth right unto a man, but the end thereof are the ways of death", [("quote", "Proverbs 14:12")]),
]
# Proverbs 14:12 and 16:25 differ by one word ("which"/"that"): uncited, neither is sure.
S["same-proverbs-uncited"] = [
    ("there is a way that seemeth right unto a man, but the end thereof are the ways of death", []),
]
# Psalm 42:11 is nearly Psalm 43:5: the citation decides.
S["same-psalm42-11-cited"] = [
    ("Psalm forty two verse eleven", [("citation", "Psalm 42:11")]),
    ("why art thou cast down, O my soul? and why art thou disquieted within me? hope thou in God: for I shall yet praise him, who is the health of my countenance, and my God", [("quote", "Psalm 42:11")]),
]
# ── 12. Wording shared across books ──────────────────────────────────────────────────
# "The just shall live by faith": Habakkuk 2:4, Romans 1:17, Galatians 3:11, Hebrews 10:38.
S["cross-hebrews10-reading"] = [
    ("Hebrews chapter ten verse thirty six", [("citation", "Hebrews 10:36")]),
    ("for ye have need of patience, that, after ye have done the will of God, ye might receive the promise", [("quote", "Hebrews 10:36")]),
    ("for yet a little while, and he that shall come will come, and will not tarry", [("quote", "Hebrews 10:37")]),
    ("now the just shall live by faith: but if any man draw back, my soul shall have no pleasure in him", [("quote", "Hebrews 10:38")]),
]
S["cross-romans117-cited"] = [
    ("Romans one seventeen", [("citation", "Romans 1:17")]),
    ("for therein is the righteousness of God revealed from faith to faith: as it is written, the just shall live by faith", [("quote", "Romans 1:17")]),
]
S["cross-just-live-uncited"] = [
    ("and I want you to know this morning that the just shall live by faith", []),
]
# Acts 2:17 quotes Joel 2:28.
S["cross-acts217-cited"] = [
    ("Acts chapter two verse seventeen", [("citation", "Acts 2:17")]),
    ("and it shall come to pass in the last days, saith God, I will pour out of my Spirit upon all flesh: and your sons and your daughters shall prophesy", [("quote", "Acts 2:17")]),
]
S["cross-joel228-uncited"] = [
    ("and it shall come to pass afterward, that I will pour out my spirit upon all flesh; and your sons and your daughters shall prophesy, your old men shall dream dreams, your young men shall see visions", [("quote", "Joel 2:28")]),
]
# Matthew 24:35, Mark 13:31 and Luke 21:33 are word for word.
S["cross-heaven-earth-uncited"] = [
    ("heaven and earth shall pass away, but my words shall not pass away", []),
]
S["cross-hebrews13-cited"] = [
    ("Hebrews thirteen verse five", [("citation", "Hebrews 13:5")]),
    ("let your conversation be without covetousness; and be content with such things as ye have: for he hath said, I will never leave thee, nor forsake thee", [("quote", "Hebrews 13:5")]),
]
# Deuteronomy 31:6 and Joshua 1:5 end alike.
S["cross-forsake-uncited"] = [
    ("he will not fail thee, nor forsake thee", []),
]
# Micah 4:3 is nearly Isaiah 2:4.
S["cross-micah43-cited"] = [
    ("Micah four three", [("citation", "Micah 4:3")]),
    ("and they shall beat their swords into plowshares, and their spears into pruninghooks: nation shall not lift up a sword against nation, neither shall they learn war any more", [("quote", "Micah 4:3")]),
]
# ── 13. The room asked, the number given straight after ("chapter what twelve"), dev build 2026-10-20 ──
S["asked-john12-live"] = [
    ('Hear me', []),
    ('What number are', []),
    ('we now? Number what', []),
    ('number three that means', []),
    ('you are following me.', []),
    ('I want you', []),
    ('to pray. Can', []),
    ('I have the', []),
    ('Book of John', []),
    ('chapter what twelve from verse ten?', [("citation", "John 12:10")]),
    ('I want you to', []),
    ('see it one wickedness there and I want', []),
    ('you to relate', []),
    ('it here if you', []),
    ('understand what happened', []),
    ('in John chapter eleven,', []),
    ('then this script,', []),
    ('this verse should', []),
    ('strike you. He', []),
    ('said, but the chief priest', [("quote", "John 12:10")]),
    ('consulted that what', []),
    ('the same Lazarus that resurrected', []),
    ('am I making sense, you', []),
    ('know, there are', []),
    ('people that your congratulation', []),
    ('has started they', []),
    ('want to kill it', []),
]
S_LANG = {"num-spanish": "es", "num-french": "fr", "num-portuguese": "pt", "num-german": "de", "num-spanish-mixed": "es"}

# ── 14. A count after a citation isn't its verse; "turn to chapter N verse M" is a new citation (code review, 2026-10-21) ──
S["counted-after-citation"] = [
    ("Peter asked how often shall I forgive", []),
    ("Matthew eighteen twenty two seventy times seven", [("citation", "Matthew 18:22")]),
    ("that is not a number you keep count of", []),
]
S["turn-to-chapter-after-citation"] = [
    ("For God so loved the world John three sixteen", [("citation", "John 3:16")]),
    ("now turn to chapter four verse five", [("citation", "John 4:5")]),
    ("then cometh he to a city of Samaria which is called Sychar", [("quote", "John 4:5")]),
]


# ── Monologue: a preacher talking, a verse quoted in passing with no reference ────────────────────────────
S["monologue-love-begotten"] = [
    ("you see church God's love is not a feeling it is a decision", []),
    ("it cost him everything, he gave his only begotten Son", [("quote", "John 3:16")]),
    ("and that is why we can stand here today", []),
]
S["monologue-love-modern-words"] = [
    ("think about how much God loves you", []),
    ("he loved the world so much that he gave his one and only Son so that whoever believes in him will not perish but have eternal life", [("quote", "John 3:16")]),
    ("that is the gospel in one sentence", []),
]
S["monologue-love-natural"] = [
    ("God loved this world so much that he sent Jesus", [("quote", "John 3:16")]),
    ("and everyone who believes in him gets to live forever", []),
]
S["monologue-patience"] = [
    ("some of us are tired of waiting on the promises of God", []),
    ("but the Lord is not slack concerning his promise, as some men count slackness, but is longsuffering to us-ward", [("quote", "2 Peter 3:9")]),
    ("he is never late, he is always on time", []),
]
S["monologue-thoughts"] = [
    ("so what do you do with the thoughts that keep you awake at night", []),
    ("whatsoever things are true, whatsoever things are honest, whatsoever things are just, whatsoever things are pure, think on these things", [("quote", "Philippians 4:8")]),
]
S["monologue-no-verse"] = [
    ("I want to talk to you about love tonight, real love, the kind that stays", []),
    ("when your son is far away and you keep the light on, that is love", []),
    ("and God keeps the light on for every one of us", []),
]

# ── Context: who is being talked about picks between look-alike verses ───────────────────────────────────
S["context-jesus-luke418"] = [
    ("Jesus walked into the synagogue in Nazareth on the Sabbath day", []),
    ("and he stood up to read, and this is what he read", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach the gospel to the poor", [("quote", "Luke 4:18")]),
]
S["context-isaiah-isaiah61"] = [
    ("the prophet Isaiah spoke about the coming Messiah hundreds of years before", []),
    ("and this is what Isaiah said", []),
    ("the Spirit of the Lord GOD is upon me, because the LORD hath anointed me to preach good tidings unto the meek", [("quote", "Isaiah 61:1")]),
]
S["context-jesus-then-gap-luke418"] = [
    ("Jesus walked into the synagogue in Nazareth on the Sabbath day", []),
    ("and the people there had known him since he was a boy, they had watched him grow up in that town and work with his hands and they thought they knew everything about him", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach the gospel to the poor", [("quote", "Luke 4:18")]),
]
S["context-none-61-418"] = [
    ("I want to talk about anointing tonight", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach the gospel to the poor", [("quote", "Luke 4:18")]),
]

# The words so far fit both look-alikes equally (the verses differ later): who is being talked about decides.
S["context-jesus-partial-luke418"] = [
    ("Jesus came to my mind last night when I was praying about my family", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach", [("quote", "Luke 4:18")]),
]
S["context-isaiah-partial-isaiah61"] = [
    ("the prophet Isaiah spoke about the coming Messiah hundreds of years before and this is what Isaiah said", []),
    ("the Spirit of the Lord GOD is upon me, because the LORD hath anointed me to preach", [("quote", "Isaiah 61:1")]),
]
S["context-none-partial-61-418"] = [
    ("I want to talk about anointing tonight", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach", []),
]
S["context-jesus-gap-partial-luke418"] = [
    ("Jesus came to my mind last night when I was praying about my family", []),
    ("and I thought about all the people who had walked with me through the years and how much they had given up for me and for this church and for this city and how little we ever say thank you", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach", [("quote", "Luke 4:18")]),
]
S["context-jesus-othername-partial-luke418"] = [
    ("Jesus came to my mind last night and so did Peter and Paul", []),
    ("the Spirit of the Lord is upon me, because he hath anointed me to preach", [("quote", "Luke 4:18")]),
]

# From the owner's report (26 Nov 2026): the verse quoted, then "the Apostle Peter in chapter five and verse eight" (2 Peter has no chapter 5).
S["monologue-peter58-apostle"] = [
    ("you know you have an enemy your adversary the devil walks around like a roaring lion seeking whom he may devour", [("quote", "1 Peter 5:8")]),
    ("those are the words of the Apostle Peter in chapter five and verse eight", [("citation", "1 Peter 5:8")]),
    ("who is your Goliath what giant seeks to liposuction the life out of your life does he come in the form of a disease or in the garb of debt or defeat one put down after another", []),
    ("no one has to tell you giants roam this world no one has to tell you life is a battle but maybe someone needs to tell you the battle is not yours the battle is the Lord's", []),
]
S["monologue-atonement-1john2"] = [
    ("Jesus on the cross is making atonement for us taking into Himself all of the sins of all the men and women who ever lived in the history of the world", [("quote", "1 John 2:2")]),
    ("but oftentimes you ask someone to look at the cross and they only see a man dying", []),
]
S["monologue-peter58-one-run"] = [
    ("you know you have an enemy your adversary, the devil walks around like a roaring lion seeking whom he may devour? Those are the words of the Apostle Peter in chapter five and verse eight Who is your Goliath? What what giant seeks to liposuction the life out of your life does he come in the form of a disease or in the garb of debt or defeat one put down after another? No one has to tell you giants roam this world no one has to tell you life is a battle but maybe someone needs to tell you the battle is not yours The battle is the Lord's", [("quote", "1 Peter 5:8")]),
]
# A book name that fits two books, and only one of them has the chapter: 2 Peter has three chapters, 2 John one.
S["ambiguous-peter-chapter5"] = [
    ("the Apostle Peter wrote in chapter five and verse eight, and listen to this", [("citation", "1 Peter 5:8")]),
    ("be sober, be vigilant; because your adversary the devil, as a roaring lion, walketh about, seeking whom he may devour", []),
]
S["ambiguous-peter-chapter2"] = [
    ("Peter says in chapter two and verse nine", []),
    ("but ye are a chosen generation, a royal priesthood, an holy nation, a peculiar people", [("quote", "1 Peter 2:9")]),
]
S["ambiguous-john-chapter3-verse16"] = [
    ("the Apostle John in chapter three and verse sixteen says", [("citation", "John 3:16")]),
]
# The chapter misheard: "thirty one" heard as "one" (identity clip, 25 Nov 2026); the words read are Deuteronomy 31:6.
S["slip-chapter-deut31"] = [
    ("Deuteronomy chapter one verse six he said fear not be strong", []),
    ("for the Lord thy God, he it is that doth go with thee; he will not fail thee, nor forsake thee", [("quote", "Deuteronomy 31:6")]),
]

# Detector cases for how people really speak (26 Nov 2026): a verse said mid-sentence, the spoken "and" between
# chapter and verse, ranges, a bare "verse N" after a chapter, and a number in plain talk that must not move the screen.
S["call-midsentence-isaiah45"] = [
    ("friends this morning we read in Isaiah forty five verse nineteen where God speaks plainly", [("citation", "Isaiah 45:19")]),
    ("I have not spoken in secret, in a dark place of the earth: I said not unto the seed of Jacob, Seek ye me in vain", [("quote", "Isaiah 45:19")]),
]
S["call-and-between-isaiah45"] = [
    ("Isaiah forty five and nineteen", [("citation", "Isaiah 45:19")]),
]
S["call-and-between-romans8"] = [
    ("Romans eight and twenty eight", [("citation", "Romans 8:28")]),
]
S["call-and-between-psalm23"] = [
    ("Psalm twenty three and four", [("citation", "Psalms 23:4")]),
]
S["call-range-john3"] = [
    ("turn to John chapter three verses one to two", [("citation", "John 3:1-2")]),
]
S["call-number-in-plain-talk"] = [
    ("John chapter three verse sixteen", [("citation", "John 3:16")]),
    ("when I was nineteen we had forty five people in that little church and by verse of the second hour there were only twelve left", []),
]
S["call-two-quick-calls"] = [
    ("Romans eight verse one, no wait, Romans eight verse twenty eight", [("citation", "Romans 8:1"), ("citation", "Romans 8:28")]),
]


# A verse called by its number once the reading of the one before has been heard (a bare "verse N" is a call only then).
S["call-bare-verse-after-reading"] = [
    ("John chapter three verse sixteen", [("citation", "John 3:16")]),
    ("for God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life", [("quote", "John 3:16")]),
    ("verse seventeen", [("citation", "John 3:17")]),
]
S["call-verse-in-sentence-after-reading"] = [
    ("John chapter three verse sixteen", [("citation", "John 3:16")]),
    ("for God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life", [("quote", "John 3:16")]),
    ("and verse seventeen says that God sent not his Son into the world to condemn the world", [("citation", "John 3:17")]),
]
S["call-go-to-verse-after-reading"] = [
    ("John chapter three verse sixteen", [("citation", "John 3:16")]),
    ("for God so loved the world, that he gave his only begotten Son, that whosoever believeth in him should not perish, but have everlasting life", [("quote", "John 3:16")]),
    ("go to verse seventeen", [("citation", "John 3:17")]),
]

# ── Called by where a verse stands, by steps, or by going back (owner, 22 Dec 2026) ───────
ROM = ("let us open to Romans chapter eight verse one", [("citation", "Romans 8:1")])
ROM_READ = ("there is therefore now no condemnation to them which are in Christ Jesus", [])
JOHN = ("John chapter three verse sixteen", [("citation", "John 3:16")])
JOHN_READ = ("for God so loved the world, that he gave his only begotten Son", [])
MIDDLE = ("and I want you to think about that in your own life, the way you treat the people in your house, the way you speak when nobody is watching, the things you hold on to long after they stopped helping you, because the same love is asked of every one of us in this room today", [])
S["place-last-verse-of"] = [("let us read the last verse of Matthew chapter twenty eight", [("citation", "Matthew 28:20")])]
S["place-last-verse-of-that-chapter"] = [ROM, ROM_READ, ("now go to the last verse of that chapter", [("citation", "Romans 8:39")])]
S["place-last-chapter-of"] = [("turn to the last chapter of Revelation verse twenty", [("citation", "Revelation 22:20")])]
S["place-second-to-last"] = [("the second to last verse of Jude", [("citation", "Jude 1:24")])]
S["place-first-three-verses"] = [("the first three verses of Genesis chapter one", [("citation", "Genesis 1:1-3")])]
S["place-ordinal-psalm-119"] = [("the eleventh verse of the one hundred and nineteenth Psalm", [("citation", "Psalms 119:11")])]
S["place-ordinal-psalm-23"] = [("the fourth verse of the twenty third Psalm", [("citation", "Psalms 23:4")])]
S["step-down-two"] = [ROM, ROM_READ, ("skip down two verses", [("citation", "Romans 8:3")])]
S["back-to-book"] = [JOHN, JOHN_READ, MIDDLE, ROM, ROM_READ, ("let us go back to John", [("citation", "John 3:16")])]
S["back-to-first-scripture"] = [JOHN, JOHN_READ, MIDDLE, ROM, ROM_READ, ("go back to our first scripture", [("citation", "John 3:16")])]
S["back-to-our-text"] = [JOHN, JOHN_READ, MIDDLE, ROM, ROM_READ, ("now back to our text", [("citation", "John 3:16")])]
S["not-reading"] = [JOHN, JOHN_READ, ("I am not reading Romans five eight today", [])]
S["not-this-but-that"] = [("I'm not going to Romans five eight, I'm going to Romans six four", [("citation", "Romans 6:4")])]
S["have-you-not-read"] = [("have you not read Matthew chapter nineteen verse four", [("citation", "Matthew 19:4")])]
# …and the same words as talk: nothing goes up.
S["talk-place-words"] = [
    JOHN, JOHN_READ,
    ("my brother was in the last chapter of his life when he gave his heart to God", []),
    ("the first three verses we read already tell you everything you need to know", []),
    ("the last two verses we just read are about love", []),
    ("I went back to John and told him what the doctor said", []),
    ("we are going back to Mark, he was the one who drove the bus", []),
    ("we all go back to our old ways after the text message comes", []),
    ("he had to skip two meals and go back two years to find it", []),
    ("the choir sang the second to last song", []),
]

def answer(kind, ref, at):
    book, cv = ref.rsplit(" ", 1)
    c, v = cv.split(":")
    a = {"book": book, "chapter": int(c), "kind": kind, "startMs": at}
    if "-" in v:
        s, e = v.split("-"); a["verseStart"], a["verseEnd"] = int(s), int(e)
    else:
        a["verse"] = int(v)
    return a

def build(name, lines):
    cues, inputs, truth, t = [], [], [], 0
    for i, (text, answers) in enumerate(lines):
        words = text.split()
        cues.append({"text": text, "audioMs": t})
        for n in range(4, len(words), 4):
            inputs.append({"cue": i, "text": " ".join(words[:n]), "isFinal": False})
        inputs.append({"cue": i, "text": text, "isFinal": True})
        for k, r in answers:
            a = answer(k, r, t)
            # One showing answers a citation and the reading that follows it (as in the sermon
            # keys); the same verse again 30 s or more later (a return) needs a showing of its own.
            same = [x for x in truth if (x["book"], x["chapter"], x.get("verse", x.get("verseStart"))) == (a["book"], a["chapter"], a.get("verse", a.get("verseStart")))]
            if same and t - same[-1]["startMs"] < 30000:
                continue
            truth.append(a)
        t += len(words) * MS_PER_WORD + GAP_MS
    golden = {"source": f"scn-{name}", "kind": "scenario", "lang": S_LANG.get(name, "en"), "cues": cues, "inputs": inputs, "stable": [], "unstable": [], "runs": []}
    fixture = {"videoId": f"scn-{name}", "title": f"Scenario: {name}", "transcript": [{"startMs": c["audioMs"], "text": c["text"]} for c in cues], "groundTruth": truth, "note": "eval/scenarios/make_scenarios.py"}
    json.dump(golden, open(os.path.join(ROOT, "parity/golden", f"scn-{name}.json"), "w"), indent=1, ensure_ascii=False)
    json.dump(fixture, open(os.path.join(ROOT, "eval/fixtures", f"scn-{name}.json"), "w"), indent=1, ensure_ascii=False)

if __name__ == "__main__":
    for n, l in S.items():
        build(n, l)
    print(len(S), "scenarios written")
