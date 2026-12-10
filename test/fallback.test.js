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

const enter = async () => ({ kind: 'enter', messages: [] })
const ORCA = { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1017' }
const NEURAL = { provider: 'neuralwatt', model: 'deepseek-v4.1-flash' }
const REFUSELESS = { provider: 'refuseless', model: 'deepseek-v4.1-flash-fast' }

function withEnv(key, value) {
  const previous = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  return () => {
    if (previous === undefined) delete process.env[key]
    else process.env[key] = previous
  }
}

test('all three stock routes get the worker prompt', () => {
  assert.equal(stockWorkerPrompt(ORCA), STOCK_WORKER_PROMPT)
  assert.equal(stockWorkerPrompt(NEURAL), STOCK_WORKER_PROMPT)
  assert.equal(stockWorkerPrompt(REFUSELESS), STOCK_WORKER_PROMPT)
  assert.equal(stockWorkerPrompt({ provider: 'refuseless', model: 'deepseek-v4.1-flash-abliterated' }), '')
  assert.equal(stockWorkerPrompt({ provider: 'refuseless', model: 'kimi-k3.1-pro-abliterated' }), '')
  assert.equal(stockWorkerPrompt({}), '')
})

test('the stock worker system section follows the assembly model selection', async () => {
  const { sections } = fakeCtx()
  const section = sections.find(item => item.name === 'deepseek-farm:stock-worker')
  assert.ok(section)
  assert.equal(section.text({ modelSelection: ORCA }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: NEURAL }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: REFUSELESS }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: { provider: 'refuseless', model: 'kimi-k3.1-pro-abliterated' } }), '')
})

test('a retryable OrcaRouter failure switches to NeuralWatt after one local retry', async () => {
  const restoreNeural = withEnv('NEURALWATT_API_KEY', 'neural-key')
  const restoreRefuseless = withEnv('REFUSELESS_API_KEY', 'refuseless-key')
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const preStep = handlers.get('agent/pre-step')
    const agent = fakeAgent()
    const stepSelection = { ...ORCA, reasoningEffort: 'high' }
    await preStep({ agent, modelSelection: stepSelection, signal: new AbortController().signal }, enter)
    const failure = { code: 'RATE_LIMIT' }
    const retry = async () => ({ kind: 'retry' })

    const first = await handler({ agent, provider: 'orcarouter', failure, turn: 1, step: 1, signal: new AbortController().signal }, retry)
    assert.deepEqual(first, { kind: 'retry' })
    assert.equal(agent.selections.length, 0)

    const second = await handler({ agent, provider: 'orcarouter', failure, turn: 1, step: 1, signal: new AbortController().signal }, retry)
    assert.deepEqual(second, { kind: 'retry' })
    assert.deepEqual(agent.selections, [{ ...NEURAL }])
    assert.deepEqual(stepSelection, { ...NEURAL, reasoningEffort: 'high' })
    assert.equal(agent.session.appended.at(-1).data.action, 'switch')
    assert.equal(agent.session.appended.at(-1).data.reason, 'RATE_LIMIT')
  } finally {
    restoreNeural()
    restoreRefuseless()
  }
})

test('quota and authentication failures fall back immediately', async () => {
  const restoreNeural = withEnv('NEURALWATT_API_KEY', 'neural-key')
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    let retried = false
    const downstream = async () => { retried = true; return { kind: 'retry' } }
    const result = await handler(
      { agent, provider: 'orcarouter', failure: { code: 'QUOTA' }, turn: 2, step: 1, signal: new AbortController().signal },
      downstream,
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.equal(retried, false)
    assert.deepEqual(agent.selections, [{ ...NEURAL }])
  } finally {
    restoreNeural()
  }
})

test('a NeuralWatt failure falls back to Refuseless', async () => {
  const restoreRefuseless = withEnv('REFUSELESS_API_KEY', 'refuseless-key')
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent(NEURAL.model, NEURAL.provider)
    const result = await handler(
      { agent, provider: 'neuralwatt', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'retry' }),
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.deepEqual(agent.selections, [{ ...REFUSELESS }])
  } finally {
    restoreRefuseless()
  }
})

test('a missing NeuralWatt key skips to Refuseless', async () => {
  const restoreNeural = withEnv('NEURALWATT_API_KEY', undefined)
  const restoreRefuseless = withEnv('REFUSELESS_API_KEY', 'refuseless-key')
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const result = await handler(
      { agent, provider: 'orcarouter', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'retry' }),
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.deepEqual(agent.selections, [{ ...REFUSELESS }])
  } finally {
    restoreNeural()
    restoreRefuseless()
  }
})

test('a Refuseless failure is the end of the chain', async () => {
  const restoreRefuseless = withEnv('REFUSELESS_API_KEY', 'refuseless-key')
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent(REFUSELESS.model, REFUSELESS.provider)
    const result = await handler(
      { agent, provider: 'refuseless', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => undefined,
    )
    assert.equal(result, undefined)
    assert.equal(agent.selections.length, 0)
  } finally {
    restoreRefuseless()
  }
})

test('a stored fallback key enables the chain without an env override', async () => {
  const restoreNeural = withEnv('NEURALWATT_API_KEY', undefined)
  try {
    const { handlers } = fakeCtx({
      credentials: {
        resolve: async (ref) => ref === 'NEURALWATT_API_KEY' ? { value: 'stored-key' } : undefined,
      },
    })
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const result = await handler(
      { agent, provider: 'orcarouter', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => ({ kind: 'retry' }),
    )
    assert.deepEqual(result, { kind: 'retry' })
    assert.deepEqual(agent.selections, [{ ...NEURAL }])
  } finally {
    restoreNeural()
  }
})

test('without any fallback key the chain stays inert', async () => {
  const restoreNeural = withEnv('NEURALWATT_API_KEY', undefined)
  const restoreRefuseless = withEnv('REFUSELESS_API_KEY', undefined)
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const result = await handler(
      { agent, provider: 'orcarouter', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
      async () => undefined,
    )
    assert.equal(result, undefined)
    assert.equal(agent.selections.length, 0)
  } finally {
    restoreNeural()
    restoreRefuseless()
  }
})

test('non-stock routes and non-retryable failures stay put', async () => {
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
    { agent: stock, provider: 'orcarouter', failure: { code: 'HTTP_400' }, turn: 1, step: 1, signal: new AbortController().signal },
    async () => undefined,
  )
  assert.equal(stock.selections.length, 0)
})

test('a switch is restored to the primary route at the turn boundary', async () => {
  const restoreNeural = withEnv('NEURALWATT_API_KEY', 'neural-key')
  try {
    const { handlers } = fakeCtx()
    const handler = handlers.get('agent/request-error')
    const agent = fakeAgent()
    const retry = async () => ({ kind: 'retry' })
    await handler({ agent, provider: 'orcarouter', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal }, retry)
    assert.equal(agent.selections.length, 1)

    handlers.get('agent/turn-stopping')({ agent })
    assert.deepEqual(agent.model.current(), { ...ORCA })
    assert.equal(agent.session.appended.at(-1).data.action, 'restore')
  } finally {
    restoreNeural()
  }
})
