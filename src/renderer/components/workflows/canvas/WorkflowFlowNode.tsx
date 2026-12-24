/**
 * Custom @xyflow node for WorkflowGraph node kinds.
 */
import { memo } from 'react';
import { Handle, Position, type Node, type NodeProps } from '@xyflow/react';
import type { FlowCanvasNodeData } from '../../../../shared/workflow-graph-xyflow';
import { stepStatusDotClass } from '../WorkflowRunStatus';
import {
  NODE_META,
  WORKFLOW_KIND_LABEL,
  WORKFLOW_NODE_ICON_BOX,
  WORKFLOW_NODE_ICON_CLASS,
} from './nodeMeta';

export type WorkflowFlowNodeType = Node<FlowCanvasNodeData, 'workflow'>;

function WorkflowFlowNodeInner({ data, selected }: NodeProps<WorkflowFlowNodeType>) {
  const meta = NODE_META[data.nodeType] || NODE_META.agent;
  const Icon = meta.icon;
  const runStatus = data.runStatus;
  const validation = data.validationSeverity;

  let borderClass = 'border-border-muted';
  if (validation === 'error') borderClass = 'border-error/60';
  else if (validation === 'warning') borderClass = 'border-amber-500/50';
  else if (data.nodeType === 'approval') borderClass = 'border-accent/40';

  return (
    <div
      className={`workflow-flow-node rounded-xl border bg-background px-2.5 py-2 text-left shadow-card transition ${
        selected
          ? `border-transparent selected ring-2 ${validation === 'error' ? 'ring-error/50' : validation === 'warning' ? 'ring-amber-500/40' : meta.ring}`
          : borderClass
      }`}
    >
      <Handle type="target" position={Position.Left} className="!bg-accent" />
      <div className="flex items-start gap-2">
        <span className={`${WORKFLOW_NODE_ICON_BOX} ${meta.tint}`}>
          <Icon className={WORKFLOW_NODE_ICON_CLASS} aria-hidden />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-1">
            <span className={WORKFLOW_KIND_LABEL}>{meta.label}</span>
            {runStatus ? (
              <span
                className={`inline-block size-1.5 shrink-0 rounded-full ${stepStatusDotClass(runStatus)}`}
                title={runStatus}
              />
            ) : null}
          </div>
          <p className="truncate text-[11px] font-medium leading-4 text-text-primary">
            {data.label}
          </p>
          {data.summary ? (
            <p className="truncate text-[10px] leading-3.5 text-text-muted">{data.summary}</p>
          ) : null}
        </div>
      </div>
      <Handle type="source" position={Position.Right} className="!bg-accent" />
    </div>
  );
}

export const WorkflowFlowNode = memo(WorkflowFlowNodeInner);
