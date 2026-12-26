import assert from 'node:assert/strict';
import test from 'node:test';
import {
  formatDateInTimezone,
  formatWeekday,
  normalizeWeekdays,
  offsetIsoDate,
  translateIncidentReason,
  translateNotificationState,
  translateOperationState,
  validateAuthorizationForm,
} from '../src/familyForm.ts';

test('authorization validation enforces ISO dates, weekdays, and HH:MM intervals', () => {
  assert.deepEqual(
    validateAuthorizationForm({
      start: '2026-12-26',
      end: '2026-12-30',
      weekdays: [1, 3, 5],
      from: '13:00',
      until: '13:15',
    }),
    { valid: true },
  );

  assert.equal(
    validateAuthorizationForm({
      start: '2026-12-30',
      end: '2026-12-26',
      weekdays: [1],
      from: '13:00',
      until: '13:15',
    }).valid,
    false,
  );
  assert.equal(
    validateAuthorizationForm({
      start: '2026-12-26',
      end: '2026-12-26',
      weekdays: [],
      from: '13:00',
      until: '13:15',
    }).valid,
    false,
  );
  assert.equal(
    validateAuthorizationForm({
      start: '2026-12-26',
      end: '2026-12-26',
      weekdays: [2],
      from: '14:00',
      until: '13:00',
    }).valid,
    false,
  );
});

test('timezone date formatting respects school IANA timezone regardless of UTC day', () => {
  const instant = new Date('2026-12-27T02:30:00Z');
  assert.equal(formatDateInTimezone(instant, 'America/Bogota'), '2026-12-26');
  assert.equal(formatDateInTimezone(instant, 'UTC'), '2026-12-27');
  assert.equal(offsetIsoDate('2026-12-26', 6), '2027-01-01');
  assert.deepEqual(normalizeWeekdays([5, 1, 5, 9, 0, 3]), [1, 3, 5]);
  assert.equal(formatWeekday(1), 'Lun');
  assert.equal(formatWeekday(7), 'Dom');
});

test('state and notification translators keep honest domain semantics', () => {
  assert.equal(translateOperationState('HABILITADA').tone, 'success');
  assert.equal(translateOperationState('PENDIENTE_ARCHIVO').tone, 'warning');
  assert.equal(translateOperationState('INCIDENCIA').tone, 'danger');
  assert.match(translateIncidentReason('EVIDENCE_TIMEOUT'), /Archivo fuera de plazo/);
  assert.match(translateIncidentReason('PERMISSION_EXPIRED'), /30 s/);
  assert.match(translateNotificationState('PROVIDER_RECEIPT'), /servicio de notificaciones/);
  assert.equal(translateNotificationState('PROVIDER_RECEIPT').includes('leído'), false);
});
