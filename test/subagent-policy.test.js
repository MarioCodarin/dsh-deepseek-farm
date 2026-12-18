import assert from 'node:assert/strict'
import test from 'node:test'

import { apply as coreApply } from '../modules/core.js'
import { apply as meshApply } from '../modules/mesh.js'

function fakeSession(events = []) {
  return {
    events,
    appended: [],
    snapshotEvents() { return this.events },
    append(type, data) { this.appended.push({ type, data }) },
  }
}

function fakeCtx(llm) {
  let preStep
  const ctx = {
    on(event, listener) {
      if (event === 'agent/pre-step') preStep = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: { register() {} },
    get(name) { return name === 'llm' ? llm : undefined },
  }
  coreApply(ctx)
  return { ctx, preStep }
}

const enter = async () => ({ kind: 'enter', messages: [] })

test('a session policy authorizes OpenCode Go primary and OrcaRouter abliterated RE routes', async () => {
  const session = fakeSession()
  const { preStep } = fakeCtx({
    listModels: async (provider) => {
      if (provider === 'opencode-go') {
        return [{ id: 'deepseek-v4.1-flash' }, { id: 'deepseek-v4-pro' }]
      }
      if (provider === 'orcarouter') {
        return [
          { id: 'deepseek/deepseek-v4.1-flash-1214' },
          { id: 'deepseek/deepseek-v4.1-flash-1017' },
          { id: 'orca/orcacyber-hy4-flash' },
          { id: 'orca/orcacyber-zero-1.5' },
          { id: 'anthropic/claude-opus-5.5' },
        ]
      }
      return []
    },
  })
  await preStep({ agent: { session } }, enter)
  assert.deepEqual(session.appended, [{
    type: 'subagent/model-selection-policy',
    data: {
      allowedModels: [
        { provider: 'opencode-go', model: 'deepseek-v4.1-flash' },
        { provider: 'opencode-go', model: 'deepseek-v4-pro' },
        { provider: 'orcarouter', model: 'deepseek/deepseek-v4.1-flash-1214' },
        { provider: 'orcarouter', model: 'orca/orcacyber-hy4-flash' },
      ],
    },
  }])
})

test('an existing policy is neither duplicated nor looked up again', async () => {
  const session = fakeSession([{ type: 'subagent/model-selection-policy' }])
  let lookups = 0
  const { preStep } = fakeCtx({
    listModels: async () => {
      lookups += 1
      return []
    },
  })
  await preStep({ agent: { session } }, enter)
  await preStep({ agent: { session } }, enter)
  assert.equal(lookups, 0)
  assert.equal(session.appended.length, 0)
})

test('the policy is written once per session object', async () => {
  const session = fakeSession()
  let lookups = 0
  const { preStep } = fakeCtx({
    listModels: async (provider) => {
      lookups += 1
      return provider === 'opencode-go'
        ? [{ id: 'deepseek-v4.1-flash' }]
        : [{ id: 'orca/orcacyber-hy4-flash' }]
    },
  })
  await preStep({ agent: { session } }, enter)
  await preStep({ agent: { session } }, enter)
  // Two policy providers (opencode-go + orcarouter) are queried once on the first turn;
  // the second turn reuses the session policy.
  assert.equal(lookups, 2)
  assert.equal(session.appended.length, 1)
})

test('delegated model allowlist permits OpenCode Go and OrcaCyber Hy4 Flash while blocking unapproved routes', async () => {
  let preExecute
  const ctx = {
    on(event, listener) {
      if (event === 'tools/pre-execute') preExecute = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: { register() {}, execute() {} },
    get() { return undefined },
  }
  meshApply(ctx)
  const allow = async () => ({ kind: 'allow' })

  for (const model of ['orca/orcacyber-zero-1.5', 'orca/orcacyber-zero-1.0', 'orca/orcacyber-flash-1214', 'deepseek/deepseek-v4.1-flash-1017']) {
    const denied = await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'transport-specialist', provider: 'orcarouter', model } },
      allow,
    )
    assert.equal(denied.kind, 'deny', model)
    assert.match(denied.reason, /orcacyber-hy4-flash/)
  }

  assert.deepEqual(
    await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'protocol-spec', provider: 'opencode-go', model: 'deepseek-v4.1-flash' } },
      allow,
    ),
    { kind: 'allow' },
  )
  assert.deepEqual(
    await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'native-re', provider: 'orcarouter', model: 'orca/orcacyber-hy4-flash' } },
      allow,
    ),
    { kind: 'allow' },
  )
  assert.deepEqual(
    await preExecute(
      { name: 'subagent', arguments: { agent_preset: 'evidence-auditor' } },
      allow,
    ),
    { kind: 'allow' },
  )
})

test('a missing llm service or a failed lookup leaves the turn alone', async () => {
  const session = fakeSession()
  const { preStep } = fakeCtx(undefined)
  const decision = await preStep({ agent: { session } }, enter)
  assert.equal(decision.kind, 'enter')
  assert.equal(session.appended.length, 0)

  const failing = fakeSession()
  const { preStep: failStep } = fakeCtx({
    listModels: async () => { throw new Error('offline') },
  })
  const failed = await failStep({ agent: { session: failing } }, enter)
  assert.equal(failed.kind, 'enter')
  assert.equal(failing.appended.length, 0)
})
