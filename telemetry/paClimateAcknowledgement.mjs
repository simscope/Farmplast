const optionalThermostatFields = ['hysteresis_f', 'min_switch_ms'];

// Older controllers can confirm the controls while omitting the optional
// thermostat fields. Keep that distinction visible instead of claiming them applied.
export function buildPaClimateAcknowledgement({ desired = {}, reported = null, online = false } = {}) {
  const controlsAcknowledged = !!(online && reported &&
    Number.isSafeInteger(desired.revision) && desired.revision >= 0 &&
    ['AUTO', 'MANUAL', 'OFF'].includes(desired.mode) &&
    reported.revision === desired.revision && reported.mode === desired.mode &&
    Number.isFinite(reported.target_f) && Number.isFinite(desired.target_f) &&
    Math.abs(reported.target_f - desired.target_f) < 0.01 &&
    (desired.mode !== 'MANUAL' ||
      (typeof desired.manual_heat === 'boolean' && reported.heat === desired.manual_heat)));
  const optionalFields = optionalThermostatFields.filter(field => desired[field] !== undefined);
  const unreportedFields = optionalFields.filter(field => reported?.[field] == null);
  const optionalMismatch = optionalFields.some(field =>
    !unreportedFields.includes(field) && reported[field] !== desired[field]);
  const acknowledged = controlsAcknowledged && !optionalMismatch && unreportedFields.length === 0;
  const status = !online ? 'offline' : !controlsAcknowledged || optionalMismatch ? 'pending' :
    unreportedFields.length ? 'unsupported' : 'applied';

  return {
    revision: desired.revision ?? null,
    acknowledged,
    controls_acknowledged: controlsAcknowledged,
    unreported_fields: unreportedFields,
    status,
  };
}
