/**
 * Mutable tool-output truncation limits.
 *
 * Kept in a dependency-free module so config loading can update them without
 * importing the truncation service (which pulls in the agent/permission stack).
 */
export const limits = {
  maxLines: 2000,
  maxBytes: 50 * 1024,
}

export function configure(input?: { max_lines?: number; max_bytes?: number }) {
  if (!input) return
  if (input.max_lines !== undefined) limits.maxLines = input.max_lines
  if (input.max_bytes !== undefined) limits.maxBytes = input.max_bytes
}
