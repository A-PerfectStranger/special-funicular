import { useState, type ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import {
  defaultAuthorizationForm,
  formatDateInTimezone,
  formatTimeInTimezone,
  formatWeekday,
  isoWeekdayForDate,
  normalizeWeekdays,
  offsetIsoDate,
  validateAuthorizationForm,
  WEEKDAY_OPTIONS,
  type Caregiver,
  type Student,
} from '../familyForm';
import { AppButton, AppInput, Badge, Card, ScreenShell, StatusBanner } from '../components/ui';
import { colors, radii, spacing } from '../theme';

export function AuthorizationFormScreen({
  student,
  caregiver,
  busy,
  message,
  messageTone,
  onSubmit,
  onBack,
  onReauthenticate,
  footer,
}: {
  student: Student;
  caregiver: Caregiver;
  busy: boolean;
  message: string;
  messageTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onSubmit: (recurrence: {
    start_date: string;
    end_date: string;
    weekdays: number[];
    from: string;
    until: string;
  }) => void;
  onBack: () => void;
  onReauthenticate: () => void;
  footer: ReactNode;
}) {
  const [initial] = useState(() => defaultAuthorizationForm(student));
  const [start, setStart] = useState(initial.start);
  const [end, setEnd] = useState(initial.end);
  const [weekdays, setWeekdays] = useState<number[]>(initial.weekdays);
  const [from, setFrom] = useState(initial.from);
  const [until, setUntil] = useState(initial.until);
  const [validationError, setValidationError] = useState('');

  function toggleWeekday(day: number) {
    setWeekdays(prev =>
      prev.includes(day) ? prev.filter(d => d !== day) : normalizeWeekdays([...prev, day]),
    );
    setValidationError('');
  }

  function applyDatePreset(daysOffset: number, spanDays: number) {
    const now = new Date();
    const base = formatDateInTimezone(now, student.timezone);
    const currentClock = formatTimeInTimezone(now, student.timezone);
    const effectiveOffset = daysOffset === 0 && spanDays > 0 && from <= currentClock ? 1 : daysOffset;
    const nextStart = offsetIsoDate(base, effectiveOffset);
    const nextEnd = offsetIsoDate(nextStart, spanDays);
    setStart(nextStart);
    setEnd(nextEnd);
    if (spanDays === 0) {
      // Single-day preset: always align selected weekday to that exact calendar day.
      setWeekdays([isoWeekdayForDate(nextStart)]);
    } else {
      const windowDays = normalizeWeekdays(student.windows.map(w => w.weekday));
      setWeekdays(windowDays.length > 0 ? windowDays : [1, 2, 3, 4, 5]);
    }
    setValidationError('');
  }

  function handleSave() {
    const check = validateAuthorizationForm({
      start,
      end,
      weekdays,
      from,
      until,
      timezone: student.timezone,
    });
    if (!check.valid) {
      setValidationError(check.error);
      return;
    }
    setValidationError('');
    onSubmit({
      start_date: start.trim(),
      end_date: end.trim(),
      weekdays: normalizeWeekdays(weekdays),
      from: from.trim(),
      until: until.trim(),
    });
  }

  return (
    <ScreenShell
      title="Nueva autorización"
      subtitle={`${caregiver.name} · ${student.name}`}
      onBack={onBack}
      headerRight={<Badge label={student.timezone} tone="primary" />}
      footer={footer}
    >
      {message ? (
        <StatusBanner
          message={message}
          tone={messageTone}
          actionLabel={messageTone === 'danger' ? 'Reautenticar con MFA' : undefined}
          onAction={messageTone === 'danger' ? onReauthenticate : undefined}
        />
      ) : null}

      {validationError ? <StatusBanner message={validationError} tone="warning" /> : null}

      {student.windows.length > 0 ? (
        <Card title="Referencia de horario escolar">
          <View style={styles.windowsRow}>
            {student.windows.map((w, index) => (
              <Badge
                key={`${w.weekday}-${index}`}
                label={`${formatWeekday(w.weekday)} ${w.from}–${w.until}`}
                tone="neutral"
              />
            ))}
          </View>
        </Card>
      ) : null}

      <Card
        title="Rango de fechas"
        subtitle={`Fechas interpretadas en ${student.timezone}. No se admiten horarios en el pasado.`}
      >
        <View style={styles.presets}>
          <AppButton title="Hoy" variant="secondary" compact onPress={() => applyDatePreset(0, 0)} />
          <AppButton
            title="Mañana"
            variant="secondary"
            compact
            onPress={() => applyDatePreset(1, 0)}
          />
          <AppButton
            title="7 días"
            variant="secondary"
            compact
            onPress={() => applyDatePreset(0, 6)}
          />
        </View>
        <AppInput
          label="Fecha inicial"
          placeholder="AAAA-MM-DD"
          value={start}
          onChangeText={text => {
            setStart(text);
            setValidationError('');
          }}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={10}
        />
        <AppInput
          label="Fecha final"
          placeholder="AAAA-MM-DD (igual para un solo día)"
          value={end}
          onChangeText={text => {
            setEnd(text);
            setValidationError('');
          }}
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={10}
        />
      </Card>

      <Card title="Días de la semana">
        <View style={styles.chips}>
          {WEEKDAY_OPTIONS.map(option => {
            const active = weekdays.includes(option.day);
            return (
              <Pressable
                key={option.day}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: active }}
                accessibilityLabel={option.full}
                onPress={() => toggleWeekday(option.day)}
                style={[styles.chip, active && styles.chipActive]}
              >
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {option.short}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </Card>

      <Card
        title="Horario de retiro"
        subtitle="Debe ser futuro y estar contenido dentro de la ventana escolar"
      >
        <View style={styles.timeRow}>
          <View style={styles.timeField}>
            <AppInput
              label="Hora inicial"
              placeholder="HH:MM"
              value={from}
              onChangeText={text => {
                setFrom(text);
                setValidationError('');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={5}
            />
          </View>
          <View style={styles.timeField}>
            <AppInput
              label="Hora final"
              placeholder="HH:MM"
              value={until}
              onChangeText={text => {
                setUntil(text);
                setValidationError('');
              }}
              autoCapitalize="none"
              autoCorrect={false}
              maxLength={5}
            />
          </View>
        </View>
      </Card>

      <View style={styles.actions}>
        <AppButton
          title="Crear autorización"
          loading={busy}
          disabled={busy || !student.can_authorize}
          onPress={handleSave}
        />
        <AppButton title="Cancelar" variant="ghost" disabled={busy} onPress={onBack} />
      </View>
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  windowsRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.xs,
  },
  presets: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chips: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: spacing.sm,
  },
  chip: {
    minWidth: 52,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderRadius: radii.md,
    borderWidth: 1,
    borderColor: colors.borderStrong,
    backgroundColor: colors.surface,
    alignItems: 'center',
  },
  chipActive: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '700',
    color: colors.text,
  },
  chipTextActive: {
    color: colors.white,
  },
  timeRow: {
    flexDirection: 'row',
    gap: spacing.md,
  },
  timeField: {
    flex: 1,
  },
  actions: {
    gap: spacing.sm,
  },
});
