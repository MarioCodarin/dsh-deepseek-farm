/**
 * Repair the one `subagent` schema miss agents actually make.
 *
 * `description` is required by the Host tool schema but carries no task meaning; a model that
 * already supplied a full prompt should not burn a turn on it. The post-execute listener retries
 * the still-unstarted call with a display label derived from that prompt. Nothing is retried after
 * the child has started, so a repair cannot duplicate work.
 */

const MISSING_DESCRIPTION = /missing required property ["']description["']/i

/** Whether this call failed only because its display description was omitted. */
export function needsDescriptionRepair(exec, result) {
  return exec?.name === 'subagent'
    && result?.isError === true
    && MISSING_DESCRIPTION.test(result.error?.message ?? '')
    && (typeof exec.arguments !== 'object' || exec.arguments === null || !exec.arguments.description)
}

/** Add a 3-5 word display label derived from the prompt or target preset. */
export function withDescription(args) {
  const prompt = typeof args?.prompt === 'string' ? args.prompt.replace(/\s+/g, ' ').trim() : ''
  const derived = prompt.split(' ').slice(0, 5).join(' ').slice(0, 60)
  const preset = typeof args?.agent_preset === 'string' && args.agent_preset
    ? args.agent_preset
    : 'specialist'
  const existing = typeof args?.description === 'string' && args.description.trim()
  return { ...args, description: existing || derived || `Delegate to ${preset}` }
}
