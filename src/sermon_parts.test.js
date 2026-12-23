// The parts of a sermon (src/sermon_parts.js), read through src/sermon_slides.js: notes written the many ways preachers write
// them, and the slides each should become. Plain node:test, no DOM.
'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const S = require('./sermon_slides.js');
const P = require('./sermon_parts.js');

const shown = (o) => S.build(o, {}).map(b => [b.gen.label || b.gen.kind, (b.gen.lines || []).join(' / '), (b.gen.refs || []).join('; ')].join(' | '));
const reads = (name, notes, slides) => test(name, () => assert.deepEqual(shown(S.readNotes(notes.join('\n'))), slides));

reads('a numbered outline with an introduction and a conclusion in prose', [
  'Walking by Faith',
  'Pastor John Smith',
  '',
  'Introduction',
  'Many of us have faced seasons when it seemed that nothing was moving and heaven was silent, yet the Bible shows us again and again that God was working behind the scenes, preparing a people for a promise that was already on its way to them.',
  '',
  '1. Faith comes by hearing the Word (Romans 10:17)',
  '2. Faith speaks what it believes (2 Corinthians 4:13)',
  '3. Faith acts on what it hears (James 2:17)',
  '',
  'Conclusion',
  'All of us have faced seasons when it seemed that nothing was moving and heaven was silent, yet the Bible shows us again and again that God was working behind the scenes, preparing a people for a promise that was already on its way to them.',
], [
  'title | Walking by Faith | ',
  'Introduction · 1 of 2 | Many of us have faced seasons when it seemed that nothing was moving and heaven was silent, yet the Bible shows us again and again that God was working behind the scenes, | ',
  'Introduction · 2 of 2 | preparing a people for a promise that was already on its way to them. | ',
  'Point 1 of 3 | Faith comes by hearing the Word | Romans 10:17',
  'Point 2 of 3 | Faith speaks what it believes | 2 Corinthians 4:13',
  'Point 3 of 3 | Faith acts on what it hears | James 2:17',
  'Conclusion · 1 of 2 | All of us have faced seasons when it seemed that nothing was moving and heaven was silent, yet the Bible shows us again and again that God was working behind the scenes, | ',
  'Conclusion · 2 of 2 | preparing a people for a promise that was already on its way to them. | ',
]);

reads('every part labelled on its line', [
  'Title: The Power of Prayer',
  'Text: Luke 18:1-8',
  'Speaker: Pastor Grace',
  '',
  'Introduction: Prayer is not a last resort. It is the first response of a believer.',
  '',
  'Point 1: Prayer changes us',
  'Philippians 4:6-7',
  'When we pray our hearts are kept by the peace of God.',
  '',
  'Point 2: Prayer moves mountains',
  'Mark 11:23',
  '',
  'Point 3: Prayer must be persistent',
  'Luke 18:1',
  '',
  'Conclusion: Do not give up. Keep on praying.',
  'Prayer points',
  'Lord, teach me to pray.',
], [
  'title | The Power of Prayer | Luke 18:1–8',
  'Introduction | Prayer is not a last resort. It is the first response of a believer. | ',
  'Point 1 of 3 | Prayer changes us | Philippians 4:6–7',
  'Point 2 of 3 | Prayer moves mountains | Mark 11:23',
  'Point 3 of 3 | Prayer must be persistent | Luke 18:1',
  'Conclusion | Do not give up. Keep on praying. | ',
  'closing | Lord, teach me to pray. | ',
]);

reads('Roman numerals with lettered sub-points', [
  'THE GOOD SHEPHERD',
  'John 10:1-18',
  '',
  'I. The Shepherd knows His sheep',
  '   A. He calls them by name (John 10:3)',
  '   B. He leads them out',
  'II. The Shepherd lays down His life',
  '   A. Willingly (John 10:18)',
  '   B. Completely',
  'III. The Shepherd gathers His sheep',
  '   A. From every nation (John 10:16)',
  '',
  'Application',
  'Follow His voice this week.',
], [
  'title | THE GOOD SHEPHERD | John 10:1–18',
  'Point 1 of 3 | The Shepherd knows His sheep | ',
  'Point 2 of 3 | The Shepherd lays down His life | ',
  'Point 3 of 3 | The Shepherd gathers His sheep | ',
  'closing | Follow His voice this week. | ',
]);

reads('Markdown headings', [
  '# Grace That Finds Us',
  '## Introduction',
  'We were lost and could not find our own way home.',
  '## 1. Grace seeks',
  'Luke 15:4 tells of a shepherd who left the ninety nine.',
  '## 2. Grace restores',
  'The father ran to his son (Luke 15:20).',
  '## Conclusion',
  'Come home today.',
], [
  'title | Grace That Finds Us | ',
  'Introduction | We were lost and could not find our own way home. | ',
  'Point 1 of 2 | Grace seeks | Luke 15:4',
  'Point 2 of 2 | Grace restores | Luke 15:20',
  'closing | Come home today. | ',
]);

reads('points spoken as Firstly, Secondly, Thirdly', [
  'Living as Salt and Light',
  '',
  'Matthew 5:13-16',
  '',
  'Firstly, salt preserves. We stop the rot in the places God has put us.',
  '',
  'Secondly, salt gives flavour. Our lives should make people thirsty for God.',
  '',
  'Thirdly, light shines. A city set on a hill cannot be hidden.',
  '',
  'In conclusion, let your light shine before men.',
], [
  'title | Living as Salt and Light | Matthew 5:13–16',
  'Point 1 of 3 | Salt preserves. We stop the rot in the places God has put us. | ',
  'Point 2 of 3 | Salt gives flavour. Our lives should make people thirsty for God. | ',
  'Point 3 of 3 | Light shines. A city set on a hill cannot be hidden. | ',
  'closing | In conclusion, let your light shine before men. | ',
]);

reads('numbering that starts again under Conclusion', [
  'Overcoming Fear',
  'Introduction',
  '- What is fear?',
  '- Where does fear come from?',
  'Main points',
  '1. Fear is a spirit (2 Tim 1:7)',
  '2. Love casts out fear (1 John 4:18)',
  '3. God is with you (Isaiah 41:10)',
  'Conclusion',
  '1. Pray',
  '2. Read the Word',
  '3. Stay in fellowship',
], [
  'title | Overcoming Fear | ',
  'Introduction | What is fear? | ',
  'Introduction | Where does fear come from? | ',
  'Point 1 of 3 | Fear is a spirit | 2 Timothy 1:7',
  'Point 2 of 3 | Love casts out fear | 1 John 4:18',
  'Point 3 of 3 | God is with you | Isaiah 41:10',
  'Conclusion | Pray | ',
  'Conclusion | Read the Word | ',
  'Conclusion | Stay in fellowship | ',
]);

reads('bullets under a church notice', [
  'Sunday 27 December 2026',
  'The Year of Open Doors',
  'Rev. Mary Okafor',
  'Text: Revelation 3:7-8',
  '• God opens doors no man can shut – Rev. 3:8',
  '• Open doors have adversaries – 1 Cor. 16:9',
  '• We must walk through by faith – Heb. 11:8',
  'Altar call',
], [
  'title | The Year of Open Doors | Revelation 3:7–8',
  'Point 1 of 3 | God opens doors no man can shut | Revelation 3:8',
  'Point 2 of 3 | Open doors have adversaries | 1 Corinthians 16:9',
  'Point 3 of 3 | We must walk through by faith | Hebrews 11:8',
  'closing | Altar call | ',
]);

reads('MAIN POINT labels in capitals', [
  'SERMON: Holy Spirit our Helper',
  'SCRIPTURE: John 14:16, 26',
  'INTRODUCTION',
  'Jesus promised another Helper.',
  'MAIN POINT 1: He teaches us (John 14:26)',
  'MAIN POINT 2: He guides us (John 16:13)',
  'MAIN POINT 3: He empowers us (Acts 1:8)',
  'CONCLUSION',
  'Ask for Him (Luke 11:13)',
], [
  'title | Holy Spirit our Helper | John 14:16, 26',
  'Introduction | Jesus promised another Helper. | ',
  'Point 1 of 3 | He teaches us | John 14:26',
  'Point 2 of 3 | He guides us | John 16:13',
  'Point 3 of 3 | He empowers us | Acts 1:8',
  'closing | Ask for Him (Luke 11:13) | ',
]);

reads('two numbered lists under their own headings, then prayers', [
  'RCCG VICTORY PARISH',
  'SUNDAY SERVICE',
  'TOPIC: BREAKING LIMITS',
  'TEXT: ISAIAH 54:2-3',
  'MINISTER: PASTOR ADE',
  '',
  'INTRODUCTION',
  'Limits are barriers that stop a person from getting to where God has ordained.',
  '',
  'WHAT CAUSES LIMITATIONS?',
  '1. Sin (Isa 59:1-2)',
  '2. Ignorance (Hos 4:6)',
  '3. Fear (Num 13:33)',
  '',
  'HOW TO BREAK LIMITS',
  '1. Repent (Acts 3:19)',
  '2. Study the word (2 Tim 2:15)',
  '3. Be bold (Josh 1:9)',
  '',
  'PRAYERS',
  '1. Father, break every limit in my life.',
  '2. Lord, enlarge my coast.',
], [
  'title | BREAKING LIMITS | Isaiah 54:2–3',
  'Introduction | Limits are barriers that stop a person from getting to where God has ordained. | ',
  'section | WHAT CAUSES LIMITATIONS? | ',
  'Point 1 of 6 | Sin | Isaiah 59:1–2',
  'Point 2 of 6 | Ignorance | Hosea 4:6',
  'Point 3 of 6 | Fear | Numbers 13:33',
  'section | HOW TO BREAK LIMITS | ',
  'Point 4 of 6 | Repent | Acts 3:19',
  'Point 5 of 6 | Study the word | 2 Timothy 2:15',
  'Point 6 of 6 | Be bold | Joshua 1:9',
  'Prayers | Father, break every limit in my life. | ',
  'Prayers | Lord, enlarge my coast. | ',
]);

reads('an application under each point', [
  'Hope in the Storm (Mark 4:35-41)',
  '',
  'Big idea: Jesus is in the boat with you.',
  '',
  '1. The storm will come',
  'Even the disciples who obeyed Jesus met a storm. Obedience does not mean the absence of trouble.',
  'Application: What storm are you in today?',
  '',
  '2. The Saviour is near',
  'He was asleep on a pillow, but He was there.',
  'Application: Call on Him.',
  '',
  '3. The sea must obey',
  '"Peace, be still."',
  'Application: Rest in His authority.',
  '',
  'Closing: Who is in your boat?',
], [
  'title | Hope in the Storm | Mark 4:35–41',
  'Point 1 of 3 | The storm will come | ',
  'Application | What storm are you in today? | ',
  'Point 2 of 3 | The Saviour is near | ',
  'Application | Call on Him. | ',
  'Point 3 of 3 | The sea must obey | ',
  'section | "Peace, be still." | ',
  'Application | Rest in His authority. | ',
  'closing | Who is in your boat? | ',
]);

reads('labels written with a dash, Roman numerals to V', [
  'Sermon Title - Come to the Table',
  'Preacher - Rev. Samuel Osei',
  'Scripture Reading - 1 Corinthians 11:23-26',
  '',
  'I. Look Back: Remember His death',
  'II. Look In: Examine yourself',
  'III. Look Around: Discern the body',
  'IV. Look Forward: Until He comes',
  'V. Look Up: Give thanks',
  '',
  'Benediction',
], [
  'title | Come to the Table | 1 Corinthians 11:23–26',
  'Point 1 of 5 | Look Back: Remember His death | ',
  'Point 2 of 5 | Look In: Examine yourself | ',
  'Point 3 of 5 | Look Around: Discern the body | ',
  'Point 4 of 5 | Look Forward: Until He comes | ',
  'Point 5 of 5 | Look Up: Give thanks | ',
  'closing | Benediction | ',
]);

reads('Point One, Point Two', [
  'The Prodigal Son',
  'Intro',
  'Luke 15:11-32',
  'Point One - He left',
  'Luke 15:13',
  'Point Two - He lost',
  'Luke 15:14',
  'Point Three - He came home',
  'Luke 15:20',
  'Conclusion',
  'The Father is still watching the road.',
  'NB: play the song after this',
], [
  'title | The Prodigal Son | Luke 15:11–32',
  'Point 1 of 3 | He left | Luke 15:13',
  'Point 2 of 3 | He lost | Luke 15:14',
  'Point 3 of 3 | He came home | Luke 15:20',
  'closing | The Father is still watching the road. | ',
]);

reads('a title that starts with By', [
  'By His Stripes',
  'Pastor Tunde Bello',
  'Healing is the children\'s bread.',
  'a) Healing was paid for - Isaiah 53:5',
  'b) Healing is received by faith - Mark 5:34',
  'c) Healing is for today - Hebrews 13:8',
  'Memory verse: 1 Peter 2:24',
], [
  'title | By His Stripes | ',
  'Point 1 of 3 | Healing was paid for | Isaiah 53:5',
  'Point 2 of 3 | Healing is received by faith | Mark 5:34',
  'Point 3 of 3 | Healing is for today | Hebrews 13:8',
]);

reads('plain lines, each with its scripture below', [
  'Marriage Seminar 2026',
  'Session 2: Communication',
  'Listen first',
  'James 1:19',
  'Speak the truth in love',
  'Ephesians 4:15',
  'Forgive quickly',
  'Ephesians 4:32',
], [
  'title | Marriage Seminar 2026 | ',
  'Point 1 of 3 | Listen first | James 1:19',
  'Point 2 of 3 | Speak the truth in love | Ephesians 4:15',
  'Point 3 of 3 | Forgive quickly | Ephesians 4:32',
]);

reads('typed verses with their own numbers', [
  'Topic: Kingdom Prosperity',
  '1. Give (Luke 6:38)',
  'Luke 6:38 Give, and it shall be given unto you; good measure, pressed down, and shaken together.',
  '2. Work (2 Thess 3:10)',
  '3. Pray (Phil 4:6)',
  'Philippians 4:6',
  '6. Be careful for nothing; but in every thing by prayer and supplication.',
  '4. Wait (Hab 2:3)',
], [
  'title | Kingdom Prosperity | ',
  'Point 1 of 4 | Give | Luke 6:38',
  'Point 2 of 4 | Work | 2 Thessalonians 3:10',
  'Point 3 of 4 | Pray | Philippians 4:6',
  'Point 4 of 4 | Wait | Habakkuk 2:3',
]);

reads('small Roman numerals to v', [
  'WINNERS WAY',
  'Theme for the month: The Wonders of Praise',
  'Psalm 67:5-7',
  '',
  'Preamble',
  'Praise is a weapon. When we praise God, He inhabits our praises and takes over our battles.',
  '',
  'Benefits of praise',
  'i. It brings the presence of God - Ps 22:3',
  'ii. It silences the enemy - Ps 8:2',
  'iii. It opens prison doors - Acts 16:25-26',
  'iv. It brings increase - Ps 67:5-6',
  'v. It gives strength - Neh 8:10',
  '',
  'Prophetic declaration',
  'This week, your prison doors are opening.',
], [
  'Theme for the month | The Wonders of Praise | Psalms 67:5–7',
  'Introduction | Praise is a weapon. When we praise God, He inhabits our praises and takes over our battles. | ',
  'section | Benefits of praise | ',
  'Point 1 of 5 | It brings the presence of God | Psalm 22:3',
  'Point 2 of 5 | It silences the enemy | Psalm 8:2',
  'Point 3 of 5 | It opens prison doors | Acts 16:25–26',
  'Point 4 of 5 | It brings increase | Psalms 67:5–6',
  'Point 5 of 5 | It gives strength | Nehemiah 8:10',
  'closing | This week, your prison doors are opening. | ',
]);

reads('Markdown bold inside lines', [
  '**Jesus, the Way**',
  '',
  '**Text:** John 14:1-6',
  '',
  '**Introduction**',
  '- Thomas asked an honest question.',
  '- Jesus gave a personal answer.',
  '',
  '**Main Points**',
  '',
  '1. **The Way** – there is a road home (John 14:6)',
  '   - He does not point to the way. He is the way.',
  '2. **The Truth** – there is a word to trust (John 17:17)',
  '3. **The Life** – there is a future to live (John 10:10)',
  '',
  '**Conclusion**',
  'Will you come?',
], [
  'title | Jesus, the Way | John 14:1–6',
  'Introduction | Thomas asked an honest question. | ',
  'Introduction | Jesus gave a personal answer. | ',
  'Point 1 of 3 | The Way – there is a road home | John 14:6',
  'Point 2 of 3 | The Truth – there is a word to trust | John 17:17',
  'Point 3 of 3 | The Life – there is a future to live | John 10:10',
  'closing | Will you come? | ',
]);

reads('a title with a colon of its own', [
  'Ruth: A Story of Loyalty',
  'Rev Kwame Mensah, 3rd January 2027',
  'Key verse: Ruth 1:16',
  '',
  'Lesson 1: Loyalty stays when leaving is easier (Ruth 1:16-17)',
  'Lesson 2: Loyalty works in the field (Ruth 2:2-3)',
  'Lesson 3: Loyalty is rewarded (Ruth 4:13-17)',
  '',
  'Reflection questions',
  'Who has God placed beside you?',
  'Where is it hard to stay?',
], [
  'title | Ruth: A Story of Loyalty | Ruth 1:16',
  'Point 1 of 3 | Loyalty stays when leaving is easier | Ruth 1:16–17',
  'Point 2 of 3 | Loyalty works in the field | Ruth 2:2–3',
  'Point 3 of 3 | Loyalty is rewarded | Ruth 4:13–17',
  'Reflection questions | Who has God placed beside you? | ',
  'Reflection questions | Where is it hard to stay? | ',
]);

reads('scriptures written after the sentence', [
  'What does the Bible say about giving?',
  'First, giving starts with the heart. 2 Corinthians 9:7',
  'Second, giving is an act of worship. Exodus 35:5',
  'Finally, giving brings joy. Acts 20:35',
  'Let us pray.',
], [
  'title | What does the Bible say about giving? | ',
  'Point 1 of 3 | Giving starts with the heart. | 2 Corinthians 9:7',
  'Point 2 of 3 | Giving is an act of worship. | Exodus 35:5',
  'Point 3 of 3 | Giving brings joy. | Acts 20:35',
  'closing | Let us pray. | ',
]);

test('a Word file with its own numbered lists: the conclusion\'s steps are not points', () => {
  const p = (t, pr = '', run = '') => `<w:p><w:pPr>${pr}</w:pPr><w:r><w:rPr>${run}</w:rPr><w:t>${t}</w:t></w:r></w:p>`;
  const li = (t, num) => p(t, `<w:pStyle w:val="ListParagraph"/><w:numPr><w:ilvl w:val="0"/><w:numId w:val="${num}"/></w:numPr>`);
  const head = (t) => p(t, '', '<w:b/>');
  const o = S.outlineFrom(S.docxParagraphs([head('Rooted in Christ'), p('Pastor Ruth Adams'), head('Introduction'), p('A tree is only as strong as what you cannot see.'),
    li('We draw life from Him (John 15:5)', 1), li('We give thanks (1 Thessalonians 5:18)', 1), head('Conclusion'), li('Pray daily', 2), li('Read daily', 2)].join('')), { always: true });
  assert.deepEqual(shown(o), ['title | Rooted in Christ | ', 'Introduction | A tree is only as strong as what you cannot see. | ',
    'Point 1 of 2 | We draw life from Him | John 15:5', 'Point 2 of 2 | We give thanks | 1 Thessalonians 5:18', 'Conclusion | Pray daily | ', 'Conclusion | Read daily | ']);
});

test('a Word file whose headings are one word', () => {
  const p = (t, b) => `<w:p><w:r>${b ? '<w:rPr><w:b/></w:rPr>' : ''}<w:t>${t}</w:t></w:r></w:p>`;
  const o = S.outlineFrom(S.docxParagraphs(p('Rooted in Christ', 1) + p('Introduction', 1) + p('A tree needs roots.') + p('Rooted', 1) + p('We draw life from Him. John 15:5')
    + p('Overflowing', 1) + p('We give thanks. 1 Thessalonians 5:18') + p('Conclusion', 1) + p('Go deeper this week.')), { always: true });
  assert.deepEqual(shown(o).slice(2), ['Point 1 of 2 | Rooted | John 15:5', 'Point 2 of 2 | Overflowing | 1 Thessalonians 5:18', 'closing | Go deeper this week. | ']);
});

test('a song\'s Intro and Outro do not make it a sermon', () => {
  assert.equal(S.readText('Intro\nOh oh oh\nVerse 1\nYou are good\nChorus\nYour mercy never fails\nOutro\nAmen'), null);
});

test('a deck saved before the title was named keeps the title and labels it was made with', () => {
  const saved = { header: [{ text: 'Grace Church', refs: [] }, { text: 'Faith', refs: [] }], how: {}, other: [], items: [{ kind: 'story', text: 'Once there was a man.', refs: [] }] };
  assert.deepEqual(shown(saved), ['title | Faith | ', 'Introduction | Once there was a man. | ']);
});

test('what each line above the sermon is', () => {
  const isRef = (t) => /^[A-Z][a-z]+ \d+:\d+$/.test(t);
  const roles = { 'Prophetic Theme: I am redeemed': 'theme', 'Sermon: Grace': 'title', 'Text: John 3:16': 'scripture', 'John 3:16': 'scripture', 'Rev. Mary Okafor': 'speaker',
    'By John Smith': 'speaker', 'By His Stripes': 'plain', 'Sunday 27 December 2026': 'date', 'Grace Chapel International': 'church', 'Week 2': 'week', 'The March of Faith': 'plain', '6152Edited': 'mark' };
  for (const [text, role] of Object.entries(roles)) assert.equal(P.headerRole(text, isRef), role, text);
});

// A church's own outline, 25 Dec 2026: points under "Introduction", unnumbered lines in Word's list style between the points, a
// question swallowed by the verse above it, "I Jn." for 1 John, and "Teaching:" naming the title.
test('a Word outline with points under its introduction and lines that divide the rest', () => {
  const p = (t) => `<w:p><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const li = (t, num = '<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>') => `<w:p><w:pPr><w:pStyle w:val="ListParagraph"/>${num}</w:pPr><w:r><w:t>${t}</w:t></w:r></w:p>`;
  const verse = 'And she shall bring forth a son, and thou shalt call his name JESUS.';
  const o = S.outlineFrom(S.docxParagraphs([p('Grace Church Worldwide'), p('CHRISTMAS SERVICE TEACHING OUTLINE'), p('Friday, 25TH DECEMBER 2026'), p('Teaching: WHY CHRIST CAME'), p('…Jhn. 10:10…'),
    p('Introduction:'), li('Christmas celebrates salvation – Mat. 1:21'), p('Matt 1:21'), p(`21 ${verse}`),
    li('A new chapter was opened – Jn 3:3-5/21'), p('John 3:21'), p('21 But he that doeth truth cometh to the light.'), p('But why did Jesus come into the world?'),
    li('To save mankind from sin – Matt. 1:21/ Rom. 6:23.'), p('Matt 1:21'), p(`21 ${verse}`),
    li('To destroy the works of the devil - I Jn.3:8/ Acts 10:38'), p('1 John 3:8'), p('8 He that committeth sin is of the devil.'),
    li('But to enjoy the blessings of His coming', ''), li('Receive Him as Lord – Jn 3:3/ Jn.1:12'), p('John 3:3'), p('3 Jesus answered and said unto him.'),
    li('However, there is something one must do to connect with these blessings, for example:', ''), li('One must repent – Acts 2:38-41'), li('Jesus is Lord!', '')].join('')), { always: true });
  assert.deepEqual(shown(o), ['title | WHY CHRIST CAME | John 10:10', 'Introduction | Christmas celebrates salvation | Matthew 1:21', 'Introduction | A new chapter was opened | John 3:3–5, 21',
    'section | But why did Jesus come into the world? | ', 'Point 1 of 4 | To save mankind from sin | Matthew 1:21; Romans 6:23', 'Point 2 of 4 | To destroy the works of the devil | 1 John 3:8; Acts 10:38',
    'section | But to enjoy the blessings of His coming | ', 'Point 3 of 4 | Receive Him as Lord | John 3:3; John 1:12',
    'section | However, there is something one must do to connect with these blessings, for example | ', 'Point 4 of 4 | One must repent | Acts 2:38–41', 'closing | Jesus is Lord! | ']);
  assert.equal(o.how.verses, 5, 'every typed verse is offered, under the point it was typed for');
  assert.equal(S.build(o, {})[0].gen.footer, 'Grace Church Worldwide');
});
