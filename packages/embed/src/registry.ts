export type Guest = {
  /** Stable id, e.g. "turtlenote". */
  id: string
  /** Exact origin the guest is served from, e.g. "http://localhost:3456". */
  origin: string
  /** Display name for host chrome. */
  name?: string
}

const origin = (url: string) => {
  try {
    return new URL(url).origin
  } catch {
    return ""
  }
}

/** Registered guest serving `url`, matched by exact origin. */
export function match(url: string, guests: Guest[]) {
  const o = origin(url)
  if (!o || o === "null") return
  return guests.find((g) => origin(g.origin) === o)
}

/** Append `?embed=<host>` so the guest boots chrome-less. Idempotent. */
export function embed(url: string, host: string) {
  try {
    const next = new URL(url)
    next.searchParams.set("embed", host)
    return next.toString()
  } catch {
    return url
  }
}
