import type { Tone } from './theme.ts';

export type SchoolWindow = {
  weekday: number;
  from: string;
  until: string;
  start_date: string;
  end_date: string;
};

export type Student = {
  id: string;
  name: string;
  timezone: string;
  principal: boolean;
  can_authorize: boolean;
  windows: SchoolWindow[];
};

export type Caregiver = {
  id: string;
  name: string;
  document: string;
  version: number;
};

export type AuthorizationSlot = {
  from: string;
  until: string;
};

export type Authorization = {
  id: string;
  caregiver_id: string;
  revoked: boolean;
  schedule: AuthorizationSlot[];
};

export type FamilyRecords = {
  caregivers: Caregiver[];
  authorizations: Authorization[];
};

export type HistoryRecord = {
  sequence: number;
  operation_id: string;
  student_name: string;
  local_date: string;
  state: string;
  incident_reason: string;
  report_result: string;
  report_protected: boolean;
  notification_states: { state: string; count: number }[];
  corrections: { event_id: string; outcome: string; protected: boolean }[];
};

export type HistoryPage = {
  records: HistoryRecord[];
  next_cursor: number | null;
};

export const WEEKDAY_OPTIONS: readonly { day: number; short: string; full: string }[] = [
  { day: 1, short: 'Lun', full: 'Lunes' },
  { day: 2, short: 'Mar', full: 'Martes' },
  { day: 3, short: 'Mié', full: 'Miércoles' },
  { day: 4, short: 'Jue', full: 'Jueves' },
  { day: 5, short: 'Vie', full: 'Viernes' },
  { day: 6, short: 'Sáb', full: 'Sábado' },
  { day: 7, short: 'Dom', full: 'Domingo' },
];

export function formatWeekday(day: number): string {
  return WEEKDAY_OPTIONS.find(item => item.day === day)?.short ?? `Día ${day}`;
}

export function formatDateInTimezone(date: Date, timezone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(date);
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function offsetIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function formatTimestampInTimezone(iso: string, timezone: string): string {
  try {
    return new Date(iso).toLocaleString('es-CO', {
      timeZone: timezone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}

export function normalizeWeekdays(days: number[]): number[] {
  return Array.from(new Set(days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7))).sort((a, b) => a - b);
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

export function validateAuthorizationForm(input: {
  start: string;
  end: string;
  weekdays: number[];
  from: string;
  until: string;
}): { valid: true } | { valid: false; error: string } {
  const start = input.start.trim();
  const end = input.end.trim();
  const from = input.from.trim();
  const until = input.until.trim();
  const weekdays = normalizeWeekdays(input.weekdays);

  if (!ISO_DATE_RE.test(start)) return { valid: false, error: 'Ingresa la fecha inicial en formato AAAA-MM-DD.' };
  if (!ISO_DATE_RE.test(end)) return { valid: false, error: 'Ingresa la fecha final en formato AAAA-MM-DD.' };
  if (start > end) return { valid: false, error: 'La fecha inicial no puede ser posterior a la fecha final.' };
  if (weekdays.length === 0) return { valid: false, error: 'Selecciona al menos un día de la semana.' };
  if (!CLOCK_TIME_RE.test(from) || !CLOCK_TIME_RE.test(until)) {
    return { valid: false, error: 'Usa horas en formato 24 h (HH:MM), por ejemplo 13:00.' };
  }
  if (from >= until) return { valid: false, error: 'La hora final debe ser posterior a la hora inicial.' };
  return { valid: true };
}

export function translateOperationState(state: string | undefined): { label: string; tone: Tone } {
  switch (state) {
    case 'HABILITADA':
      return { label: 'Permiso digital vigente', tone: 'success' };
    case 'PENDIENTE_ARCHIVO':
      return { label: 'Pendiente de protección en archivo', tone: 'warning' };
    case 'INCIDENCIA':
      return { label: 'Incidencia registrada', tone: 'danger' };
    case 'ENTREGA_REPORTADA':
      return { label: 'Reporte físico registrado', tone: 'primary' };
    default:
      return { label: 'Sin certeza en línea', tone: 'danger' };
  }
}

export function translateIncidentReason(reason: string | undefined): string {
  switch (reason) {
    case '':
    case undefined:
      return '';
    case 'EVIDENCE_TIMEOUT':
      return 'Archivo fuera de plazo (<= 5 s). El token fue consumido y no habilita entrega.';
    case 'PERMISSION_EXPIRED':
      return 'Permiso de 30 s vencido sin reporte oportuno.';
    case 'LATE_PHYSICAL_REPORT':
      return 'Reporte registrado fuera de la ventana de permiso.';
    case 'DISCREPANCY_REJECTED':
      return 'Rechazo presencial por discrepancia en la verificación.';
    default:
      return `Incidencia técnica (${reason}). Escalar al equipo escolar.`;
  }
}

export function translateNotificationState(state: string): string {
  switch (state) {
    case 'PROVIDER_RECEIPT':
      return 'Transferido al servicio de notificaciones del teléfono';
    case 'PROVIDER_ACCEPTED':
      return 'Aceptado por el proveedor de avisos';
    case 'SUPPRESSED':
      return 'Suspendido por cambio de vínculo o cuenta';
    default:
      return 'Pendiente de entrega al proveedor';
  }
}
