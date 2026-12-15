/**
 * Project binding for one Harness Session.
 *
 * A Session runs in one checkout. The adapter files own the target-to-repo relation,
 * so the binding is read from the CLI once per checkout and cached on the Session
 * object. The dynamic system-prompt section is the durable scope: unlike a user
 * message it is rebuilt on every request and is never removed by compaction.
 */

import { appendPluginRecord } from '@deepseek-ai/dsh-session-store'
import { isAbsolute, resolve } from 'node:path'

import { runFarm } from './bridge.js'

const PROJECT_EVENT = 'plugin:farm/project'
const bindings = new WeakMap()
const crossTargetCalls = new Set()

/** Mark one subagent call as an explicitly authorized cross-target delegation. */
export function markCrossTargetCall(callId) {
  if (callId) crossTargetCalls.add(callId)
}

/** Consume the authorization once; a normal call is not in the set. */
export function consumeCrossTargetCall(callId) {
  return callId ? crossTargetCalls.delete(callId) : false
}

/** Read the project record for one cwd, or the cross-target shape outside every adapter. */
export async function projectForCwd(cwd, signal) {
  if (!cwd) return null
  try {
    return await runFarm(['project', 'show', '--cwd', cwd], signal)
  } catch {
    return null
  }
}

/** Bind one Agent's Session to the project that owns its cwd. */
export async function bindProject(agent, signal) {
  const session = agent?.session
  const cwd = session?.header?.cwd
  if (session === undefined || !cwd) return null
  const cached = bindings.get(session)
  if (cached?.cwd === cwd) return cached.project
  const project = await projectForCwd(cwd, signal)
  // A resolver failure is not a cross-target binding; retry it on the next turn.
  if (project !== null) {
    bindings.set(session, { cwd, project })
    recordProject(session, project)
  }
  return project
}

/** The already-bound project for a Session; tools run after the turn's pre-step. */
export function projectOf(agent) {
  const session = agent?.session
  if (session === undefined) return null
  const cached = bindings.get(session)
  return cached?.cwd === session.header?.cwd ? cached.project ?? null : null
}

/** The target id, or '' for a cross-target Session. */
export function targetOf(agent) {
  return projectOf(agent)?.target || ''
}

/** The repo path, or '' for a cross-target Session. */
export function repoOf(agent) {
  return projectOf(agent)?.repo || ''
}

/** Resolve a requested child cwd against the parent and report its target. */
export async function childProject(agent, requested, signal) {
  const parentCwd = agent?.session?.header?.cwd
  if (!parentCwd) return null
  const cwd = requested
    ? isAbsolute(requested) ? requested : resolve(parentCwd, requested)
    : parentCwd
  if (cwd === parentCwd) return projectOf(agent) ?? await projectForCwd(cwd, signal)
  return await projectForCwd(cwd, signal)
}

/**
 * The system-prompt scope. A target Session reports only its own platform; the farm's
 * own checkout is explicitly cross-target so a goal word cannot silently pick a side.
 */
export function projectPrompt(project) {
  if (!project?.target) {
    return `Active project: DeepSeekFarm (cross-target).
This Session is not bound to a platform adapter. Do not infer a platform from a goal word or from an earlier summary; report only the work the operator asked for.`
  }
  return `Active project: ${project.target} — ${project.repo}.
This Session is scoped to ${project.target}. Report, route and write only ${project.target} work.
Tasks, evidence and reviews for other targets are not yours; do not report them unless the operator explicitly asks for a cross-target comparison.`
}

/** Append one durable record when the binding changes; independent test Sessions have no writer. */
function recordProject(session, project) {
  if (typeof appendPluginRecord !== 'function') return
  const target = project?.target || ''
  const repo = project?.repo || ''
  const events = session.snapshotEvents?.() ?? []
  const last = [...events].reverse().find(event => event.type === PROJECT_EVENT)
  if (last?.data?.target === target && last?.data?.repo === repo) return
  try {
    appendPluginRecord(session, PROJECT_EVENT, {
      target,
      repo,
      driver: project?.driver || '',
      boundAt: new Date().toISOString(),
    })
  } catch {
    // A fake or independent Session is not store-owned; the in-memory binding still works.
  }
}
