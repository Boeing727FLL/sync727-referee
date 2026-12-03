import './helpers/dom.ts';
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import React from 'react';
import { render, cleanup } from '@testing-library/react';
// The guest sign-in must never reach the live Firebase project from tests.
let guestSignIns = 0;
mock.module('../src/lib/anonymousSession.ts', { namedExports: { ensureAnonymousSession: async () => { guestSignIns++; return 'g-test'; }, GUEST_NAME: 'אורח', isGuestSession: async () => true } });
const { default: LandingPage, hasSavedSession } = await import('../src/pages/LandingPage.tsx');

import { TERMS_VERSION } from '../src/legal/termsAcceptance';
test('hasSavedSession is false with empty storage, true with a saved auth marker', () => {
  localStorage.clear();
  assert.equal(hasSavedSession(), false);
  localStorage.setItem('auth_user', '{"uid":"u1"}');
  assert.equal(hasSavedSession(), true);
  localStorage.clear();
});

test('hasSavedSession detects a persisted firebase auth user key', () => {
  localStorage.clear();
  localStorage.setItem('firebase:authUser:abc123:[DEFAULT]', '{}');
  assert.equal(hasSavedSession(), true);
  localStorage.clear();
});

test('LandingPage has no login for visitors: a first visit goes straight to the terms gate and starts a guest session', async () => {
  localStorage.clear();
  guestSignIns = 0;
  const first = render(React.createElement(LandingPage));
  assert.equal(first.container.querySelector('[data-stage]')?.getAttribute('data-stage'), 'landing');
  assert.equal(first.container.querySelector('[data-view]')?.getAttribute('data-view'), 'terms');
  assert.equal(first.container.querySelector('.v12-auth, #v12-pw'), null, 'no password field for visitors');
  await new Promise(r => setTimeout(r, 20));
  assert.equal(guestSignIns, 1, 'guest session requested once');
  first.unmount();
  cleanup();

  // Owner entry (?login=1) still shows the email login card, without a sign-up switch.
  window.history.pushState({}, '', '/?login=1');
  const owner = render(React.createElement(LandingPage));
  assert.equal(owner.container.querySelector('[data-view]')?.getAttribute('data-view'), 'auth');
  for (let i = 0; i < 40 && !owner.container.querySelector('#v12-pw'); i++) await new Promise(r => setTimeout(r, 50));
  const hasPw = Boolean(owner.container.querySelector('#v12-pw'));
  const hasSignupSwitch = Boolean(owner.container.querySelector('.v12-ph .v12-lnk'));
  owner.unmount();
  cleanup();
  window.history.pushState({}, '', '/');
  assert.ok(hasPw, 'owner login has a password field');
  assert.equal(hasSignupSwitch, false, 'no sign-up switch on the owner login');

  // Signed-in, terms already accepted: the disclaimer view opens on the same page, never a navigation.
  localStorage.setItem('auth_user', '{"uid":"u1"}');
  localStorage.setItem('terms_accepted:u1', TERMS_VERSION);
  const second = render(React.createElement(LandingPage));
  assert.equal(second.container.querySelector('[data-view]')?.getAttribute('data-view'), 'disclaimer');
  assert.ok(second.getByRole('button', { name: /./ }), 'confirm button present');
  second.unmount();
  cleanup();
  localStorage.clear();
});

test('LandingPage shows the one-time terms gate before the disclaimer for a user who has not accepted', () => {
  localStorage.clear();
  localStorage.setItem('auth_user', '{"uid":"u2"}');
  const view = render(React.createElement(LandingPage));
  assert.equal(view.container.querySelector('[data-view]')?.getAttribute('data-view'), 'terms');
  const cta = view.container.querySelector('.v12-gate .v12-go') as HTMLButtonElement;
  assert.ok(cta.disabled, 'continue stays disabled until the box is checked');
  view.unmount();
  cleanup();
  localStorage.clear();
});
