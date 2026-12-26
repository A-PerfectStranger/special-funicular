import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import type { IdentityClient } from './identity';
import {
  translateIncidentReason,
  translateNotificationState,
  translateOperationState,
  type HistoryPage,
} from './familyForm';
import { AppButton, Badge, Card, EmptyState, ScreenShell, StatusBanner } from './components/ui';
import { colors, radii, spacing, type Tone } from './theme';

export function History({
  identity,
  footer,
}: {
  identity: IdentityClient;
  footer: ReactNode;
}) {
  const [page, setPage] = useState<HistoryPage>({ records: [], next_cursor: null });
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('Consultando historial en línea…');
  const [messageTone, setMessageTone] = useState<Tone>('neutral');
  const mounted = useRef(true);

  const load = useCallback(
    async (before?: number) => {
      setBusy(true);
      setPage({ records: [], next_cursor: null });
      try {
        const result = await identity.familyRequest<HistoryPage>(
          `/v1/me/pickups?limit=25${before ? `&before=${before}` : ''}`,
        );
        if (!mounted.current) return;
        setPage(result);
        setMessage(result.records.length ? 'Historial consultado en línea.' : 'Sin registros todavía.');
        setMessageTone(result.records.length ? 'success' : 'neutral');
      } catch {
        if (mounted.current) {
          setMessage('Historial no disponible. Comprueba conexión e ingreso.');
          setMessageTone('danger');
        }
      } finally {
        if (mounted.current) setBusy(false);
      }
    },
    [identity],
  );

  useEffect(() => {
    mounted.current = true;
    identity
      .familyRequest<HistoryPage>('/v1/me/pickups?limit=25')
      .then(result => {
        if (!mounted.current) return;
        setPage(result);
        setMessage(result.records.length ? 'Historial consultado en línea.' : 'Sin registros todavía.');
        setMessageTone(result.records.length ? 'success' : 'neutral');
      })
      .catch(() => {
        if (mounted.current) {
          setMessage('Historial no disponible. Comprueba conexión e ingreso.');
          setMessageTone('danger');
        }
      });
    return () => {
      mounted.current = false;
    };
  }, [identity]);

  return (
    <ScreenShell
      title="Historial"
      subtitle="Salidas e incidencias de tus estudiantes"
      headerRight={
        <AppButton title="Actualizar" variant="secondary" compact disabled={busy} onPress={() => void load()} />
      }
      footer={footer}
    >
      <StatusBanner
        tone="primary"
        message="La decisión digital y el reporte físico son hechos distintos. Este historial es solo informativo y no autoriza entregas."
      />

      {message ? <StatusBanner message={message} tone={messageTone} /> : null}

      {page.records.length === 0 ? (
        <Card>
          <EmptyState
            title={busy ? 'Cargando registros…' : 'Sin registros de salida'}
            description={
              busy
                ? 'Obteniendo historial verificado desde el servidor.'
                : 'Cuando se registren retiros o incidencias aparecerán aquí en orden del más reciente al más antiguo.'
            }
          />
          {!busy ? (
            <AppButton title="Consultar historial reciente" variant="secondary" onPress={() => void load()} />
          ) : null}
        </Card>
      ) : (
        <View style={styles.list}>
          {page.records.map(record => {
            const stateInfo = translateOperationState(record.state);
            const incidentText = translateIncidentReason(record.incident_reason);
            const reportLabel =
              record.report_result === 'DELIVERED'
                ? 'Entrega física reportada'
                : record.report_result === 'NOT_DELIVERED'
                  ? 'No entrega reportada'
                  : 'Sin reporte físico';
            const reportTone: Tone =
              record.report_result === 'DELIVERED'
                ? 'success'
                : record.report_result === 'NOT_DELIVERED'
                  ? 'warning'
                  : 'neutral';

            return (
              <Card
                key={record.operation_id}
                title={record.student_name}
                subtitle={`Fecha local de sede: ${record.local_date}`}
                right={<Badge label={stateInfo.label} tone={stateInfo.tone} />}
              >
                <View style={styles.row}>
                  <Text style={styles.label}>Hecho físico</Text>
                  <Badge label={reportLabel} tone={reportTone} />
                </View>

                {record.report_result !== '' ? (
                  <View style={styles.row}>
                    <Text style={styles.label}>Evidencia del reporte</Text>
                    <Badge
                      label={record.report_protected ? 'Protegida en archivo' : 'Pendiente de protección'}
                      tone={record.report_protected ? 'success' : 'warning'}
                    />
                  </View>
                ) : null}

                {record.state === 'INCIDENCIA' || Boolean(record.incident_reason) ? (
                  <View style={styles.incidentBox}>
                    <Text style={styles.incidentText}>
                      {incidentText || 'Existe una incidencia registrada. Consulta con la escuela.'}
                    </Text>
                  </View>
                ) : null}

                {record.notification_states.length > 0 ? (
                  <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Avisos al proveedor</Text>
                    {record.notification_states.map(notice => (
                      <Text key={notice.state} style={styles.detail}>
                        {`• ${translateNotificationState(notice.state)} (${notice.count}). No acredita recepción ni lectura.`}
                      </Text>
                    ))}
                  </View>
                ) : null}

                {record.corrections.length > 0 ? (
                  <View style={styles.section}>
                    <Text style={styles.sectionTitle}>Correcciones técnicas vinculadas</Text>
                    {record.corrections.map(correction => (
                      <Text key={correction.event_id} style={styles.detail}>
                        {`• ${
                          correction.outcome === 'DELIVERED'
                            ? 'Entrega reportada'
                            : correction.outcome === 'NOT_DELIVERED'
                              ? 'No entrega'
                              : 'En revisión'
                        } · ${correction.protected ? 'protegida' : 'pendiente de protección'}`}
                      </Text>
                    ))}
                  </View>
                ) : null}
              </Card>
            );
          })}
        </View>
      )}

      {page.next_cursor !== null ? (
        <AppButton
          title="Siguiente página del historial"
          variant="secondary"
          disabled={busy}
          onPress={() => void load(page.next_cursor!)}
        />
      ) : null}
    </ScreenShell>
  );
}

const styles = StyleSheet.create({
  list: {
    gap: spacing.md,
  },
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: spacing.sm,
  },
  label: {
    fontSize: 13,
    color: colors.textSecondary,
  },
  incidentBox: {
    backgroundColor: colors.dangerBg,
    borderColor: colors.dangerBorder,
    borderWidth: 1,
    borderRadius: radii.sm,
    padding: spacing.sm,
  },
  incidentText: {
    fontSize: 12,
    color: colors.danger,
    lineHeight: 17,
  },
  section: {
    borderTopWidth: 1,
    borderTopColor: colors.surfaceMuted,
    paddingTop: spacing.sm,
    gap: 4,
  },
  sectionTitle: {
    fontSize: 12,
    fontWeight: '700',
    color: colors.text,
  },
  detail: {
    fontSize: 12,
    lineHeight: 17,
    color: colors.textSecondary,
  },
});
