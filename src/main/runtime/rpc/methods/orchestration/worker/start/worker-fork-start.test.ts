import { describe, expect, it } from 'vitest'
import { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'
import { assertWorkerForkPlacement } from './worker-fork-start'
import type { WorkerForkSource } from './worker-start-input'

const sessionId = '12345678-1234-4234-9234-123456789abc'

describe('worker-start fork admission', () => {
  const params = { from: 'term_coord', task: 'task_1', forkFrom: sessionId }

  it('preserves the source and rejects incompatible launch overrides', () => {
    expect(WorkerStartParams.parse(params).forkFrom).toBe(sessionId)
    for (const flag of ['terminal', 'on', 'retryOf', 'model', 'effort']) {
      expect(WorkerStartParams.safeParse({ ...params, [flag]: 'value' }).success).toBe(false)
    }
    expect(WorkerStartParams.safeParse({ ...params, forkFrom: '' }).success).toBe(false)
    expect(WorkerStartParams.safeParse({ ...params, forkFrom: ' ' }).success).toBe(false)
  })

  it('never downgrades a requested fork to a fresh terminal or different worktree', () => {
    const source: WorkerForkSource = {
      sessionId,
      throughItemId: 'item_1',
      workspaceId: 'workspace_1',
      permissionMode: 'ask'
    }
    expect(() => assertWorkerForkPlacement(source, 'workspace_1', 'structured')).not.toThrow()
    expect(() => assertWorkerForkPlacement(source, 'workspace_2', 'structured')).toThrow()
    expect(() => assertWorkerForkPlacement(source, 'workspace_1', 'terminal')).toThrow()
    expect(() => assertWorkerForkPlacement(undefined, 'workspace_2', 'terminal')).not.toThrow()
  })
})
