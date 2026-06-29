export function parseOriginList(value: string): string[] {
  return value
    .split(',')
    .map((origin) => normalizeOrigin(origin))
    .filter((origin) => origin.length > 0);
}

export function parseCorsOrigins(value: string): string | string[] {
  const origins = parseOriginList(value);

  return origins.length <= 1 ? (origins[0] ?? value) : origins;
}

function normalizeOrigin(origin: string): string {
  return origin.trim().replace(/\/$/, '');
}
