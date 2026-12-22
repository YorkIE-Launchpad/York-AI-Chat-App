import type { Message, TraceStep, TraceStepStatus } from '../types';

const TRACE_STATUS_RANK: Record<TraceStepStatus, number> = {
  pending: 0,
  running: 1,
  completed: 2,
  error: 2,
};

export function pickNewerMessage(live: Message, snapshot: Message): Message {
  const liveTs = live.timestamp ?? 0;
  const snapTs = snapshot.timestamp ?? 0;
  if (liveTs > snapTs) return live;
  if (snapTs > liveTs) return snapshot;
  return live;
}

export function pickNewerTraceStep(live: TraceStep, snapshot: TraceStep): TraceStep {
  const liveTs = live.timestamp ?? 0;
  const snapTs = snapshot.timestamp ?? 0;
  if (liveTs > snapTs) return live;
  if (snapTs > liveTs) return snapshot;
  const liveRank = TRACE_STATUS_RANK[live.status] ?? 0;
  const snapRank = TRACE_STATUS_RANK[snapshot.status] ?? 0;
  if (liveRank >= snapRank) return live;
  return snapshot;
}

export function mergeSnapshotById<T extends { id: string }>(
  snapshot: T[],
  live: T[],
  pickNewer: (liveItem: T, snapshotItem: T) => T
): T[] {
  const liveById = new Map(live.map((item) => [item.id, item]));
  const snapshotIds = new Set(snapshot.map((item) => item.id));
  const merged = snapshot.map((item) => {
    const liveItem = liveById.get(item.id);
    return liveItem ? pickNewer(liveItem, item) : item;
  });
  const liveOnly = live.filter((item) => !snapshotIds.has(item.id));
  return [...merged, ...liveOnly];
}
