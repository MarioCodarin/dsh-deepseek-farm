import assert from 'node:assert/strict'
import test from 'node:test'

import { STOCK_WORKER_PROMPT, stockWorkerPrompt } from '../lib/detection-frame.js'
import { apply as coreApply } from '../modules/core.js'

function fakeSession() {
  return {
    events: [],
    appended: [],
    snapshotEvents() { return this.events },
    append(type, data) { this.appended.push({ type, data }) },
  }
}

function fakeCtx(services = {}) {
  const handlers = new Map()
  const sections = []
  const ctx = {
    on(event, listener) { handlers.set(event, listener) },
    systemPrompt: { section(section) { sections.push(section); return () => {} } },
    tools: { register() {} },
    get(name) { return services[name] },
  }
  coreApply(ctx)
  return { ctx, handlers, sections }
}

function fakeAgent(model = 'deepseek/deepseek-v4.1-flash-1017', provider = 'orcarouter') {
  let current = { provider, model }
  const session = fakeSession()
  const selections = []
  return {
    options: { provider, model },
    session,
    selections,
    model: {
      current() { return current },
      select(selection) { current = selection; selections.push(selection) },
    },
  }
}

const ORCA = { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1017' }
const OPENCODE = { provider: 'opencode-go', model: 'deepseek-v4.1-flash' }
const ORCACYBER = { provider: 'orcarouter', model: 'orca/orcacyber-hy4-flash' }

test('only stock routes get the worker prompt, never OrcaCyber abliterated routes', () => {
  assert.equal(stockWorkerPrompt(ORCA), STOCK_WORKER_PROMPT)
  assert.equal(stockWorkerPrompt(OPENCODE), STOCK_WORKER_PROMPT)
  // OrcaCyber routes are refusal-free cyber post-trains; they answer detection prompts
  // without the stock-worker frame.
  assert.equal(stockWorkerPrompt(ORCACYBER), '')
  assert.equal(stockWorkerPrompt({}), '')
})

test('the stock worker system section follows the assembly model selection', async () => {
  const { sections } = fakeCtx()
  const section = sections.find(item => item.name === 'deepseek-farm:stock-worker')
  assert.ok(section)
  assert.equal(section.text({ modelSelection: OPENCODE }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: ORCACYBER }), '')
})

test('a retryable failure is retried by the provider before switching', async () => {
  const { handlers } = fakeCtx()
  const handler = handlers.get('agent/request-error')
  const agent = fakeAgent(OPENCODE.model, OPENCODE.provider)
  let retried = false
  const downstream = async () => { retried = true; return { kind: 'retry' } }
  const result = await handler(
    { agent, provider: 'opencode-go', failure: { code: 'RATE_LIMIT' }, turn: 1, step: 1, signal: new AbortController().signal },
    downstream,
  )
  assert.deepEqual(result, { kind: 'retry' })
  assert.equal(retried, true)
  assert.deepEqual(agent.selections, [])
})

test('an immediate-fallback code switches from OpenCode Go to OrcaRouter when configured', async () => {
  const previousOrca = process.env.ORCAROUTER_API_KEY
  process.env.ORCAROUTER_API_KEY = 'test-orca-key'
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent(OPENCODE.model, OPENCODE.provider)
    let retried = false
    const result = await handler(
      { agent, provider: 'opencode-go', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => { retried = true; return { kind: 'retry' } },
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.equal(retried, false)
    assert.deepEqual(agent.selections, [
      { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1214' },
    ])
  } finally {
    if (previousOrca === undefined) delete process.env.ORCAROUTER_API_KEY
    else process.env.ORCAROUTER_API_KEY = previousOrca
  }
})

test('stock refusal or ESCALATE escalates to orcarouter/orca/orcacyber-hy4-flash', async () => {
  const previousOrca = process.env.ORCAROUTER_API_KEY
  process.env.ORCAROUTER_API_KEY = 'test-orca-key'
  try {
    const { handlers } = fakeCtx()
    const postStep = handlers.get('agent/post-step')
    const agent = fakeAgent(OPENCODE.model, OPENCODE.provider)
    await postStep(
      { agent, text: 'ESCALATE: requires native anti-tamper symbol analysis' },
      async () => ({ kind: 'continue' }),
    )
    assert.deepEqual(agent.selections, [
      { provider: 'orcarouter', model: 'orca/orcacyber-hy4-flash' },
    ])
  } finally {
    if (previousOrca === undefined) delete process.env.ORCAROUTER_API_KEY
    else process.env.ORCAROUTER_API_KEY = previousOrca
  }
})

test('opencode-go requests receive x-opencode-session and x-opencode-request headers', () => {
  const { handlers } = fakeCtx()
  const headerHook = handlers.get('llm-pi-ai/request-headers')
  assert.ok(headerHook)
  const opencodeHeaders = headerHook(
    { provider: 'opencode-go', model: 'deepseek-v4.1-flash', sessionId: 'ses-123' },
    new Headers(),
    () => new Headers(),
  )
  assert.equal(opencodeHeaders.get('x-opencode-session'), 'ses-123')
  assert.match(opencodeHeaders.get('x-opencode-request'), /^req_/)
  assert.equal(opencodeHeaders.get('x-opencode-client'), 'opencode/2.5.1')

  const orcaHeaders = headerHook(
    { provider: 'orcarouter', model: 'orca/orcacyber-hy4-flash', sessionId: 'ses-123' },
    new Headers(),
    () => new Headers(),
  )
  assert.equal(orcaHeaders.get('x-opencode-session'), null)
})

test('non-retryable failures stay put', async () => {
  const { handlers } = fakeCtx()
  const handler = handlers.get('agent/request-error')
  const agent = fakeAgent()
  const result = await handler(
    { agent, provider: 'orcarouter', failure: { code: 'HTTP_400' }, turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'retry' }),
  )
  assert.deepEqual(result, { kind: 'retry' })
  assert.deepEqual(agent.selections, [])
})

test('non-stock routes stay put', async () => {
  const { handlers } = fakeCtx()
  const handler = handlers.get('agent/request-error')
  const orcacyber = fakeAgent(ORCACYBER.model, ORCACYBER.provider)
  const result = await handler(
    { agent: orcacyber, provider: 'orcarouter', failure: { code: 'RATE_LIMIT' }, turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'retry' }),
  )
  assert.deepEqual(result, { kind: 'retry' })
  assert.equal(orcacyber.selections.length, 0)
})
