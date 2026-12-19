import type {
  ChatMessage,
  ChatProfile,
  ChatSnapshot,
  ConversationArtifact,
  ConversationRun,
  ConversationRunSummary,
  JsonValue,
  RuntimeApproval,
} from '@hi-harness/contracts';
import type { MobileMessageKey } from '../../i18n/locale';

export type ActiveChatTarget =
  | { kind: 'main' }
  | { kind: 'goal'; goalId: string; title?: string }
  | { kind: 'conversation'; conversationId: string; title?: string };

export function snapshotMatchesTarget(target: ActiveChatTarget, snapshot: ChatSnapshot): boolean {
  if (target.kind === 'conversation') return snapshot.conversationId === target.conversationId;
  if (target.kind === 'goal')
    return snapshot.purpose === 'goal' && snapshot.goalId === target.goalId;
  return (snapshot.purpose ?? 'main') === 'main' && !snapshot.goalId;
}

export type ChatTranslator = (key: MobileMessageKey, params?: Record<string, string>) => string;

export interface DerivedRunStep {
  readonly id: string;
  readonly title: string;
  readonly status: 'done' | 'running' | 'failed';
  readonly time?: string | undefined;
  readonly detail?: string | undefined;
  readonly output?: string | undefined;
}

export interface FormattedApproval {
  readonly id: string;
  readonly kind: RuntimeApproval['kind'];
  readonly title: string;
  /** Primary action object (command, file list, path, or tool name) shown prominently on card. */
  readonly primaryText: string;
  readonly isMonospace: boolean;
  /** Optional rationale shown as secondary context below primaryText. */
  readonly reason?: string | undefined;
  /** Alias for primaryText for callers expecting a single summary string. */
  readonly summary: string;
  readonly targetPath?: string | undefined;
  readonly command?: string | undefined;
  readonly files?: readonly string[] | undefined;
  readonly rawDetails: string;
  readonly canAllowAlways: boolean;
}

export interface HistoryPageCursor {
  readonly paged: true;
  readonly source?: 'conversation' | 'native';
  readonly beforeSeq?: number;
  readonly beforeMessageId?: string;
  readonly nativeCursor?: string;
}

/**
 * Derive currently pending RuntimeApproval items for the active run from ChatSnapshot.events,
 * matching Desktop's exact protocol semantics.
 */
export function derivePendingApprovals(chat: ChatSnapshot | null | undefined): RuntimeApproval[] {
  const pending = new Map<string, RuntimeApproval>();
  if (chat?.status === 'awaiting_approval') {
    for (const { runId, event } of chat.events) {
      if (runId !== chat.runId) continue;
      if (event.type === 'approval_required') pending.set(event.approvalRef, event.request);
      if (event.type === 'approval_resolved') pending.delete(event.approvalRef);
    }
  }
  return [...pending.values()];
}

/**
 * Derive incremental streaming assistant text for the currently active run when the final
 * persisted assistant message has not yet been committed.
 */
export function deriveStreamingText(chat: ChatSnapshot | null | undefined): string {
  if (!chat || !chat.runId) return '';
  if (!['starting', 'running', 'awaiting_approval', 'queued'].includes(chat.status)) return '';
  const chunks = new Map<string, string>();
  const order: string[] = [];
  for (const { runId, event } of chat.events) {
    if (runId !== chat.runId) continue;
    if (event.type === 'text') {
      if (!chunks.has(event.itemId)) order.push(event.itemId);
      const prev = chunks.get(event.itemId) ?? '';
      chunks.set(event.itemId, event.mode === 'replace' ? event.text : prev + event.text);
    }
  }
  return order
    .map((id) => chunks.get(id) ?? '')
    .join('')
    .trim();
}

/**
 * Filter ChatSnapshot.messages to user-visible bubbles, excluding internal event/session triggers.
 */
export function visibleChatMessages(chat: ChatSnapshot | null | undefined): ChatMessage[] {
  if (!chat) return [];
  return chat.messages.filter((msg) => {
    if (msg.origin === 'event' || msg.origin === 'session') return false;
    if (msg.source?.kind === 'event' || msg.source?.kind === 'session') return false;
    return Boolean(
      msg.text.trim() || msg.quote || msg.references?.length || msg.attachments?.length || msg.card,
    );
  });
}

export function harnessSubtitle(profile: ChatProfile): string | undefined {
  if (profile.availability !== 'ready' && profile.unavailableReason)
    return profile.unavailableReason;
  return profile.profileId.toLowerCase() === profile.kind.toLowerCase()
    ? undefined
    : profile.profileId;
}

/** A page boundary can split a run. Prefer the status in the newer window. */
export function mergeRunSummaries(
  earlier: readonly ConversationRunSummary[] = [],
  current: readonly ConversationRunSummary[] = [],
) {
  const runs = new Map(earlier.map((run) => [run.runId, run]));
  for (const run of current) runs.set(run.runId, run);
  return [...runs.values()];
}

const runStatusLabels: Record<ConversationRunSummary['status'], MobileMessageKey> = {
  starting: 'chat.running',
  running: 'chat.running',
  awaiting_approval: 'chat.waitingApproval',
  succeeded: 'chat.completed',
  failed: 'chat.failed',
  cancelled: 'chat.cancelled',
  unknown_outcome: 'chat.history.unknown',
};

export function deriveRunHistory(chat: ChatSnapshot, scope: 'human' | 'all', t: ChatTranslator) {
  const questions = new Map<string, string>();
  const rows = new Map<
    string,
    {
      conversationId: string;
      runId: string;
      at: string;
      title: string;
      status: string;
    }
  >();
  for (const message of visibleChatMessages(chat)) {
    const title = message.text.trim().split('\n', 1)[0];
    if (message.role === 'user' && title) {
      questions.set(message.id, title);
      if (message.runId && !questions.has(message.runId)) questions.set(message.runId, title);
    }
    // A goal may post multiple updates from one run into the main chat.
    const source = message.source;
    if (
      scope === 'all' &&
      source?.kind === 'goal' &&
      source.runId &&
      source.conversationId !== chat.conversationId
    ) {
      rows.set(source.runId, {
        conversationId: source.conversationId,
        runId: source.runId,
        at: message.createdAt,
        title: title || t('chat.history.goal'),
        status: t('chat.history.goal'),
      });
    }
  }
  for (const run of chat.runs ?? []) {
    if (scope === 'human' && run.trigger.kind !== 'human') continue;
    const title =
      run.trigger.kind === 'human'
        ? (questions.get(run.trigger.messageId) ??
          questions.get(run.runId) ??
          t('chat.history.message'))
        : run.trigger.summary.trim().split('\n', 1)[0] || t('chat.history.automatic');
    rows.set(run.runId, {
      conversationId: chat.conversationId,
      runId: run.runId,
      at: run.startedAt,
      title,
      status: t(runStatusLabels[run.status]),
    });
  }
  return [...rows.values()].sort((a, b) => b.at.localeCompare(a.at));
}

/** Several replies can be delivered by a single run. Place its actions on the final reply. */
export function runLinks(messages: readonly ChatMessage[]) {
  const last = new Map<string, ChatMessage>();
  for (const message of messages) {
    const id = message.runId ?? message.source?.runId;
    if (id && (message.role === 'assistant' || !last.has(id))) last.set(id, message);
  }
  const links = new Map<string, string>();
  for (const [runId, message] of last) links.set(message.id, runId);
  return links;
}

export function groupArtifactsByRun(artifacts: readonly ConversationArtifact[]) {
  const groups = new Map<string, ConversationArtifact[]>();
  for (const artifact of artifacts) {
    const { runId } = artifact;
    if (!runId) continue;
    const group = groups.get(runId);
    if (group) group.push(artifact);
    else groups.set(runId, [artifact]);
  }
  return groups;
}

export function visibleReplyIds(
  frames: ReadonlyMap<string, { y: number; height: number }>,
  top: number,
  height: number,
) {
  const ids: string[] = [];
  if (height <= 0) return ids;
  for (const [id, row] of frames) {
    const overlap = Math.min(top + height, row.y + row.height) - Math.max(top, row.y);
    if (row.height > 0 && overlap >= Math.min(height, row.height) / 2) ids.push(id);
  }
  return ids;
}

/**
 * Merge newly fetched earlier page messages in front of existing messages, preserving uniqueness.
 */
export function mergeEarlierMessages(
  earlier: readonly ChatMessage[],
  current: readonly ChatMessage[],
): ChatMessage[] {
  const seen = new Set<string>();
  const merged: ChatMessage[] = [];
  for (const msg of [...earlier, ...current]) {
    if (seen.has(msg.id)) continue;
    seen.add(msg.id);
    merged.push(msg);
  }
  return merged;
}

/**
 * Select a single, mutually exclusive Gateway history cursor for loading earlier messages (B2).
 * Gateway strictly rejects combining `beforeSeq`, `beforeMessageId`, and `nativeCursor`.
 */
export function selectHistoryPageCursor(
  snapshot: Pick<ChatSnapshot, 'hasEarlier' | 'messageWindow' | 'nativeWindow' | 'messages'>,
): HistoryPageCursor | null {
  if (!snapshot.hasEarlier) return null;

  // 1. Continue paging native history once we are inside a native window.
  if (snapshot.nativeWindow?.next) {
    return {
      paged: true,
      source: 'native',
      nativeCursor: snapshot.nativeWindow.next,
    };
  }

  // 2. Page earlier product conversation messages using beforeSeq alone.
  if (snapshot.messageWindow && snapshot.messageWindow.firstSeq > 1) {
    return {
      paged: true,
      source: 'conversation',
      beforeSeq: snapshot.messageWindow.firstSeq,
    };
  }

  // 3. Transition across the product -> native history boundary once seq 1 is reached.
  if (snapshot.messageWindow && snapshot.messageWindow.firstSeq === 1) {
    return {
      paged: true,
      source: 'native',
    };
  }

  // 4. Fallback when messageWindow is absent: anchor strictly by beforeMessageId alone.
  const oldestId = snapshot.messages[0]?.id;
  if (oldestId) {
    return {
      paged: true,
      beforeMessageId: oldestId,
    };
  }

  return null;
}

/**
 * Strip internal `<system-reminder>` blocks and XML wrapper tags from history reference titles (B10).
 */
export function sanitizeReferenceTitle(raw: string | null | undefined, fallback = ''): string {
  if (!raw) return fallback;
  const cleaned = raw
    .replace(/<system-reminder[\s\S]*?<\/system-reminder>/gi, ' ')
    .replace(
      /<\/?(?:system-reminder|context|environment_context|instructions|user_instructions)[^>]*>/gi,
      ' ',
    )
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned || fallback;
}

function asRecord(value: JsonValue): Record<string, JsonValue> | null {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, JsonValue>;
  }
  return null;
}

function stringField(
  record: Record<string, JsonValue> | null,
  keys: readonly string[],
): string | undefined {
  if (!record) return undefined;
  for (const key of keys) {
    const val = record[key];
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return undefined;
}

/**
 * Project a RuntimeApproval into a localized, hierarchy-correct view model shared by both
 * production chat cards and UI Workbench (UI-01, UI-05, UI-08).
 *
 * Primary card text prioritizes the concrete command or target files/path so the user immediately
 * sees what action is being requested; the explanation/reason is kept secondary.
 */
export function formatRuntimeApproval(
  approval: RuntimeApproval,
  t?: ChatTranslator,
): FormattedApproval {
  const rec = asRecord(approval.details);
  const command = stringField(rec, ['command', 'cmd', 'script']);
  const targetPath = stringField(rec, ['cwd', 'directory', 'path', 'filePath', 'uri', 'url']);
  const toolName = stringField(rec, ['toolName', 'tool', 'name', 'action']);
  const rawReason = stringField(rec, ['reason', 'description', 'summary', 'message']);

  const files: string[] = [];
  if (rec && Array.isArray(rec.files)) {
    for (const item of rec.files) {
      if (typeof item === 'string' && item.trim()) files.push(item.trim());
      else if (item && typeof item === 'object' && !Array.isArray(item)) {
        const p = stringField(item as Record<string, JsonValue>, ['path', 'file', 'name']);
        if (p) files.push(p);
      }
    }
  } else if (rec && Array.isArray(rec.paths)) {
    for (const item of rec.paths) {
      if (typeof item === 'string' && item.trim()) files.push(item.trim());
    }
  }

  let title = t ? t('chat.approval.titleGeneric') : 'Approval requested';
  if (approval.kind === 'file-change') {
    title = t ? t('chat.approval.titleFileChange') : 'Allow file changes';
  } else if (approval.kind === 'command') {
    title = t ? t('chat.approval.titleCommand') : 'Allow running command';
  } else if (approval.kind === 'tool') {
    title = toolName
      ? t
        ? t('chat.approval.titleTool', { tool: toolName })
        : `Allow tool: ${toolName}`
      : t
        ? t('chat.approval.titleToolGeneric')
        : 'Allow tool call';
  } else if (approval.kind === 'resource') {
    title = t ? t('chat.approval.titleResource') : 'Allow resource access';
  }

  const primaryObject = command ?? (files.length > 0 ? files.join(', ') : targetPath) ?? toolName;
  const fallback = t
    ? t('chat.approval.fallbackSummary')
    : 'The Harness needs your approval to continue.';
  const primaryText = primaryObject ?? rawReason ?? fallback;
  const isMonospace = Boolean(command || files.length > 0 || targetPath);
  const reason = rawReason && rawReason !== primaryText ? rawReason : undefined;

  let rawDetails = '';
  try {
    rawDetails = JSON.stringify(approval.details, null, 2);
  } catch {
    rawDetails = String(approval.details ?? '');
  }

  return {
    id: approval.id,
    kind: approval.kind,
    title,
    primaryText,
    isMonospace,
    ...(reason ? { reason } : {}),
    summary: primaryText,
    ...(targetPath ? { targetPath } : {}),
    ...(command ? { command } : {}),
    ...(files.length > 0 ? { files } : {}),
    rawDetails,
    canAllowAlways: approval.scope === 'session' || approval.source === 'native',
  };
}

export function formatShortTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatDetailedTime(iso?: string): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  const ss = String(d.getSeconds()).padStart(2, '0');
  return `${hh}:${mm}:${ss}`;
}

export function deriveRunSteps(
  snapshot: ChatSnapshot | null | undefined,
  runDetail: ConversationRun | null | undefined,
  targetRunId?: string,
  t?: ChatTranslator,
): DerivedRunStep[] {
  const startedLabel = t ? t('chat.steps.started') : 'Started run';
  const repliedLabel = t ? t('chat.steps.replied') : 'Replied';
  const stoppedLabel = t ? t('chat.steps.stopped') : 'Stopped';
  const failedLabel = t ? t('chat.steps.failed') : 'Ended with error';

  const steps: DerivedRunStep[] = [];

  if (runDetail) {
    steps.push({
      id: `${runDetail.runId}-start`,
      title: startedLabel,
      status: 'done',
      time: formatDetailedTime(runDetail.startedAt),
    });

    const toolCalls = new Map<string, DerivedRunStep>();
    for (const message of runDetail.messages) {
      for (const part of message.content) {
        if (part.type === 'tool_call') {
          const step: DerivedRunStep = {
            id: part.callId,
            title: part.name,
            status: 'running',
            time: formatDetailedTime(message.createdAt),
            ...(part.arguments ? { detail: part.arguments } : {}),
          };
          toolCalls.set(part.callId, step);
          steps.push(step);
        } else if (part.type === 'tool_result') {
          const existing = toolCalls.get(part.callId);
          const outputText =
            part.content ??
            (part.result !== undefined ? JSON.stringify(part.result, null, 2) : undefined);
          if (existing) {
            const idx = steps.findIndex((s) => s.id === existing.id);
            if (idx >= 0) {
              steps[idx] = {
                ...existing,
                status: part.isError ? 'failed' : 'done',
                ...(outputText ? { output: outputText } : {}),
              };
            }
          } else {
            steps.push({
              id: `res-${part.callId}`,
              title: part.name,
              status: part.isError ? 'failed' : 'done',
              time: formatDetailedTime(message.createdAt),
              ...(outputText ? { output: outputText } : {}),
            });
          }
        }
      }
    }

    if (runDetail.endedAt) {
      steps.push({
        id: `${runDetail.runId}-end`,
        title:
          runDetail.status === 'succeeded'
            ? repliedLabel
            : runDetail.status === 'cancelled'
              ? stoppedLabel
              : failedLabel,
        status: runDetail.status === 'failed' ? 'failed' : 'done',
        time: formatDetailedTime(runDetail.endedAt),
      });
    }
    return steps;
  }

  // Fallback to live ChatSnapshot.events for an active in-progress run
  const rid = targetRunId ?? snapshot?.runId;
  if (!snapshot || !rid) return [];

  const indexByCallId = new Map<string, number>();
  for (const entry of snapshot.events) {
    if (entry.runId !== rid) continue;
    const ev = entry.event;
    if (ev.type === 'started') {
      steps.push({ id: `ev-${ev.sequence}`, title: startedLabel, status: 'done' });
    } else if (ev.type === 'tool_started') {
      indexByCallId.set(ev.callId, steps.length);
      steps.push({
        id: ev.callId,
        title: ev.name,
        status: 'running',
        ...(ev.input ? { detail: ev.input } : {}),
      });
    } else if (ev.type === 'tool_completed') {
      const idx = indexByCallId.get(ev.callId);
      const outputText =
        ev.output ?? (ev.result !== undefined ? JSON.stringify(ev.result, null, 2) : undefined);
      if (idx !== undefined && steps[idx]) {
        steps[idx] = {
          ...steps[idx],
          status: ev.failed ? 'failed' : 'done',
          ...(outputText ? { output: outputText } : {}),
        };
      } else {
        steps.push({
          id: ev.callId,
          title: ev.name,
          status: ev.failed ? 'failed' : 'done',
          ...(outputText ? { output: outputText } : {}),
        });
      }
    } else if (ev.type === 'terminal') {
      steps.push({
        id: `term-${ev.sequence}`,
        title:
          ev.state === 'succeeded'
            ? repliedLabel
            : ev.state === 'cancelled'
              ? stoppedLabel
              : failedLabel,
        status: ev.state === 'failed' ? 'failed' : 'done',
      });
    }
  }
  return steps;
}
