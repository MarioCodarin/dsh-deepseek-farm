/**
 * Repair the one `subagent` schema miss agents actually make.
 *
 * `description` is required by the Host tool schema but carries no task meaning; a model that
 * already supplied a full prompt should not burn a turn on it. The `tools/execute` wrapper retries
 * the call with a display label derived from that prompt. The host validates arguments before the
 * body, so the matched failure has not started a child; the retry cannot duplicate work.
 */

const MISSING_DESCRIPTION = /missing required property ["']description["']/i
const isObject = (value) => typeof value === 'object' && value !== null && !Array.isArray(value)

/** Whether this call failed only because its display description was omitted. */
export function needsDescriptionRepair(exec, result) {
  return exec?.name === 'subagent'
    && result?.isError === true
    && (result.error?.info === undefined || result.error.info.code === 'INVALID_ARGS')
    && MISSING_DESCRIPTION.test(result.error?.message ?? '')
    && isObject(exec.arguments)
    && !exec.arguments.description
}

/** Add a 3-5 word display label derived from the prompt or target preset. */
export function withDescription(args) {
  const prompt = typeof args?.prompt === 'string' ? args.prompt.replace(/\s+/g, ' ').trim() : ''
  const words = prompt.split(' ').filter(Boolean)
  const preset = typeof args?.agent_preset === 'string' && args.agent_preset
    ? args.agent_preset
    : 'specialist'
  const existing = typeof args?.description === 'string' && args.description.trim()
  if (existing) return { ...args, description: existing }
  if (words.length < 3) return { ...args, description: `Delegate to ${preset}` }
  let derived = words.slice(0, 5).join(' ')
  if (derived.length > 60) derived = derived.slice(0, 60).replace(/\s+\S*$/, '')
  return { ...args, description: derived }
}
