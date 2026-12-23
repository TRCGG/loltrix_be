const PG_UNIQUE_VIOLATION = '23505';

/** drizzle은 pg 오류를 cause에 감싸 던진다. */
export const isUniqueViolation = (error: unknown) =>
  ((error as { cause?: { code?: string } })?.cause ?? (error as { code?: string }))?.code ===
  PG_UNIQUE_VIOLATION;
