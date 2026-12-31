/**
 * Photao reply shaping: JSON parse, root validation, thumbnail
 * mapping, and the never-upload-the-original reply shape.
 * Run: npm test -w @taobots/photao-bot
 */
import assert from 'node:assert/strict';
import {
  buildPhotoReply,
  isUnderRoot,
  parsePhotoReply,
  thumbnailCandidates,
} from '../src/photo-reply.js';
import { photaoCallModel, photaoConfig, questionFromTurn, runtime } from '../src/photao.js';

const ROOT = '/Users/yultao/Workspaces/contextao/photos/originals';
const THUMBS = '/Users/yultao/Workspaces/contextao/photos/thumbnails';
const BEACH = `${ROOT}/2026/sample/sample-beach-sunset.jpg`;
const CABIN = `${ROOT}/2026/sample/sample-snow-cabin.jpg`;
const CITY = `${ROOT}/2026/sample/sample-city-night.jpg`;

// Prose + structured JSON, the live sample shape.
const parsed = parsePhotoReply(
  `Found one match from Sample Beach.\n{"images":[{"path":"${BEACH}","description":"A beach sunset over calm water."}]}`,
);
assert.equal(parsed.missingJson, false);
assert.equal(parsed.prose, 'Found one match from Sample Beach.');
assert.deepEqual(parsed.images, [
  { path: BEACH, description: 'A beach sunset over calm water.' },
]);

// Code-fenced JSON is tolerated; prose paths are not candidates.
const fenced = parsePhotoReply(
  `See ${CITY} maybe.\n\`\`\`json\n{"images":[{"path":"${CABIN}","description":"Snow cabin."}]}\n\`\`\``,
);
assert.deepEqual(fenced.images.map((i) => i.path), [CABIN]);
assert.equal(fenced.prose, `See ${CITY} maybe.`);

// No match: empty images, prose kept.
const none = parsePhotoReply('Nothing like that in the archive.\n{"images": []}');
assert.equal(none.missingJson, false);
assert.deepEqual(none.images, []);
assert.equal(
  buildPhotoReply({ parsed: none, root: ROOT, thumbnailsRoot: THUMBS, exists: () => true }),
  'Nothing like that in the archive.',
);
const bareNone = parsePhotoReply('{"images":[]}');
assert.equal(
  buildPhotoReply({ parsed: bareNone, root: ROOT, thumbnailsRoot: THUMBS, exists: () => true }),
  'No matching photos found.',
);

// No JSON at all: stated plainly, nothing attached.
const noJson = parsePhotoReply('A beach sunset, probably.');
assert.equal(noJson.missingJson, true);
assert.match(
  buildPhotoReply({ parsed: noJson, root: ROOT, thumbnailsRoot: THUMBS, exists: () => true }),
  /no structured result/,
);

// Root validation: inside passes, outside/traversal/relative fail.
assert.equal(isUnderRoot(ROOT, BEACH), true);
assert.equal(isUnderRoot(ROOT, '/Users/yultao/Downloads/beach.jpg'), false);
assert.equal(isUnderRoot(ROOT, `${ROOT}/../descriptions/x.jpg.md`), false);
assert.equal(isUnderRoot(ROOT, ROOT), false);
assert.equal(isUnderRoot(ROOT, 'originals/2026/sample/sample-beach-sunset.jpg'), false);

// Thumbnail mapping: mirrored, .heic -> .jpg, .png keeps then .jpg.
assert.deepEqual(thumbnailCandidates(ROOT, THUMBS, BEACH), [
  `${THUMBS}/2026/sample/sample-beach-sunset.jpg`,
]);
assert.deepEqual(thumbnailCandidates(ROOT, THUMBS, `${ROOT}/2026/IMG_1234.heic`), [
  `${THUMBS}/2026/IMG_1234.jpg`,
]);
assert.deepEqual(thumbnailCandidates(ROOT, THUMBS, `${ROOT}/2026/shot.png`), [
  `${THUMBS}/2026/shot.png`,
  `${THUMBS}/2026/shot.jpg`,
]);

// Full reply: thumbnail on its own line (SDK uploads it), original
// inline in a sentence (never a bare path line, never uploaded).
const reply = buildPhotoReply({
  parsed,
  root: ROOT,
  thumbnailsRoot: THUMBS,
  exists: () => true,
});
const replyLines = reply.split('\n');
assert.ok(replyLines.includes(`${THUMBS}/2026/sample/sample-beach-sunset.jpg`));
assert.ok(!replyLines.includes(BEACH), 'original is never a bare path line');
assert.match(reply, new RegExp(`Original: \`${BEACH.replace(/\//g, '\\/')}\``));

// Missing thumbnail: plain note, still no original upload.
const noThumb = buildPhotoReply({
  parsed,
  root: ROOT,
  thumbnailsRoot: THUMBS,
  exists: () => false,
});
assert.match(noThumb, /No thumbnail preview yet/);
assert.ok(!noThumb.split('\n').includes(BEACH));

// Outside-root candidate is dropped and counted, valid one stays.
const mixed = parsePhotoReply(
  `Two candidates.\n{"images":[{"path":"${CITY}","description":"City night."},{"path":"/etc/passwd.jpg","description":"Nope."}]}`,
);
const mixedReply = buildPhotoReply({
  parsed: mixed,
  root: ROOT,
  thumbnailsRoot: THUMBS,
  exists: () => true,
});
assert.match(mixedReply, /Blocked 1 path\(s\) outside the photo root/);
assert.ok(!mixedReply.includes('/etc/passwd.jpg'));
assert.ok(mixedReply.split('\n').includes(`${THUMBS}/2026/sample/sample-city-night.jpg`));

// Config is required, no defaults: missing env fails fast naming it.
assert.throws(
  () => photaoConfig({}),
  /OPENAI_BASE_URL, OPENAI_MODEL, PHOTAO_ROOT, PHOTAO_THUMBNAILS_ROOT/,
);
const config = photaoConfig({
  OPENAI_BASE_URL: 'http://127.0.0.1:8325/v1',
  OPENAI_MODEL: 'photo',
  PHOTAO_ROOT: ROOT,
  PHOTAO_THUMBNAILS_ROOT: THUMBS,
});
assert.equal(config.baseUrl, 'http://127.0.0.1:8325/v1');
assert.equal(config.model, 'photo');
assert.equal(config.root, ROOT);
assert.equal(config.thumbnailsRoot, THUMBS);
assert.equal(photaoCallModel(config.model, 'db-photo'), 'db-photo');
assert.equal(photaoCallModel(config.model, '  db-photo  '), 'db-photo');
assert.equal(photaoCallModel(config.model), 'photo');
assert.equal(photaoCallModel(config.model, ''), 'photo');
assert.equal(photaoCallModel(config.model, '   '), 'photo');

process.env.OPENAI_BASE_URL = 'http://127.0.0.1:8325/v1';
process.env.OPENAI_MODEL = 'photo';
process.env.PHOTAO_ROOT = ROOT;
process.env.PHOTAO_THUMBNAILS_ROOT = THUMBS;
const reported = runtime();
assert.equal(reported.implementation, 'photao-bot');
assert.equal(reported.baseUrl, 'http://127.0.0.1:8325/v1');
assert.equal(reported.model, 'photo');
assert.equal(reported.provider, undefined);

// Mention token is stripped from the question sent to agentao.
assert.equal(
  questionFromTurn('@Photao (id=bot_seed_photao kind=bot) something cold and cozy'),
  'something cold and cozy',
);

console.log('photao-bot tests passed');
