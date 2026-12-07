import assert from 'node:assert/strict'
import { existsSync, mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const projectRoot = resolve(packageRoot, '../..')
const directory = mkdtempSync(join(tmpdir(), 'dsh-farm-review-'))
process.env.DEEPSEEK_FARM_DB = join(directory, 'state.db')
const { apply } = await import('../index.js')
const hasControlPlane = existsSync(join(projectRoot, 'src', 'deepseek_farm'))

function composition() {
  const tools = new Map()
  const handlers = new Map()
  const ctx = {
    on(name, handler) {
      handlers.set(name, handler)
      return () => handlers.delete(name)
    },
    systemPrompt: { section() { return () => {} } },
    tools: {
      register(tool) {
        assert.equal(tools.has(tool.name), false, `duplicate tool ${tool.name}`)
        tools.set(tool.name, tool)
      },
    },
  }
  apply(ctx)
  return { tools, handlers }
}

test('review tool freezes a candidate, requires another session and opens the goal gate', { skip: !hasControlPlane }, async () => {
  const { tools, handlers } = composition()
  const signal = new AbortController().signal
  const farmTask = tools.get('farm_task')
  const review = tools.get('farm_review')

  const task = await farmTask.execute(
    {
      action: 'create',
      requester: 'lead',
      capability: 'protocol',
      prompt: 'Describe the endpoint',
      target: 'spotify',
      idempotency_key: 'review-e2e',
    },
    { signal },
  )
  assert.equal(task.reviewer, 'evidence-auditor')
  assert.equal(task.review_required, 1)
  await farmTask.execute(
    { action: 'claim', task_id: task.id, owner: 'protocol-spec' },
    { signal },
  )

  const pending = await review.execute(
    {
      action: 'request',
      task_id: task.id,
      actor: 'protocol-spec',
      worker_session: 'session-worker',
      output: JSON.stringify({ endpoint: '/v1/me' }),
      evidence_class: 'unknown',
    },
    { signal },
  )
  assert.equal(pending.verdict, 'pending')

  await assert.rejects(
    review.execute(
      {
        action: 'decide',
        review_id: pending.id,
        reviewer_session: 'session-worker',
        verdict: 'pass',
      },
      { signal },
    ),
    /must differ/,
  )

  const passed = await review.execute(
    {
      action: 'decide',
      review_id: pending.id,
      reviewer_session: 'session-auditor',
      verdict: 'pass',
      notes: 'fresh evidence audit',
    },
    { signal },
  )
  assert.equal(passed.verdict, 'pass')

  const completed = await farmTask.execute(
    {
      action: 'complete',
      task_id: task.id,
      actor: 'protocol-spec',
      output: JSON.stringify({ endpoint: '/v1/me' }),
      evidence_class: 'unknown',
      review_id: pending.id,
    },
    { signal },
  )
  assert.equal(completed.status, 'completed')
  const gate = await review.execute({ action: 'gate' }, { signal })
  assert.equal(gate.allowed, true)
})

test('update_goal complete is denied while the board has unreviewed work', { skip: !hasControlPlane }, async () => {
  const { tools, handlers } = composition()
  const signal = new AbortController().signal
  await tools.get('farm_task').execute(
    {
      action: 'create',
      requester: 'lead',
      capability: 'measurement',
      prompt: 'Unreviewed',
      target: 'spotify',
      idempotency_key: 'goal-gate-open',
    },
    { signal },
  )
  const gate = handlers.get('tools/pre-execute')
  assert.ok(gate)
  const decision = await gate(
    { name: 'update_goal', arguments: { action: 'complete' }, signal },
    async () => ({ kind: 'allow' }),
  )
  assert.equal(decision.kind, 'deny')
  assert.match(decision.reason, /not terminal/)
})
