import assert from 'node:assert/strict';
import test from 'node:test';
import { FamilyRequestError, PickupRequestError } from '../src/identity.ts';
import {
  computeIssueCandidate,
  defaultAuthorizationForm,
  formatDateInTimezone,
  formatFamilyMutationError,
  formatQrIssueError,
  formatWeekday,
  isoWeekdayForDate,
  normalizeWeekdays,
  offsetIsoDate,
  translateIncidentReason,
  translateNotificationState,
  translateOperationState,
  validateAuthorizationForm,
} from '../src/familyForm.ts';

test('authorization validation enforces ISO dates, weekdays, matching dates, and future local time', () => {
  // Saturday 2026-12-26 (ISO weekday 6) with weekday 6 checked -> valid
  assert.deepEqual(
    validateAuthorizationForm({
      start: '2026-12-26',
      end: '2026-12-26',
      weekdays: [6],
      from: '19:00',
      until: '19:15',
      timezone: 'America/Bogota',
      now: new Date('2026-12-26T23:40:00Z'), // 18:40 Bogota
    }),
    { valid: true },
  );

  // Saturday 2026-12-26 with only Mon-Fri checked -> rejected before hitting server
  assert.equal(
    validateAuthorizationForm({
      start: '2026-12-26',
      end: '2026-12-26',
      weekdays: [1, 2, 3, 4, 5],
      from: '19:00',
      until: '19:15',
    }).valid,
    false,
  );

  // Today's time already in the past in America/Bogota -> rejected locally
  assert.equal(
    validateAuthorizationForm({
      start: '2026-12-26',
      end: '2026-12-26',
      weekdays: [6],
      from: '13:00',
      until: '13:15',
      timezone: 'America/Bogota',
      now: new Date('2026-12-26T23:40:00Z'), // 18:40 Bogota
    }).valid,
    false,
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
      weekdays: [6],
      from: '14:00',
      until: '13:00',
    }).valid,
    false,
  );
});

test('defaultAuthorizationForm picks a valid future window on weekends and evenings', () => {
  // Saturday 18:40 Bogota with window 07:00-18:00 (already ended today) -> rolls to Sunday 07:00-07:15
  const nextDay = defaultAuthorizationForm(
    {
      timezone: 'America/Bogota',
      windows: [6, 7].map(weekday => ({
        weekday,
        from: '07:00',
        until: '18:00',
        start_date: '2026-01-01',
        end_date: '2027-12-31',
      })),
    },
    new Date('2026-12-26T23:40:00Z'),
  );
  assert.equal(nextDay.start, '2026-12-27');
  assert.deepEqual(nextDay.weekdays, [7]);
  assert.equal(nextDay.from, '07:00');
  assert.equal(nextDay.until, '07:15');

  // Saturday 18:40 Bogota with window 00:00-23:59 -> picks today 18:42-18:57 with weekday [6]
  const sameDay = defaultAuthorizationForm(
    {
      timezone: 'America/Bogota',
      windows: [
        {
          weekday: 6,
          from: '00:00',
          until: '23:59',
          start_date: '2026-01-01',
          end_date: '2027-12-31',
        },
      ],
    },
    new Date('2026-12-26T23:40:00Z'),
  );
  assert.equal(sameDay.start, '2026-12-26');
  assert.deepEqual(sameDay.weekdays, [6]);
  assert.equal(sameDay.from, '18:42');
  assert.equal(sameDay.until, '18:57');
});

test('computeIssueCandidate handles already-active slots, <=24h future, >24h too early, and expired', () => {
  const now = Date.parse('2026-12-26T23:40:00Z');

  // Already active wide slot: shifts valid_from to now + 15 s instead of past slot.from
  const active = computeIssueCandidate(
    { from: '2026-12-26T12:00:00Z', until: '2026-12-27T04:59:00Z' },
    now,
  );
  assert.equal(active.status, 'ready');
  if (active.status === 'ready') {
    assert.equal(active.startsSoon, true);
    assert.equal(active.validFromIso, '2026-12-26T23:40:15.000Z');
  }

  // Upcoming within 24 hours: keeps exact slot.from
  const upcoming = computeIssueCandidate(
    { from: '2026-12-27T12:00:00Z', until: '2026-12-27T12:15:00Z' },
    now,
  );
  assert.equal(upcoming.status, 'ready');
  if (upcoming.status === 'ready') {
    assert.equal(upcoming.startsSoon, false);
    assert.equal(upcoming.validFromIso, '2026-12-27T12:00:00.000Z');
  }

  // More than 24 hours away
  const tooEarly = computeIssueCandidate(
    { from: '2026-12-28T18:00:00Z', until: '2026-12-28T18:15:00Z' },
    now,
  );
  assert.equal(tooEarly.status, 'too_early');

  // Already expired
  const expired = computeIssueCandidate(
    { from: '2026-12-26T18:00:00Z', until: '2026-12-26T18:15:00Z' },
    now,
  );
  assert.equal(expired.status, 'expired');
});

test('error formatters surface safe HTTP/domain codes and ignore arbitrary text', () => {
  assert.match(formatFamilyMutationError(new FamilyRequestError(400)), /HTTP 400/);
  assert.match(formatFamilyMutationError(new FamilyRequestError(401)), /MFA/);
  assert.match(formatQrIssueError(new PickupRequestError(409, 'INVALID_WINDOW')), /24 horas/);
  assert.match(formatQrIssueError(new PickupRequestError(403, 'DENIED')), /MFA/);
  const untrusted = new PickupRequestError(409, 'RAW_SECRET_TEXT');
  assert.equal(untrusted.code, null);
  assert.equal(formatQrIssueError(untrusted).includes('RAW_SECRET_TEXT'), false);
});

test('timezone date formatting respects school IANA timezone regardless of UTC day', () => {
  const instant = new Date('2026-12-27T02:30:00Z');
  assert.equal(formatDateInTimezone(instant, 'America/Bogota'), '2026-12-26');
  assert.equal(formatDateInTimezone(instant, 'UTC'), '2026-12-27');
  assert.equal(isoWeekdayForDate('2026-12-26'), 6);
  assert.equal(isoWeekdayForDate('2026-12-27'), 7);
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
