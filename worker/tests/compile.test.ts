// What each model is sent, from real model descriptions (fixtures/video-models.json, from OpenRouter's public list).
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { compileTake, snapDuration, usable, type ClipElement } from '../src/compile.ts';
import type { VideoModel } from '../src/openrouter.ts';

const models = JSON.parse(readFileSync(new URL('fixtures/video-models.json', import.meta.url), 'utf8')).data as VideoModel[];
const model = (id: string) => models.find((m) => m.id === id)!;

const marta: ClipElement = { kind: 'character', name: 'Marta', voice_key: 'audio/m.mp3', images: ['images/m1.png', 'images/m2.png'] };
const brady: ClipElement = { kind: 'character', name: 'Brady', voice_key: null, images: ['images/b1.png', 'images/b2.png', 'images/b3.png'] };
const lounge: ClipElement = { kind: 'location', name: 'Velvet Lounge', voice_key: null, images: ['images/l1.png'] };
const clip = { prompt: 'Marta slides the envelope across.', duration: 25 };

test('HappyWan gets the full length, every image, the voice and the audio flag', () => {
  const c = compileTake(model('alibaba/happywan'), clip, '9:16', '720p', [marta, brady, lounge], null);
  assert.equal(c.params.duration, 25);
  assert.equal(c.params.resolution, '720p');
  assert.equal(c.params.generate_audio, true);
  // Round-robin: each element's primary before anyone's second angle.
  assert.deepEqual(c.inputs.images.map((i) => i.key),
    ['images/m1.png', 'images/b1.png', 'images/l1.png', 'images/m2.png', 'images/b2.png', 'images/b3.png']);
  assert.deepEqual(c.inputs.voices, [{ key: 'audio/m.mp3', label: "Marta's voice" }]);
  assert.match(c.prompt, /References — images 1, 4: Marta \(character\); images 2, 5, 6: Brady \(character\); image 3: Velvet Lounge \(location\); audio 1: Marta's voice\.$/);
});

test('an element in a look says so in the legend', () => {
  const suited = { ...brady, look: { name: 'Suit', description: 'navy three-piece' } };
  const c = compileTake(model('alibaba/happywan'), clip, '9:16', null, [suited], null);
  assert.match(c.prompt, /References — images 1, 2, 3: Brady \(character; look: Suit, navy three-piece\)\.$/);
});

test('Muse Video 2 is never sent the audio flag it rejects', () => {
  const c = compileTake(model('meta/muse-video-2'), clip, '9:16', null, [marta], null);
  assert.equal('generate_audio' in c.params, false);
  assert.equal(c.params.duration, 25);
});

test('Veo 3.1 Lite is capped at its longest length and four images', () => {
  const m = model('google/veo-3.1-lite');
  const c = compileTake(m, clip, '9:16', null, [marta, brady, lounge], null);
  assert.equal(c.params.duration, Math.max(...m.supported_durations!));
  assert.ok(c.inputs.images.length <= 4);
});

test('a first frame goes only to models that take one', () => {
  const happy = compileTake(model('alibaba/happywan'), clip, '9:16', null, [], 'images/last.png');
  assert.equal(happy.inputs.first_frame, 'images/last.png');
  const muse = compileTake(model('meta/muse-video-2'), clip, '9:16', null, [], 'images/last.png');
  assert.equal(muse.inputs.first_frame, undefined);
});

test('an aspect ratio or resolution the model can not make is refused before anything is sent', () => {
  assert.throws(() => compileTake(model('meta/muse-video-2'), clip, '9:16', '4K', [], null), /can't make 4K/);
  assert.throws(() => compileTake(model('alibaba/happywan'), clip, '7:3', null, [], null), /can't make 7:3/);
});

test('lengths snap to the nearest one the model makes; models needing more than text are not listed', () => {
  assert.equal(snapDuration({ supported_durations: [4, 6, 8] } as VideoModel, 25), 8);
  assert.equal(snapDuration({ supported_durations: [4, 6, 8] } as VideoModel, 5), 4);
  assert.equal(usable({ required_input_modalities: ['text', 'video'] } as VideoModel), false);
  assert.equal(usable({ required_input_modalities: ['text'] } as VideoModel), true);
});
