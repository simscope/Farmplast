import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPaClimateAcknowledgement } from './paClimateAcknowledgement.mjs';

const desired = {
  revision: 3, target_f: 53, mode: 'OFF', manual_heat: false,
  hysteresis_f: 2, min_switch_ms: 60000,
};
const legacyReported = {
  revision: 3, target_f: 53, mode: 'OFF', heat: false,
  hysteresis_f: null, min_switch_ms: null,
};
const ack = (changes = {}) => buildPaClimateAcknowledgement({
  desired, reported: legacyReported, online: true, ...changes,
});

test('legacy Zone 1 confirms controls without claiming unreported thermostat fields applied', () => {
  assert.deepEqual(ack(), {
    revision: 3, acknowledged: false, controls_acknowledged: true,
    unreported_fields: ['hysteresis_f', 'min_switch_ms'], status: 'unsupported',
  });
});

test('matching reported thermostat fields fully acknowledge the command', () => {
  assert.deepEqual(ack({ reported: { ...legacyReported, hysteresis_f: 2, min_switch_ms: 60000 } }), {
    revision: 3, acknowledged: true, controls_acknowledged: true,
    unreported_fields: [], status: 'applied',
  });
});

test('a reported optional mismatch remains pending despite matching controls', () => {
  const result = ack({ reported: { ...legacyReported, hysteresis_f: 4, min_switch_ms: 60000 } });
  assert.equal(result.controls_acknowledged, true);
  assert.equal(result.acknowledged, false);
  assert.equal(result.status, 'pending');
  assert.deepEqual(result.unreported_fields, []);
});

test('a reported mismatch takes precedence over another unreported optional field', () => {
  const result = ack({ reported: { ...legacyReported, hysteresis_f: 4 } });
  assert.equal(result.status, 'pending');
  assert.equal(result.acknowledged, false);
  assert.deepEqual(result.unreported_fields, ['min_switch_ms']);
});

for (const [field, value] of [['revision', 2], ['mode', 'AUTO'], ['target_f', 54]]) {
  test('a core ' + field + ' mismatch cannot confirm controls', () => {
    const result = ack({ reported: { ...legacyReported, [field]: value } });
    assert.equal(result.controls_acknowledged, false);
    assert.equal(result.acknowledged, false);
    assert.equal(result.status, 'pending');
  });
}

for (const manualHeat of [true, false]) {
  test('MANUAL ' + (manualHeat ? 'ON' : 'OFF') + ' requires matching reported heat', () => {
    const result = ack({
      desired: { ...desired, mode: 'MANUAL', manual_heat: manualHeat },
      reported: { ...legacyReported, mode: 'MANUAL', heat: !manualHeat },
    });
    assert.equal(result.controls_acknowledged, false);
    assert.equal(result.acknowledged, false);
    assert.equal(result.status, 'pending');
  });
}

test('a matching MANUAL heat report confirms controls but retains unsupported optional status', () => {
  const result = ack({
    desired: { ...desired, mode: 'MANUAL', manual_heat: true },
    reported: { ...legacyReported, mode: 'MANUAL', heat: true },
  });
  assert.equal(result.controls_acknowledged, true);
  assert.equal(result.acknowledged, false);
  assert.equal(result.status, 'unsupported');
});

test('an offline matching report cannot confirm controls', () => {
  const result = ack({ online: false });
  assert.equal(result.controls_acknowledged, false);
  assert.equal(result.acknowledged, false);
  assert.equal(result.status, 'offline');
});

test('legacy controls remain fully acknowledged when no optional fields were requested', () => {
  const result = ack({ desired: { revision: 3, target_f: 53, mode: 'OFF', manual_heat: false } });
  assert.equal(result.controls_acknowledged, true);
  assert.equal(result.acknowledged, true);
  assert.equal(result.status, 'applied');
  assert.deepEqual(result.unreported_fields, []);
});

test('missing telemetry and malformed target values cannot confirm controls', () => {
  assert.equal(ack({ reported: null }).controls_acknowledged, false);
  assert.equal(ack({ reported: { ...legacyReported, target_f: '53' } }).controls_acknowledged, false);
  assert.equal(ack({ desired: { ...desired, target_f: NaN } }).controls_acknowledged, false);
});

test('matching missing or invalid modes cannot confirm controls', () => {
  for (const mode of [undefined, null, 'INVALID']) {
    const result = ack({ desired: { ...desired, mode }, reported: { ...legacyReported, mode } });
    assert.equal(result.controls_acknowledged, false);
    assert.equal(result.acknowledged, false);
  }
});

test('matching missing or invalid revisions cannot confirm controls', () => {
  for (const revision of [undefined, null, '3', NaN, -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    const result = ack({ desired: { ...desired, revision }, reported: { ...legacyReported, revision } });
    assert.equal(result.controls_acknowledged, false);
    assert.equal(result.acknowledged, false);
  }
});
