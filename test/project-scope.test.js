import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const projectRoot = resolve(packageRoot, '../..')
process.env.DEEPSEEK_FARM_DB = join(mkdtempSync(join(tmpdir(), 'dsh-farm-project-')), 'state.db')
const hasControlPlane = existsSync(join(projectRoot, 'src', 'deepseek_farm'))

const DALIYMOTION = '/Users/mariocodarin/BorgDev/DailyMotionAndroidAPI'
const YTM = '/Users/mariocodarin/BorgDev/BorgtifyYTAPI'
const SPOTIFY = '/Users/mariocodarin/BorgDev/BorgtifyAndroid'

const { apply: coreApply } = await import('../modules/core.js')
const { apply: meshApply } = await import('../modules/mesh.js')
const { apply: reviewApply } = await import('../modules/review.js')
const { markCrossTargetCall } = await import('../lib/project.js')

function composition() {
  const tools = new Map()
  const sections = []
  const handlers = new Map()
  const ctx = {
    on(name, handler) {
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      return () => {}
    },
    systemPrompt: {
      section(entry) {
        sections.push(entry)
        return () => {}
      },
    },
    tools: {
      register(tool) {
        assert.equal(tools.has(tool.name), false, `duplicate tool ${tool.name}`)
        tools.set(tool.name, tool)
      },
      async execute() {
        throw new Error('unexpected tool execution')
      },
    },
    get() {
      return undefined
    },
  }
  return { ctx, tools, sections, handlers }
}

function handler(handlers, name) {
  const list = handlers.get(name) ?? []
  return list.at(-1)
}

function agent(cwd) {
  return {
    id: `session-${cwd.replaceAll('/', '-')}`,
    options: { model: 'deepseek-v4.1-flash-fast' },
    session: {
      header: { cwd, agentPreset: 'lead' },
      snapshotEvents() {
        return []
      },
      append() {
        throw new Error('fake Session has no plugin-record writer')
      },
    },
  }
}

const signal = new AbortController().signal

async function bind(preStep, who) {
  await preStep(
    {
      agent: who,
      messages: [],
      turn: 1,
      step: 1,
      signal,
      modelSelection: { model: 'deepseek-v4.1-flash-fast' },
    },
    async () => ({ kind: 'enter', messages: [] }),
  )
}

async function makeTask(taskTool, who, fields) {
  return taskTool.execute(
    {
      action: 'create',
      requester: 'lead',
      capability: 'protocol',
      prompt: `test ${fields.target || 'project'} task`,
      ...fields,
    },
    { signal, agent: who },
  )
}

async function cancel(taskTool, who, taskId, crossTarget = false) {
  await taskTool.execute(
    {
      action: 'transition',
      task_id: taskId,
      owner: 'lead',
      status: 'cancelled',
      reason: 'test',
      cross_target: crossTarget,
    },
    { signal, agent: who },
  )
}

test('a Session binds to the checkout target on every turn', { skip: !hasControlPlane }, async () => {
  const { ctx, sections, handlers } = composition()
  coreApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const projectSection = sections.find(entry => entry.name === 'deepseek-farm:project')
  assert.ok(projectSection, 'the project scope section is registered')

  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)
  assert.match(projectSection.text({ agent: dm }), /Active project: dailymotion/)
  assert.match(projectSection.text({ agent: dm }), /DailyMotionAndroidAPI/)
  assert.match(projectSection.text({ agent: dm }), /scoped to dailymotion/)

  const ytm = agent(YTM)
  await bind(preStep, ytm)
  assert.match(projectSection.text({ agent: ytm }), /Active project: ytm/)
  assert.match(projectSection.text({ agent: ytm }), /BorgtifyYTAPI/)
  // The earlier Session keeps its own scope after the second one binds.
  assert.match(projectSection.text({ agent: dm }), /Active project: dailymotion/)
})

test('the farm checkout is explicitly cross-target', { skip: !hasControlPlane }, async () => {
  const { ctx, sections, handlers } = composition()
  coreApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const projectSection = sections.find(entry => entry.name === 'deepseek-farm:project')
  const farm = agent(projectRoot)
  await bind(preStep, farm)
  assert.match(projectSection.text({ agent: farm }), /cross-target/)
  assert.match(projectSection.text({ agent: farm }), /not bound to a platform adapter/)
})

test('the board read and task list follow the Session target', { skip: !hasControlPlane }, async () => {
  const { ctx, tools, handlers } = composition()
  coreApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)

  const status = await tools.get('farm_status').execute({}, { signal, agent: dm })
  assert.equal(status.project.target, 'dailymotion')
  assert.equal(status.target, 'dailymotion')
  assert.equal(status.scope, 'project')

  const task = await makeTask(tools.get('farm_task'), dm, {})
  assert.equal(task.target, 'dailymotion')
  const listed = await tools.get('farm_task').execute(
    { action: 'list' },
    { signal, agent: dm },
  )
  assert.ok(listed.items.some(item => item.id === task.id))
  await cancel(tools.get('farm_task'), dm, task.id)
})

test('a project Session refuses another target unless cross_target is set', { skip: !hasControlPlane }, async () => {
  const { ctx, tools, handlers } = composition()
  coreApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)

  await assert.rejects(
    makeTask(tools.get('farm_task'), dm, { target: 'spotify' }),
    /scoped to dailymotion/,
  )

  const spotify = await makeTask(tools.get('farm_task'), dm, {
    target: 'spotify',
    cross_target: true,
  })
  assert.equal(spotify.target, 'spotify')
  await assert.rejects(
    tools.get('farm_task').execute(
      { action: 'show', task_id: spotify.id },
      { signal, agent: dm },
    ),
    /belongs to spotify/,
  )
  const shown = await tools.get('farm_task').execute(
    { action: 'show', task_id: spotify.id, cross_target: true },
    { signal, agent: dm },
  )
  assert.equal(shown.id, spotify.id)
  await cancel(tools.get('farm_task'), dm, spotify.id, true)
})

test('the review gate ignores another target while keeping its own', { skip: !hasControlPlane }, async () => {
  const { ctx, tools, handlers } = composition()
  coreApply(ctx)
  reviewApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)

  const taskTool = tools.get('farm_task')
  const review = tools.get('farm_review')
  const spotify = await makeTask(taskTool, dm, {
    target: 'spotify',
    cross_target: true,
    prompt: 'gate spotify task',
  })
  const own = await makeTask(taskTool, dm, { prompt: 'gate project task' })

  const blocked = await review.execute({ action: 'gate' }, { signal, agent: dm })
  assert.equal(blocked.allowed, false)
  assert.equal(blocked.target, 'dailymotion')
  assert.deepEqual(blocked.problems, [`task ${own.id} is not terminal (pending)`])

  await cancel(taskTool, dm, own.id)
  const allowed = await review.execute({ action: 'gate' }, { signal, agent: dm })
  assert.equal(allowed.allowed, true)
  assert.equal(allowed.target, 'dailymotion')
  assert.ok(allowed.task_count >= 1, 'the cancelled project task stays in the target count')
  assert.equal(allowed.problems.length, 0)

  await cancel(taskTool, dm, spotify.id, true)
})

test('goal completion checks only the Session target', { skip: !hasControlPlane }, async () => {
  const { ctx, tools, handlers } = composition()
  coreApply(ctx)
  reviewApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)

  const taskTool = tools.get('farm_task')
  const spotify = await makeTask(taskTool, dm, {
    target: 'spotify',
    cross_target: true,
    prompt: 'goal spotify task',
  })
  const gate = handler(handlers, 'tools/pre-execute')
  const allow = async () => ({ kind: 'allow' })

  // A pending task in another target does not block this project's goal.
  assert.deepEqual(
    await gate({ name: 'update_goal', arguments: { action: 'complete' }, agent: dm, signal }, allow),
    { kind: 'allow' },
  )

  const own = await makeTask(taskTool, dm, { prompt: 'goal project task' })
  const denied = await gate(
    { name: 'update_goal', arguments: { action: 'complete' }, agent: dm, signal },
    allow,
  )
  assert.equal(denied.kind, 'deny')
  assert.match(denied.reason, new RegExp(own.id))

  await cancel(taskTool, dm, own.id)
  await cancel(taskTool, dm, spotify.id, true)
})

test('farm_delegate resolves the routed preset and keeps the child in the project', { skip: !hasControlPlane }, async () => {
  const { ctx, tools, handlers } = composition()
  coreApply(ctx)
  meshApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)

  let delegated
  ctx.tools.execute = async (batch) => {
    delegated = JSON.parse(batch.calls[0].arguments)
    return { results: [{ result: { ok: true, value: { sessionId: 'session-child' } } }] }
  }

  const result = await tools.get('farm_delegate').execute(
    {
      goal: 'close the TLS clienthello gap',
      description: 'TLS gap',
      prompt: 'Compare the ClientHello against the Pixel 8 reference',
    },
    { signal, agent: dm },
  )
  assert.equal(result.target, 'dailymotion')
  assert.equal(result.repo, DALIYMOTION)
  assert.ok(result.task_id.startsWith('task-'))
  assert.equal(delegated.cwd, DALIYMOTION)
  assert.ok(delegated.agent_preset)
  assert.ok(delegated.provider)
  assert.ok(delegated.model)
  assert.match(delegated.prompt, new RegExp(`Task ${result.task_id}`))
  await cancel(tools.get('farm_task'), dm, result.task_id)

  // The label is derived when the caller omits it.
  const derived = await tools.get('farm_delegate').execute(
    {
      capability: 'tls_clienthello_provenance',
      prompt: 'Second ClientHello smoke',
    },
    { signal, agent: dm },
  )
  assert.match(delegated.description, /^dailymotion /)
  await cancel(tools.get('farm_task'), dm, derived.task_id)
})

test('a subagent may not cross targets without farm_delegate', { skip: !hasControlPlane }, async () => {
  const { ctx, handlers } = composition()
  coreApply(ctx)
  meshApply(ctx)
  const preStep = handler(handlers, 'agent/pre-step')
  const dm = agent(DALIYMOTION)
  await bind(preStep, dm)

  const guard = handler(handlers, 'tools/pre-execute')
  const allow = async () => ({ kind: 'allow' })

  const crossed = await guard(
    { name: 'subagent', arguments: { cwd: YTM }, agent: dm, signal },
    allow,
  )
  assert.equal(crossed.kind, 'deny')
  assert.match(crossed.reason, /scoped to dailymotion/)
  assert.match(crossed.reason, /ytm/)

  // An explicitly authorized farm_delegate call is the escape hatch.
  markCrossTargetCall('call-cross')
  assert.deepEqual(
    await guard(
      {
        name: 'subagent',
        callId: 'call-cross',
        arguments: { cwd: YTM },
        agent: dm,
        signal,
      },
      allow,
    ),
    { kind: 'allow' },
  )

  assert.deepEqual(
    await guard({ name: 'subagent', arguments: { cwd: DALIYMOTION }, agent: dm, signal }, allow),
    { kind: 'allow' },
  )
  assert.deepEqual(
    await guard({ name: 'subagent', arguments: {}, agent: dm, signal }, allow),
    { kind: 'allow' },
  )
})
