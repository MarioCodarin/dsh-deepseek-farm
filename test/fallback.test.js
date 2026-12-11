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
const ORCACYBER = { provider: 'orcarouter', model: 'orca/orcacyber-flash-1.0' }

test('only the OrcaRouter stock route gets the worker prompt', () => {
  assert.equal(stockWorkerPrompt(ORCA), STOCK_WORKER_PROMPT)
  // OrcaCyber routes are refusal-free cyber post-trains; they answer detection prompts
  // without the stock-worker frame, and the removed providers are no longer stock routes.
  assert.equal(stockWorkerPrompt(ORCACYBER), '')
  assert.equal(stockWorkerPrompt({}), '')
})

test('the stock worker system section follows the assembly model selection', async () => {
  const { sections } = fakeCtx()
  const section = sections.find(item => item.name === 'deepseek-farm:stock-worker')
  assert.ok(section)
  assert.equal(section.text({ modelSelection: ORCA }), STOCK_WORKER_PROMPT)
  assert.equal(section.text({ modelSelection: ORCACYBER }), '')
})

test('a retryable failure is retried by the provider, not a cross-provider switch', async () => {
  const { handlers } = fakeCtx()
  const handler = handlers.get('agent/request-error')
  const agent = fakeAgent()
  let retried = false
  const downstream = async () => { retried = true; return { kind: 'retry' } }
  const result = await handler(
    { agent, provider: 'orcarouter', failure: { code: 'RATE_LIMIT' }, turn: 1, step: 1, signal: new AbortController().signal },
    downstream,
  )
  assert.deepEqual(result, { kind: 'retry' })
  assert.equal(retried, true)
  // OrcaRouter is the sole provider: the chain has one route, so there is no second route
  // to switch to and the selection never changes.
  assert.deepEqual(agent.selections, [])
})

test('an immediate-fallback code ends the turn without a switch', async () => {
  const { handlers } = fakeCtx()
  const handler = handlers.get('agent/request-error')
  const agent = fakeAgent()
  let retried = false
  const result = await handler(
    { agent, provider: 'orcarouter', failure: { code: 'QUOTA' }, turn: 1, step: 1, signal: new AbortController().signal },
    async () => { retried = true; return { kind: 'retry' } },
  )
  // QUOTA skips the provider retry, and with no second route the turn ends (the farm stalls
  // rather than failing over, per the operator directive).
  assert.equal(result, undefined)
  assert.equal(retried, false)
  assert.deepEqual(agent.selections, [])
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
