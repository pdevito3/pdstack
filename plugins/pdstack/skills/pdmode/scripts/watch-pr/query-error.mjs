// Port-owned modules import the query error from here rather than from
// github.mjs, which imports them; github.mjs re-exports it for its callers.

export class WatcherQueryError extends Error {
  failure;
  constructor(failure) {
    super(failure.detail);
    this.name = "WatcherQueryError";
    this.failure = failure;
  }
}

function raw(value) {
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

export function missing(path, value) {
  throw new WatcherQueryError({
    kind: "missing-field",
    retryable: true,
    detail:
      value === undefined
        ? `missing ${path}`
        : `invalid ${path}: ${raw(value)}`,
    ...(value === undefined ? {} : { rawValue: raw(value) }),
  });
}

export function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
