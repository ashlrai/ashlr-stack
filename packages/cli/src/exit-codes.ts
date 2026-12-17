/** Process statuses used by Stack itself. Wrapped commands may return other codes. */
export const EXIT_CODES = {
  OK: 0,
  ERROR: 1,
  // Doctor already uses 2 when it finds issues.
  DOCTOR_ISSUES: 2,
} as const;
