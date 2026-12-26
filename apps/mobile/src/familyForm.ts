import { FamilyRequestError, PickupRequestError } from './identity.ts';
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

export function formatTimeInTimezone(date: Date, timezone: string): string {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: timezone,
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(date);
    const hh = parts.find(p => p.type === 'hour')?.value ?? '00';
    const mm = parts.find(p => p.type === 'minute')?.value ?? '00';
    return `${hh === '24' ? '00' : hh}:${mm}`;
  } catch {
    return date.toISOString().slice(11, 16);
  }
}

export function isoWeekdayForDate(isoDate: string): number {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return 1;
  const jsDay = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return jsDay === 0 ? 7 : jsDay;
}

export function offsetIsoDate(isoDate: string, days: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

function toMinutes(hhmm: string): number {
  const [h, m] = hhmm.split(':').map(Number);
  return h * 60 + m;
}

function fromMinutes(total: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, total));
  const hh = String(Math.floor(clamped / 60)).padStart(2, '0');
  const mm = String(clamped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function defaultAuthorizationForm(
  student: Pick<Student, 'timezone' | 'windows'>,
  now: Date = new Date(),
): { start: string; end: string; weekdays: number[]; from: string; until: string } {
  const today = formatDateInTimezone(now, student.timezone);
  const nowMinutes = toMinutes(formatTimeInTimezone(now, student.timezone));

  for (let offset = 0; offset <= 7; offset += 1) {
    const candidateDate = offsetIsoDate(today, offset);
    const weekday = isoWeekdayForDate(candidateDate);
    const matching = student.windows.filter(
      w =>
        w.weekday === weekday &&
        candidateDate >= w.start_date &&
        candidateDate <= w.end_date,
    );
    for (const win of matching) {
      const winStart = toMinutes(win.from);
      const winEnd = toMinutes(win.until);
      if (winEnd <= winStart) continue;
      if (offset === 0) {
        // Leave at least 2 minutes before start so clock_timestamp() never rejects as past.
        const earliest = Math.max(winStart, nowMinutes + 2);
        if (earliest + 5 <= winEnd) {
          return {
            start: candidateDate,
            end: candidateDate,
            weekdays: [weekday],
            from: fromMinutes(earliest),
            until: fromMinutes(Math.min(winEnd, earliest + 15)),
          };
        }
      } else {
        return {
          start: candidateDate,
          end: candidateDate,
          weekdays: [weekday],
          from: win.from,
          until: fromMinutes(Math.min(winEnd, winStart + 15)),
        };
      }
    }
  }

  const fallbackDay = offsetIsoDate(today, 1);
  const firstWindow = student.windows[0];
  return {
    start: fallbackDay,
    end: fallbackDay,
    weekdays: [isoWeekdayForDate(fallbackDay)],
    from: firstWindow?.from ?? '13:00',
    until: firstWindow?.until ?? '13:15',
  };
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
  return Array.from(new Set(days.filter(d => Number.isInteger(d) && d >= 1 && d <= 7))).sort(
    (a, b) => a - b,
  );
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const CLOCK_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function daysBetween(start: string, end: string): number {
  const [sy, sm, sd] = start.split('-').map(Number);
  const [ey, em, ed] = end.split('-').map(Number);
  const sMs = Date.UTC(sy, sm - 1, sd);
  const eMs = Date.UTC(ey, em - 1, ed);
  return Math.round((eMs - sMs) / 86400000);
}

export function validateAuthorizationForm(input: {
  start: string;
  end: string;
  weekdays: number[];
  from: string;
  until: string;
  timezone?: string;
  now?: Date;
}): { valid: true } | { valid: false; error: string } {
  const start = input.start.trim();
  const end = input.end.trim();
  const from = input.from.trim();
  const until = input.until.trim();
  const weekdays = normalizeWeekdays(input.weekdays);

  if (!ISO_DATE_RE.test(start)) {
    return { valid: false, error: 'Ingresa la fecha inicial en formato AAAA-MM-DD.' };
  }
  if (!ISO_DATE_RE.test(end)) {
    return { valid: false, error: 'Ingresa la fecha final en formato AAAA-MM-DD.' };
  }
  if (start > end) {
    return { valid: false, error: 'La fecha inicial no puede ser posterior a la fecha final.' };
  }
  const span = daysBetween(start, end);
  if (span > 365) {
    return { valid: false, error: 'El rango de fechas no puede superar 366 días.' };
  }
  if (weekdays.length === 0) {
    return { valid: false, error: 'Selecciona al menos un día de la semana.' };
  }
  if (!CLOCK_TIME_RE.test(from) || !CLOCK_TIME_RE.test(until)) {
    return { valid: false, error: 'Usa horas en formato 24 h (HH:MM), por ejemplo 13:00.' };
  }
  if (from >= until) {
    return { valid: false, error: 'La hora final debe ser posterior a la hora inicial.' };
  }

  let firstMatchingDate: string | null = null;
  for (let offset = 0; offset <= span; offset += 1) {
    const day = offsetIsoDate(start, offset);
    if (weekdays.includes(isoWeekdayForDate(day))) {
      firstMatchingDate = day;
      break;
    }
  }
  if (!firstMatchingDate) {
    return {
      valid: false,
      error:
        'Ninguna fecha dentro del rango coincide con los días de la semana seleccionados. Marca el día correspondiente.',
    };
  }

  if (input.timezone) {
    const now = input.now ?? new Date();
    const today = formatDateInTimezone(now, input.timezone);
    const currentClock = formatTimeInTimezone(now, input.timezone);
    if (firstMatchingDate < today) {
      return {
        valid: false,
        error: `La fecha ${firstMatchingDate} ya pasó en ${input.timezone}. Elige hoy o una fecha futura.`,
      };
    }
    if (firstMatchingDate === today && from <= currentClock) {
      return {
        valid: false,
        error: `La hora inicial (${from}) para hoy ya pasó en ${input.timezone} (hora actual: ${currentClock}). Elige una hora futura o fecha desde mañana.`,
      };
    }
  }

  return { valid: true };
}

export type QrSlotCandidate =
  | { status: 'ready'; validFromIso: string; startsSoon: boolean }
  | { status: 'too_early'; validFromIso: string }
  | { status: 'expired' };

export function computeIssueCandidate(
  slot: AuthorizationSlot,
  nowMs: number = Date.now(),
): QrSlotCandidate {
  const slotStart = Date.parse(slot.from);
  const slotEnd = Date.parse(slot.until);
  if (!Number.isFinite(slotStart) || !Number.isFinite(slotEnd) || slotEnd <= nowMs) {
    return { status: 'expired' };
  }
  // If the authorization slot is already open, request valid_from 15 s ahead so the
  // server's requested >= clock_timestamp() invariant succeeds while staying inside [from, until).
  const leadMs = 15_000;
  const effectiveStart = Math.max(slotStart, nowMs + leadMs);
  if (effectiveStart >= slotEnd) {
    return { status: 'expired' };
  }
  if (effectiveStart > nowMs + 24 * 3600 * 1000) {
    return { status: 'too_early', validFromIso: new Date(slotStart).toISOString() };
  }
  return {
    status: 'ready',
    validFromIso: new Date(effectiveStart).toISOString(),
    startsSoon: effectiveStart > slotStart,
  };
}

export function formatFamilyMutationError(error: unknown): string {
  if (error instanceof FamilyRequestError) {
    switch (error.status) {
      case 400:
        return 'El servidor rechazó los datos (HTTP 400). Revisa que la foto sea JPEG/PNG válida o que el horario esté en futuro dentro de la ventana escolar.';
      case 401:
      case 403:
        return `Se requiere MFA reciente (<= 5 min) o permiso de padre principal (HTTP ${error.status}). Reautentica con MFA y vuelve a intentar.`;
      case 409:
        return 'Conflicto de versión o idempotencia (HTTP 409). Actualiza el detalle del estudiante y consulta de nuevo.';
      case 429:
        return 'Demasiados intentos en poco tiempo (HTTP 429). Espera unos segundos y reintenta.';
      case 503:
        return 'Servicio temporalmente no disponible (HTTP 503). Reintenta exactamente los mismos datos.';
      default:
        return `Cambio sin confirmar (HTTP ${error.status}). Reintenta exactamente los mismos datos o reautentica con MFA.`;
    }
  }
  return 'Cambio sin confirmar por red o tiempo de espera. Reintenta exactamente los mismos datos o consulta de nuevo.';
}

export function formatQrIssueError(error: unknown): string {
  if (error instanceof PickupRequestError) {
    switch (error.code) {
      case 'INVALID_WINDOW':
        return 'Horario fuera de ventana: el QR solo puede emitirse desde ahora (futuro) y hasta 24 horas antes del inicio autorizado.';
      case 'DENIED':
        return 'Acceso denegado o MFA vencido (> 5 min). Reautentica con MFA y vuelve a intentar.';
      case 'CLOSED':
        return 'Este estudiante ya tiene un episodio de retiro cerrado para esa fecha local.';
      case 'RESCHEDULE_REQUIRED':
        return 'Ya existe un QR emitido para otro horario en esa fecha. Usa la opción de reprogramar o renueva el horario vigente.';
      case 'DOOR_SUSPENDED':
        return 'Emisión suspendida temporalmente por mantenimiento o recuperación de puerta.';
      case 'RATE_LIMITED':
        return 'Límite de emisión alcanzado. Espera unos segundos e intenta de nuevo.';
    }
    if (error.status === 401 || error.status === 403) {
      return `Se requiere MFA reciente (<= 5 min) para emitir QR (HTTP ${error.status}). Reautentica con MFA e intenta de nuevo.`;
    }
    return `No se emitió el QR (HTTP ${error.status}). Revisa horario (máximo 24 h antes) y conexión.`;
  }
  return 'No se emitió un QR utilizable por fallo de red. Comprueba conexión e intenta de nuevo.';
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
