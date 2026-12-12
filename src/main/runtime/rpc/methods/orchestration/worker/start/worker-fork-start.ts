import { randomUUID } from 'node:crypto'
import type { RpcContext } from '../../../../core'
import type { WorkerStartInput, WorkerForkSource } from './worker-start-input'
import type { CoordinatorChatPermission } from './worker-chat-permission'
import { OrchestrationError } from '../../../../../orchestration/orchestration-error'
import { getStructuredAgentSessionHost } from '../../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { admitStructuredAgentSessionFork } from '../../../../../../native-chat/agent-session-wire/acquisition/structured-agent-session-fork-source'
import { startingDispatchCreator } from '../../runs/dispatch-creator'
import { chatPersonOf } from '../../../../../../bots/team-share/chat-tab-person'
import { readBotConversationActsFor } from '../../../../../../bots/bot-conversation-acts-for'
import { createChatOrcaSessionIdResolver } from '../../../../../orchestration/addressing/session-lineage/canonical-orca-session-id'
import { isOrcaSessionId, parseOrcaSessionAddress } from '../../../../../../../shared/agent-session/identity/orca-session-address'
import { isRootAgentJournalItem } from '../../../../../../../shared/agent-session/journal/agent-session-journal-producer'
import { agentSessionCurrentContextRows, agentSessionContextFloorSequence } from '../../../../../../../shared/agent-session/conversation-context/agent-session-context-clear'
import { agentChatPermissionModes, savedChatPermissionMode } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-support'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../../../shared/execution-host/execution-host'
import { mintAgentSessionOperationId } from '../../../../../orchestration/mailbox/structured-pointer/structured-pointer-operation-id'

function refuse(message: string): never {
  throw new OrchestrationError('invalid_argument', message, { effectsApplied: false })
}

/** Resolve the exact completed checkpoint before worker-start creates any orchestration resources. */
export async function prepareWorkerForkStart(
  params: WorkerStartInput,
  ctx: Pick<RpcContext, 'runtime' | 'orchestrationCaller' | 'callerScope'>,
  parentPermission: CoordinatorChatPermission | undefined
): Promise<WorkerStartInput> {
  if (!params.forkFrom) {
    return params
  }
  if (params.terminal || params.on || params.retryOf || params.model || params.effort) {
    refuse('--fork-from cannot combine with --terminal, --on, --retry-of, --model or --effort.')
  }
  if (params.worktree === 'new-child' || params.worktree === 'new-top-level') {
    refuse('--fork-from currently requires the source worktree; cross-worktree native forking is not available.')
  }
  const { runtime, orchestrationCaller, callerScope } = ctx
  if (orchestrationCaller?.kind === 'peer' || (callerScope && callerScope.kind !== 'owner')) {
    refuse('--fork-from is currently available to the local owner only.')
  }
  const creator = startingDispatchCreator(runtime, params.from, orchestrationCaller, callerScope)
  if (
    creator.starter !== 'owner' ||
    (creator.kind !== 'system' && creator.turnSource === 'connector')
  ) {
    refuse('--fork-from requires an owner-controlled coordinator.')
  }
  const sessionId = parseOrcaSessionAddress(params.forkFrom) ?? params.forkFrom
  if (!isOrcaSessionId(sessionId)) {
    refuse('--fork-from requires an Orca chat session ID, not a provider session ID or terminal handle.')
  }
  await runtime.ensureStructuredAgentSessionHost()
  const host = getStructuredAgentSessionHost()
  const record = host?.deps.store.getRecord(sessionId)
  if (!host || !record || chatPersonOf(runtime, runtime.bots.list(), sessionId).starter !== 'owner') {
    refuse('The source chat is not available to this coordinator.')
  }
  const sourceOwner = readBotConversationActsFor(
    runtime,
    createChatOrcaSessionIdResolver()(sessionId)
  )
  if (sourceOwner?.listHolder && sourceOwner.listHolder !== 'owner') {
    refuse('The source chat is not available to this coordinator.')
  }
  const agent = record.provider
  if (agent !== 'claude' && agent !== 'codex') {
    refuse('--fork-from currently supports native Claude and Codex chat sessions.')
  }
  if (params.agent && params.agent !== agent) {
    refuse('--agent must match the source chat when using --fork-from.')
  }
  if (
    record.location.executionHostId !== LOCAL_EXECUTION_HOST_ID ||
    record.location.wslDistro !== null ||
    record.location.workspaceKind !== 'git-worktree'
  ) {
    refuse('--fork-from currently requires a local native git worktree.')
  }
  const support = agentChatPermissionModes(agent)
  const permissionMode =
    support &&
    savedChatPermissionMode(
      support,
      record.permissionMode ?? record.options?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
    )
  if (
    !permissionMode ||
    (permissionMode !== 'ask' &&
      (parentPermission?.agent !== agent || parentPermission.mode !== permissionMode))
  ) {
    refuse('The source chat permission mode exceeds or differs from the coordinator permission mode.')
  }
  const reads = await host.journalReads(sessionId)
  if (
    (await reads.newestTurn())?.state !== 'completed' ||
    (await reads.pendingSubmissions()).length > 0
  ) {
    refuse('Finish the source chat response before starting a forked worker.')
  }
  const { snapshot } = await reads.operationWindow({
    latestTurns: 1,
    turnShape: true,
    withoutToolOutput: true
  })
  const floor = await reads.contextFloor()
  const { items } = agentSessionCurrentContextRows(
    snapshot.items,
    snapshot.submissions,
    agentSessionContextFloorSequence(floor ?? undefined, snapshot.cursor.epoch)
  )
  const selected = items.findLast(
    (item) =>
      isRootAgentJournalItem(item) && item.body.kind === 'message' && item.body.role === 'assistant'
  )
  if (!selected) {
    refuse('The source chat has no completed response in its current context.')
  }
  const admitted = await admitStructuredAgentSessionFork({
    host,
    sessionId,
    throughItemId: selected.itemId,
    agent,
    location: record.location,
    envelope: {
      sessionId: randomUUID(),
      clientOperationId: mintAgentSessionOperationId(Date.now()),
      expectedRuntimeFence: null,
      payloadFingerprint: ''
    }
  })
  if (
    !admitted.selected.latest ||
    !admitted.selected.checkpoint.settled ||
    admitted.proof.capability === 'portable'
  ) {
    refuse('The source chat does not have a settled native fork checkpoint.')
  }
  return {
    ...params,
    agent,
    worktree: params.worktree ?? `id:${record.location.workspaceId}`,
    forkSource: {
      sessionId,
      throughItemId: selected.itemId,
      workspaceId: record.location.workspaceId,
      permissionMode
    }
  }
}

export function assertWorkerForkPlacement(
  source: WorkerForkSource | undefined,
  worktreeId: string | undefined,
  mode: 'structured' | 'terminal'
): void {
  if (!source) {
    return
  }
  if (source.workspaceId !== worktreeId || mode !== 'structured') {
    refuse('--fork-from requires a native structured chat in the source worktree; refusing a fresh worker.')
  }
}
