export const name = 'dsh-session-memory'
export const inject = []

export function apply(ctx) {
  ctx.logger?.info?.('dsh-session-memory: bundle active; recall-hook available at /data/dsh/bin/sessions')
}
