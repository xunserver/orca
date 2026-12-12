import type { z } from 'zod'
import type { WorkerStartParams } from '../../../../../../../shared/rpc-contract/orchestration/orchestration-worker-start-params'

import type { StructuredAgentSessionForkSource } from '../../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import type { AgentChatPermissionChoice } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode'

export type WorkerForkSource = StructuredAgentSessionForkSource & {
  workspaceId: string
  permissionMode: AgentChatPermissionChoice
}

export type WorkerStartInput = z.infer<typeof WorkerStartParams> & {
  /** Set internally when `model`/`effort` were defaulted from `--retry-of` or a follow-up, never supplied by callers. */
  inheritedLaunchPreferences?: boolean
  /** Set internally when `worktree` was defaulted from `--retry-of`, never supplied by callers. */
  inheritedWorktree?: boolean
  /** Resolved by the executing host; never accepted from RPC callers. */
  forkSource?: WorkerForkSource
}
