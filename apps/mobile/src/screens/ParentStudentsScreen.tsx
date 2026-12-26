import type { ReactNode } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import type { Student } from '../familyForm';
import { AppButton, Badge, Card, EmptyState, ScreenShell, StatusBanner } from '../components/ui';
import { colors, radii, spacing } from '../theme';

export function ParentStudentsScreen({
  students,
  busy,
  message,
  messageTone,
  onRefresh,
  onSelectStudent,
  footer,
}: {
  students: Student[];
  busy: boolean;
  message: string;
  messageTone: 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
  onRefresh: () => void;
  onSelectStudent: (student: Student) => void;
  footer: ReactNode;
}) {
  return (
    <ScreenShell
      title="Mi familia"
      subtitle="Selecciona un estudiante para ver cuidadores, autorizaciones y QR"
      headerRight={
        <AppButton title="Actualizar" variant="secondary" compact disabled={busy} onPress={onRefresh} />
      }
      footer={footer}
    >
      {message ? <StatusBanner message={message} tone={messageTone} /> : null}

      {students.length === 0 ? (
        <Card>
          <EmptyState
            title={busy ? 'Consultando estudiantes…' : 'Sin estudiantes vinculados'}
            description={
              busy
                ? 'Obteniendo información verificada en línea.'
                : 'No hay estudiantes activos asociados a tu cuenta o no fue posible cargar la lista.'
            }
          />
          {!busy ? (
            <AppButton title="Reintentar consulta" variant="secondary" onPress={onRefresh} />
          ) : null}
        </Card>
      ) : (
        <View style={styles.list}>
          {students.map(student => (
            <Pressable
              key={student.id}
              accessibilityRole="button"
              accessibilityLabel={`Abrir detalle de ${student.name}`}
              disabled={busy}
              onPress={() => onSelectStudent(student)}
              style={({ pressed }) => [styles.studentCard, pressed && styles.pressed]}
            >
              <View style={styles.cardTop}>
                <Text style={styles.studentName}>{student.name}</Text>
                <Badge
                  label={student.principal ? 'Principal' : 'Solo consulta'}
                  tone={student.principal ? 'primary' : 'neutral'}
                />
              </View>
              <Text style={styles.meta}>Zona horaria de sede: {student.timezone}</Text>
              <View style={styles.cardBottom}>
                <Text style={styles.windowsCount}>
                  {student.windows.length === 1
                    ? '1 ventana escolar configurada'
                    : `${student.windows.length} ventanas escolares configuradas`}
                </Text>
                <Text style={styles.chevron}>Abrir ›</Text>
              </View>
            </Pressable>
          ))}
        </View>
      )}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.md,
  },
  studentCard: {
    backgroundColor: colors.surface,
    borderRadius: radii.lg,
    borderWidth: 1,
    borderColor: colors.border,
    padding: spacing.lg,
    gap: spacing.sm,
    elevation: 1,
  },
  pressed: {
    opacity: 0.85,
  },
  cardTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  studentName: {
    flex: 1,
    fontSize: 17,
    fontWeight: '700',
    color: colors.text,
  },
  meta: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  cardBottom: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingTop: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.surfaceMuted,
  },
  windowsCount: {
    fontSize: 12,
    color: colors.textMuted,
  },
  chevron: {
    fontSize: 14,
    fontWeight: '700',
    color: colors.accent,
  },
});
