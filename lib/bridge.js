/**
 * Shared bridge from Harness tools to the `farmctl` CLI.
 *
 * Every farm module is a thin adapter: it validates a tool call, marshals argv, and parses
 * JSON. All durable logic lives in the Python CLI and store, so a module can be added,
 * removed or reloaded without touching state.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const moduleDir = dirname(fileURLToPath(import.meta.url))
export const packageDir = resolve(moduleDir, '..')
export const projectRoot = resolve(packageDir, '../..')

export const python = existsSync(join(projectRoot, '.venv/bin/python'))
  ? join(projectRoot, '.venv/bin/python')
  : process.env.DEEPSEEK_FARM_PYTHON || 'python3'

export const dbPath = process.env.DEEPSEEK_FARM_DB || join(projectRoot, '.farm-state/state.db')

const maxOutput = 8 * 1024 * 1024

export const runFarm = (args, signal) => {
  const env = {
    ...process.env,
    PYTHONPATH: join(projectRoot, 'src'),
    PYTHONUNBUFFERED: '1',
  }
  // The operator secret must never reach the agent's tool subprocess; authoritative
  // evidence and promotion are sealed by the operator's own CLI invocation.
  delete env.DEEPSEEK_FARM_OPERATOR_TOKEN
  return new Promise((resolvePromise, reject) => {
    execFile(
      python,
      ['-m', 'deepseek_farm.cli', '--root', projectRoot, '--db', dbPath, ...args],
      {
        cwd: projectRoot,
        env,
        encoding: 'utf8',
        maxBuffer: maxOutput,
        timeout: 900000,
        signal,
      },
      (error, stdout, stderr) => {
        let parsed
        if (stdout.trim()) {
          try {
            parsed = JSON.parse(stdout)
          } catch {
            // A crash before the CLI's JSON error handler is still surfaced below.
          }
        }
        if (error) {
          const detail =
            (parsed && (parsed.error || parsed.code)) ||
            stderr.trim() ||
            error.message ||
            'farm command failed'
          reject(new Error(String(detail)))
          return
        }
        if (parsed === undefined) {
          reject(new Error(`farm command returned non-JSON output: ${stdout.slice(0, 500)}`))
          return
        }
        resolvePromise(parsed)
      },
    )
  })
}

export function jsonRender(value) {
  return [{ type: 'text', text: JSON.stringify(value, null, 2) }]
}

export const objectOutput = {
  schema: { type: 'object', additionalProperties: true },
  render: (_args, value) => jsonRender(value),
}
