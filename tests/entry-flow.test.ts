import assert from 'node:assert/strict';
import test from 'node:test';
import {
  chatStarted,
  enterFromUrl,
  exitToIntro,
  initialEntryState,
  introContinue,
  showIntro,
} from '../src/features/referee/session/entryFlow.ts';

test('a cold visit starts on the intro', () => {
  const s = initialEntryState(false);
  assert.equal(showIntro(s), true);
  assert.equal(chatStarted(s), false);
});

test('?enter=chat with a saved session lands directly in the chat, no gate', () => {
  const s = initialEntryState(true);
  assert.equal(s.stage, 'chat');
  assert.equal(chatStarted(s), true);
  assert.equal(s.typewriterReady, true);
});

test('intro CTA: signed-in users go straight to the chat, guests go to login', () => {
  const s = initialEntryState(false);
  const guest = introContinue(s, false);
  assert.equal(guest.navigateToLogin, true);
  assert.equal(guest.next.stage, 'intro');
  const member = introContinue(s, true);
  assert.equal(member.navigateToLogin, false);
  assert.equal(member.next.stage, 'chat');
});

test('exit resets to a fresh intro; a later ?enter=chat opens the chat directly', () => {
  const exited = exitToIntro();
  assert.equal(showIntro(exited), true);
  assert.equal(enterFromUrl(exited).stage, 'chat');
});
