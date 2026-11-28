import assert from 'node:assert/strict';
import test from 'node:test';

import { computeTag, shouldPublish } from './release-plan.mjs';

const BASE = {
  ortVersion: '1.28.2',
  onnxruntimeNodeVersion: '1.25.1',
  sherpaVersion: '2.0.3',
  runtimeRevision: 1
};

test('publishes when pushed with a changed version or revision', () => {
  assert.equal(shouldPublish('push', 'false', BASE, undefined), true);
  assert.equal(shouldPublish('push', 'false', { ...BASE, runtimeRevision: 2 }, BASE), true);
  assert.equal(shouldPublish('push', 'false', BASE, BASE), false);
});

test('publishes on manual dispatch only when requested', () => {
  assert.equal(shouldPublish('workflow_dispatch', 'true', BASE, BASE), true);
  assert.equal(shouldPublish('workflow_dispatch', 'false', BASE, BASE), false);
  assert.equal(shouldPublish('pull_request', 'true', BASE, undefined), false);
});

test('formats immutable release tag', () => {
  assert.equal(computeTag(BASE), 'win7-runtime-v1.28.2-sherpa-2.0.3-r1');
});
