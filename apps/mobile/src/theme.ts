export const colors = {
  bg: '#F3F6FA',
  surface: '#FFFFFF',
  surfaceMuted: '#EEF2F8',
  border: '#D8E1EE',
  borderStrong: '#B5C4DA',
  primary: '#0F2A4A',
  primaryPressed: '#1B3F6B',
  primarySoft: '#E6EFFA',
  accent: '#1D4ED8',
  success: '#065F46',
  successBg: '#ECFDF5',
  successBorder: '#6EE7B7',
  danger: '#991B1B',
  dangerBg: '#FEF2F2',
  dangerBorder: '#FCA5A5',
  warning: '#92400E',
  warningBg: '#FFFBEB',
  warningBorder: '#FCD34D',
  text: '#0F172A',
  textSecondary: '#475569',
  textMuted: '#64748B',
  white: '#FFFFFF',
} as const;

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 20,
  xxl: 24,
} as const;

export const radii = {
  sm: 8,
  md: 12,
  lg: 16,
  pill: 999,
} as const;

export type Tone = 'neutral' | 'primary' | 'success' | 'warning' | 'danger';
