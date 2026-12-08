import assert from 'node:assert/strict'
import test from 'node:test'

import { apply } from '../modules/mesh.js'
import { needsDescriptionRepair, withDescription } from '../lib/subagent-repair.js'

const failure = (message = 'invalid arguments: missing required property "description"', info = { code: 'INVALID_ARGS' }) => ({
  isError: true,
  error: { message, ...(info === undefined ? {} : { info }) },
  content: [{ type: 'text', text: `Error: ${message}` }],
})

test('only an untouched object subagent call missing its description is repaired', () => {
  const exec = { name: 'subagent', arguments: { prompt: 'Audit telemetry', agent_preset: 'population-modeler' } }
  assert.equal(needsDescriptionRepair(exec, failure()), true)
  assert.equal(needsDescriptionRepair(exec, failure('invalid arguments: missing required property "description_extra"')), false)
  assert.equal(needsDescriptionRepair(exec, failure('another schema error')), false)
  assert.equal(needsDescriptionRepair(exec, failure(undefined, { code: 'UNKNOWN_TOOL' })), false)
  assert.equal(needsDescriptionRepair({ ...exec, arguments: { ...exec.arguments, description: 'x' } }, failure()), false)
  assert.equal(needsDescriptionRepair({ ...exec, arguments: 'prompt' }, failure()), false)
  assert.equal(needsDescriptionRepair({ ...exec, name: 'farm_task' }, failure()), false)
})

test('the derived description is a short display label and never overwrites one', () => {
  const args = { prompt: 'Audit the playback telemetry pipeline for divergences', agent_preset: 'playback-validator' }
  assert.equal(withDescription(args).description, 'Audit the playback telemetry pipeline')
  assert.equal(withDescription({ ...args, description: 'Custom' }).description, 'Custom')
  assert.equal(withDescription({ prompt: 'Audit telemetry', agent_preset: 'lead' }).description, 'Delegate to lead')
  assert.equal(withDescription({ agent_preset: 'lead' }).description, 'Delegate to lead')
  assert.equal(withDescription({}).description, 'Delegate to specialist')
})

test('the mesh execute wrapper retries the call, merges contexts and keeps the repair id distinct', async () => {
  let execute
  const calls = []
  const originalContext = { id: 'c-original', role: 'user', source: { kind: 'context' }, content: [] }
  const outcomeContext = { id: 'c-outcome', role: 'user', source: { kind: 'context' }, content: [] }
  const batchContext = { id: 'c-batch', role: 'user', source: { kind: 'context' }, content: [] }
  const ctx = {
    on(event, listener) {
      if (event === 'tools/execute') execute = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: {
      register() {},
      async execute(input) {
        calls.push(input)
        return {
          results: [{
            callId: input.calls[0].id,
            result: {
              isError: false,
              value: { kind: 'activation', name: 'agent-1' },
              content: [],
              additionalContexts: [outcomeContext],
            },
          }],
          additionalContexts: [batchContext],
          concluded: false,
        }
      },
    },
  }
  apply(ctx)
  const args = { prompt: 'Audit the telemetry', agent_preset: 'population-modeler' }
  const result = await execute(
    { callId: 'call-1', name: 'subagent', arguments: args, signal: new AbortController().signal },
    async () => ({
      isError: true,
      error: { message: 'invalid arguments: missing required property "description"', info: { code: 'INVALID_ARGS' } },
      content: [],
      additionalContexts: [originalContext],
    }),
  )
  assert.equal(result.isError, false)
  assert.deepEqual(result.value, { kind: 'activation', name: 'agent-1' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].calls[0].id, 'call-1:repair')
  assert.equal(JSON.parse(calls[0].calls[0].arguments).description, 'Audit the telemetry')
  assert.deepEqual(result.additionalContexts, [originalContext, outcomeContext, batchContext])
})

test('a retry failure returns the original schema error and abort skips the retry', async () => {
  let execute
  const ctx = {
    on(event, listener) {
      if (event === 'tools/execute') execute = listener
    },
    systemPrompt: { section() { return () => {} } },
    tools: {
      register() {},
      async execute() { throw new Error('retry failed') },
    },
  }
  apply(ctx)
  const args = { prompt: 'Audit the telemetry', agent_preset: 'population-modeler' }
  const original = {
    isError: true,
    error: { message: 'invalid arguments: missing required property "description"', info: { code: 'INVALID_ARGS' } },
    content: [],
  }
  const result = await execute(
    { callId: 'call-1', name: 'subagent', arguments: args, signal: new AbortController().signal },
    async () => original,
  )
  assert.equal(result, original)
  const aborted = new AbortController()
  aborted.abort()
  assert.equal(await execute(
    { callId: 'call-2', name: 'subagent', arguments: args, signal: aborted.signal },
    async () => original,
  ), original)
})
