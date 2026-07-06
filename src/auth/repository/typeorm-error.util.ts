const POSTGRES_UNIQUE_VIOLATION_CODE = '23505';

interface DriverErrorLike {
  code?: unknown;
  constraint?: unknown;
}

interface QueryErrorLike {
  driverError?: unknown;
}

export function isPostgresUniqueViolation(error: unknown, constraint: string): boolean {
  const driverError = getDriverError(error);

  return (
    driverError.code === POSTGRES_UNIQUE_VIOLATION_CODE && driverError.constraint === constraint
  );
}

function getDriverError(error: unknown): DriverErrorLike {
  if (!isObject(error)) {
    return {};
  }

  const queryError = error as QueryErrorLike;

  if (isObject(queryError.driverError)) {
    return queryError.driverError as DriverErrorLike;
  }

  return error as DriverErrorLike;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
