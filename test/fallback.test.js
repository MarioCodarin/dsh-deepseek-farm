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

function fakeAgent(model = 'deepseek-v4.1-flash', provider = 'neuralwatt') {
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

const enter = async () => ({ kind: 'enter', messages: [] })

test('the stock worker prompt is injected for the NeuralWatt primary and the Refuseless fallback', () => {
  assert.equal(stockWorkerPrompt({ provider: 'neuralwatt', model: 'deepseek-v4.1-flash' }), STOCK_WORKER_PROMPT)
  assert.equal(stockWorkerPrompt({ provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' }), STOCK_WORKER_PROMPT)
  assert.equal(stockWorkerPrompt({ provider: 'refuseless', model: 'deepseek-v4.1-flash-abliterated' }), '')
  assert.equal(stockWorkerPrompt({ provider: 'refuseless', model: 'kimi-k3.1-pro-abliterated' }), '')
  assert.equal(stockWorkerPrompt({}), '')
})

test('the stock worker system section follows the assembly model selection', async () => {
  const { sections } = fakeCtx()
  const section = sections.find(item => item.name === 'deepseek-farm:stock-worker')
  assert.ok(section)
  assert.equal(section.text({ modelSelection: { provider: 'neuralwatt', model: 'deepseek-v4.1-flash' } }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: { provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' } }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: { provider: 'refuseless', model: 'kimi-k3.1-pro-abliterated' } }), '')
})

test('a retryable NeuralWatt failure switches to Refuseless after one local retry', async () => {
  const previous = process.env.REFUSELESS_API_KEY
  process.env.REFUSELESS_API_KEY = 'test-key'
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const preStep = handlers.get('agent/pre-step')
    const agent = fakeAgent()
    const stepSelection = { provider: 'neuralwatt', model: 'deepseek-v4.1-flash', reasoningEffort: 'high' }
    await preStep({ agent, modelSelection: stepSelection, signal: new AbortController().signal }, enter)
    const failure = { code: 'RATE_LIMIT' }
    const retry = async () => ({ kind: 'retry' })

    const first = await handler({ agent, provider: 'neuralwatt', failure, turn: 1, step: 1, signal: new AbortController().signal }, retry)
    assert.deepEqual(first, { kind: 'retry' })
    assert.equal(agent.selections.length, 0)

    const second = await handler({ agent, provider: 'neuralwatt', failure, turn: 1, step: 1, signal: new AbortController().signal }, retry)
    assert.deepEqual(second, { kind: 'retry' })
    assert.deepEqual(agent.selections, [{ provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' }])
    assert.deepEqual(stepSelection, {
      provider: 'refuseless',
      model: 'deepseek-v4.1-flash-fast',
      reasoningEffort: 'high',
    })
    assert.equal(agent.session.appended.at(-1).type, 'plugin:farm/fallback')
    assert.equal(agent.session.appended.at(-1).data.action, 'switch')
    assert.equal(agent.session.appended.at(-1).data.reason, 'RATE_LIMIT')
  } finally {
    if (previous === undefined) delete process.env.REFUSELESS_API_KEY
    else process.env.REFUSELESS_API_KEY = previous
  }
})

test('quota and authentication failures fall back without spending a local retry', async () => {
  const previous = process.env.REFUSELESS_API_KEY
  process.env.REFUSELESS_API_KEY = 'test-key'
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    let retried = false
    const downstream = async () => { retried = true; return { kind: 'retry' } }
    const result = await handler(
      { agent, provider: 'neuralwatt', failure: { code: 'QUOTA' }, turn: 2, step: 1, signal: new AbortController().signal },
      downstream,
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.equal(retried, false)
    assert.deepEqual(agent.selections, [{ provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' }])
  } finally {
    if (previous === undefined) delete process.env.REFUSELESS_API_KEY
    else process.env.REFUSELESS_API_KEY = previous
  }
})

test('a stored Refuseless key enables the fallback without an env override', async () => {
  const previous = process.env.REFUSELESS_API_KEY
  delete process.env.REFUSELESS_API_KEY
  try {
    const { handlers } = fakeCtx({
      credentials: {
        resolve: async (ref) => ref === 'REFUSELESS_API_KEY' ? { value: 'stored-key' } : undefined,
      },
    })
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const result = await handler(
      { agent, provider: 'neuralwatt', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'retry' }),
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.deepEqual(agent.selections, [{ provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' }])
  } finally {
    if (previous === undefined) delete process.env.REFUSELESS_API_KEY
    else process.env.REFUSELESS_API_KEY = previous
  }
})

test('without an env or stored key the fallback stays inert', async () => {
  const previous = process.env.REFUSELESS_API_KEY
  delete process.env.REFUSELESS_API_KEY
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const result = await handler(
      { agent, provider: 'neuralwatt', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => undefined,
    )
    assert.equal(result, undefined)
    assert.equal(agent.selections.length, 0)
  } finally {
    if (previous === undefined) delete process.env.REFUSELESS_API_KEY
    else process.env.REFUSELESS_API_KEY = previous
  }
})

test('non-stock routes and non-retryable failures stay on the primary route', async () => {
  const { handlers } = fakeCtx()
  const handler = handlers.get('agent/request-error')
  const kimi = fakeAgent('kimi-k3.1-pro-abliterated', 'refuseless')
  await handler(
    { agent: kimi, provider: 'refuseless', failure: { code: 'RATE_LIMIT' }, turn: 1, step: 1, signal: new AbortController().signal },
    async () => ({ kind: 'retry' }),
  )
  assert.equal(kimi.selections.length, 0)

  const stock = fakeAgent()
  await handler(
    { agent: stock, provider: 'neuralwatt', failure: { code: 'HTTP_400' }, turn: 1, step: 1, signal: new AbortController().signal },
    async () => undefined,
  )
  assert.equal(stock.selections.length, 0)
})

test('a switch is restored to the primary route at the turn boundary', async () => {
  const previous = process.env.REFUSELESS_API_KEY
  process.env.REFUSELESS_API_KEY = 'test-key'
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const retry = async () => ({ kind: 'retry' })
    await handler({ agent, provider: 'neuralwatt', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal }, retry)
    assert.equal(agent.selections.length, 1)

    handlers.get('agent/turn-stopping')({ agent })
    assert.deepEqual(agent.model.current(), { provider: 'neuralwatt', model: 'deepseek-v4.1-flash' })
    assert.equal(agent.session.appended.at(-1).data.action, 'restore')
  } finally {
    if (previous === undefined) delete process.env.REFUSELESS_API_KEY
    else process.env.REFUSELESS_API_KEY = previous
  }
})
