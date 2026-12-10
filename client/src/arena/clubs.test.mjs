import test from 'node:test';
import assert from 'node:assert/strict';
import { clubForModel, cosmeticRatings, rosterForModels } from './clubs.js';

test('recognises gateway aliases and filters other model families', () => {
  for (const id of ['openai/gpt-test', 'gpt-test', 'openai/o3-test', 'o3-test']) assert.equal(clubForModel(id)?.id, 'openai');
  for (const id of ['anthropic/claude-test', 'claude/claude-test', 'claude-test']) assert.equal(clubForModel(id)?.id, 'claude');
  assert.equal(clubForModel('google/gemini-test'), null);
  assert.equal(clubForModel(''), null);
});

test('cosmetic ratings stay consistent without changing player abilities', () => {
  const ratings = cosmeticRatings('openai/gpt-test');
  assert.deepEqual(cosmeticRatings('openai/gpt-test'), ratings);
  assert.ok(ratings.every(value => value >= 74 && value <= 96));
  const original = { teams: [0, 1].map(() => ({ name: 'Club', colors: { primary: '#fff' }, players: [{ speed: 7, shooting: 80 }] })) };
  const before = structuredClone(original);
  const roster = rosterForModels(original, ['openai/gpt-test', 'openai/gpt-other']);
  assert.deepEqual(original, before);
  assert.notEqual(roster.teams[0].colors.primary, roster.teams[1].colors.primary);
  assert.deepEqual(roster.teams[0].players, original.teams[0].players);
  assert.equal(roster.teams[0].club, 'openai');
  assert.equal(roster.teams[0].crest, '/assets/clubs/openai.png');
  assert.equal(rosterForModels(null, []), null);
  assert.deepEqual(rosterForModels(original, [null, 'other/model']), original);
});
