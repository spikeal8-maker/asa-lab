import test from 'node:test';
import assert from 'node:assert/strict';
import { guestDestination } from '../../apps/web/src/guest/entry.ts';

const route = (path, enabled = false) =>
  guestDestination(new URL(path, 'https://asa-lab.ru'), enabled);

test('preview is explicit and classic is an unconditional rollback', () => {
  assert.equal(route('/'), null);
  assert.equal(route('/#track'), null);
  assert.equal(route('/?guest=lab'), '/guest-lab/index.html');
  assert.equal(route('/?guest=lab#track'), '/guest-lab/index.html#track');
  assert.equal(route('/?guest=classic', true), null);
  assert.equal(route('/?guest=classic&guest=lab', true), null);
  assert.equal(route('/?guest=foo', true), null);
});
test('rollout permits ordinary entries and exact guest anchors', () => {
  assert.equal(route('/', true), '/guest-lab/index.html');
  assert.equal(route('/#/', true), '/guest-lab/index.html');
  assert.equal(route('/?guest=lab#track-code'), '/guest-lab/index.html#track-code');
  assert.equal(route('/?utm_source=vk#cad', true), '/guest-lab/index.html#cad');
  assert.equal(route('/?guest=lab&utm_campaign=tt#robot'), '/guest-lab/index.html#robot');
});
test('authentication, public courses, app routes and callbacks always stay with the service', () => {
  for (const path of [
    '/?guest=lab#/sign-in',
    '/?guest=lab#/sign-up',
    '/#/join-class',
    '/#/organization-sign-in',
    '/#/gallery',
    '/#/projects/abc',
    '/#access_token=sensitive',
    '/?guest=lab&code=123&state=abc',
    '/callback?guest=lab',
    '/guest-lab/index.html',
    '/public/projects/1',
    '/?returnTo=/',
    '/?guest=lab&MAXInitData=secret',
    '/#track?token=foo',
    '/?guest=lab#unknown',
  ])
    assert.equal(route(path, true), null, path);
});
