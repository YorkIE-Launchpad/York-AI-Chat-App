/**
 * Editable WorkflowGraph canvas (OpenHuman FlowCanvas-aligned, York node kinds).
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  Controls,
  ReactFlow,
  ReactFlowProvider,
  addEdge,
  applyEdgeChanges,
  applyNodeChanges,
  useEdgesState,
  useNodesInitialized,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type EdgeChange,
  type Node,
  type NodeChange,
  type OnConnect,
  type OnEdgesChange,
  type OnNodesChange,
} from '@xyflow/react';
import '@xyflow/react/dist/style.css';
import './workflowCanvas.css';

import type { WorkflowGraphValidationSeverity } from '../../../../shared/workflow-graph-validation';
import type {
  WorkflowGraph,
  WorkflowNodeType,
  WorkflowRunStep,
  WorkflowRunStepStatus,
} from '../../../../shared/workflows';
import {
  graphLayoutSignature,
  graphStructureSignature,
  workflowGraphToFlow,
  type FlowCanvasNodeData,
} from '../../../../shared/workflow-graph-xyflow';
import {
  addNode,
  connectNodes,
  disconnectEdge,
  removeNode,
  setNodePosition,
} from '../../../../shared/workflow-graph-edit';
import { NodePalette } from './NodePalette';
import {
  nodeDragExceededClickThreshold,
  shouldOpenStepInspectorAfterNodeGesture,
} from './workflowCanvasInteraction';
import {
  PROGRAMMATIC_VIEWPORT_LOCK_GRACE_MS,
  shouldAutoFitViewportOnCanvasResize,
  shouldRecordUserViewportLock,
} from './workflowCanvasViewport';
import { WorkflowFlowNode, type WorkflowFlowNodeType } from './WorkflowFlowNode';

const nodeTypes = { workflow: WorkflowFlowNode };

function stepsToStatusMap(
  steps: WorkflowRunStep[] | undefined
): Record<string, WorkflowRunStepStatus> | undefined {
  if (!steps?.length) return undefined;
  const map: Record<string, WorkflowRunStepStatus> = {};
  for (const s of steps) {
    map[s.nodeId] = s.status;
  }
  return map;
}

function flowNodesFromGraph(
  graph: WorkflowGraph,
  selectedNodeId: string | null | undefined,
  steps: WorkflowRunStep[] | undefined,
  validationSeverityByNodeId?: Record<string, WorkflowGraphValidationSeverity>
): Node<FlowCanvasNodeData>[] {
  const flow = workflowGraphToFlow(graph, {
    selectedNodeId,
    stepStatusByNodeId: stepsToStatusMap(steps),
    validationSeverityByNodeId,
  });
  return flow.nodes.map((n) => ({
    id: n.id,
    type: n.type,
    position: n.position,
    selected: n.selected,
    data: n.data,
  }));
}

function flowEdgesFromGraph(graph: WorkflowGraph): Edge[] {
  const flow = workflowGraphToFlow(graph);
  return flow.edges.map((e) => ({
    id: e.id,
    source: e.source,
    target: e.target,
    deletable: true,
    selectable: true,
  }));
}

function CanvasInner({
  graph,
  selectedNodeId,
  runSteps,
  validationSeverityByNodeId,
  editable,
  busy,
  onSelectNode,
  onGraphChange,
  onError,
}: {
  graph: WorkflowGraph;
  selectedNodeId?: string | null;
  runSteps?: WorkflowRunStep[];
  validationSeverityByNodeId?: Record<string, WorkflowGraphValidationSeverity>;
  editable?: boolean;
  busy?: boolean;
  onSelectNode: (id: string | null) => void;
  onGraphChange: (graph: WorkflowGraph) => void;
  onError?: (message: string) => void;
}) {
  const graphRef = useRef(graph);
  graphRef.current = graph;
  const canvasRef = useRef<HTMLDivElement>(null);
  const layoutSignature = useMemo(() => graphLayoutSignature(graph), [graph]);
  const structureSignature = useMemo(() => graphStructureSignature(graph), [graph]);
  const { fitView } = useReactFlow();
  const nodesInitialized = useNodesInitialized();
  const lastFitSignatureRef = useRef<string | null>(null);
  /** User panned/zoomed — do not clobber framing on container resize. */
  const userViewportLockedRef = useRef(false);
  const suppressViewportLockRef = useRef(false);
  const ignoreUserGesturesUntilMsRef = useRef(0);
  const nodeDragGestureRef = useRef<{
    nodeId: string | null;
    startX: number;
    startY: number;
    exceeded: boolean;
  }>({ nodeId: null, startX: 0, startY: 0, exceeded: false });

  const [nodes, setNodes] = useNodesState<WorkflowFlowNodeType>(
    flowNodesFromGraph(
      graph,
      selectedNodeId,
      runSteps,
      validationSeverityByNodeId
    ) as WorkflowFlowNodeType[]
  );
  const [edges, setEdges] = useEdgesState(flowEdgesFromGraph(graph));

  useEffect(() => {
    setNodes(
      flowNodesFromGraph(
        graph,
        selectedNodeId,
        runSteps,
        validationSeverityByNodeId
      ) as WorkflowFlowNodeType[]
    );
    setEdges(flowEdgesFromGraph(graph));
  }, [
    layoutSignature,
    selectedNodeId,
    runSteps,
    validationSeverityByNodeId,
    graph,
    setNodes,
    setEdges,
  ]);

  const fitCanvasToGraph = useCallback(
    (animate: boolean) => {
      const durationMs = animate ? 120 : 0;
      ignoreUserGesturesUntilMsRef.current =
        performance.now() + durationMs + PROGRAMMATIC_VIEWPORT_LOCK_GRACE_MS;
      suppressViewportLockRef.current = true;
      void fitView({ padding: 0.22, maxZoom: 1.25, duration: durationMs }).finally(() => {
        suppressViewportLockRef.current = false;
      });
    },
    [fitView]
  );

  const onMoveEnd = useCallback((event: MouseEvent | TouchEvent | null) => {
    if (event == null) return;
    if (
      !shouldRecordUserViewportLock({
        suppressProgrammatic: suppressViewportLockRef.current,
        nowMs: performance.now(),
        ignoreUserGesturesUntilMs: ignoreUserGesturesUntilMsRef.current,
      })
    ) {
      return;
    }
    userViewportLockedRef.current = true;
  }, []);

  const onPaneScroll = useCallback(() => {
    if (
      !shouldRecordUserViewportLock({
        suppressProgrammatic: suppressViewportLockRef.current,
        nowMs: performance.now(),
        ignoreUserGesturesUntilMs: ignoreUserGesturesUntilMsRef.current,
      })
    ) {
      return;
    }
    userViewportLockedRef.current = true;
  }, []);

  // xyflow v12: fitView before custom nodes are measured frames the wrong bounds (nodes appear off-screen).
  useEffect(() => {
    if (!nodesInitialized) return;
    if (lastFitSignatureRef.current === structureSignature) return;
    lastFitSignatureRef.current = structureSignature;
    userViewportLockedRef.current = false;
    const frame = requestAnimationFrame(() => fitCanvasToGraph(true));
    return () => cancelAnimationFrame(frame);
  }, [structureSignature, nodesInitialized, fitCanvasToGraph]);

  // Re-fit when the canvas gets real dimensions — unless the user chose their own zoom/framing.
  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    let lastW = 0;
    let lastH = 0;
    const ro = new ResizeObserver((entries) => {
      const box = entries[0]?.contentRect;
      if (!box || box.width < 8 || box.height < 8) return;
      if (!nodesInitialized) return;
      const grew = box.width > lastW + 2 || box.height > lastH + 2;
      lastW = box.width;
      lastH = box.height;
      if (
        shouldAutoFitViewportOnCanvasResize({
          userLockedViewport: userViewportLockedRef.current,
          canvasGrew: grew,
        })
      ) {
        requestAnimationFrame(() => fitCanvasToGraph(false));
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [nodesInitialized, fitCanvasToGraph]);

  const emitGraph = useCallback(
    (next: WorkflowGraph) => {
      onGraphChange(next);
    },
    [onGraphChange]
  );

  const onNodesChange: OnNodesChange<WorkflowFlowNodeType> = useCallback(
    (changes: NodeChange<WorkflowFlowNodeType>[]) => {
      setNodes((nds) => applyNodeChanges(changes, nds));
      if (!editable || busy) return;

      let next = graphRef.current;
      let changed = false;
      for (const change of changes) {
        if (change.type === 'position' && change.position && !change.dragging) {
          // Drag finished — persist position
          next = setNodePosition(next, change.id, change.position.x, change.position.y);
          changed = true;
        }
        if (change.type === 'remove') {
          try {
            next = removeNode(next, change.id);
            changed = true;
            if (selectedNodeId === change.id) onSelectNode(null);
          } catch (err) {
            onError?.(err instanceof Error ? err.message : String(err));
          }
        }
      }
      if (changed) emitGraph(next);
    },
    [busy, editable, emitGraph, onError, onSelectNode, selectedNodeId, setNodes]
  );

  const onEdgesChange: OnEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      setEdges((eds) => applyEdgeChanges(changes, eds));
      if (!editable || busy) return;
      let next = graphRef.current;
      let changed = false;
      for (const change of changes) {
        if (change.type === 'remove') {
          try {
            next = disconnectEdge(next, change.id);
            changed = true;
          } catch (err) {
            onError?.(err instanceof Error ? err.message : String(err));
          }
        }
      }
      if (changed) emitGraph(next);
    },
    [busy, editable, emitGraph, onError, setEdges]
  );

  const onConnect: OnConnect = useCallback(
    (connection: Connection) => {
      if (!editable || busy) return;
      if (!connection.source || !connection.target) return;
      try {
        const next = connectNodes(graphRef.current, connection.source, connection.target);
        setEdges((eds) =>
          addEdge({ ...connection, id: `e_${connection.source}_${connection.target}` }, eds)
        );
        emitGraph(next);
      } catch (err) {
        onError?.(err instanceof Error ? err.message : String(err));
      }
    },
    [busy, editable, emitGraph, onError, setEdges]
  );

  const onNodeDragStart = useCallback((_: MouseEvent | TouchEvent, node: Node) => {
    nodeDragGestureRef.current = {
      nodeId: node.id,
      startX: node.position.x,
      startY: node.position.y,
      exceeded: false,
    };
  }, []);

  const onNodeDrag = useCallback((_: MouseEvent | TouchEvent, node: Node) => {
    const g = nodeDragGestureRef.current;
    if (g.nodeId !== node.id) return;
    if (
      nodeDragExceededClickThreshold(
        { x: g.startX, y: g.startY },
        { x: node.position.x, y: node.position.y }
      )
    ) {
      g.exceeded = true;
    }
  }, []);

  const onNodeDragStop = useCallback(() => {
    // exceeded stays set until onNodeClick or the next onNodeDragStart (xyflow may emit click after stop).
  }, []);

  const onNodeClick = useCallback(
    (_: React.MouseEvent, node: Node) => {
      const g = nodeDragGestureRef.current;
      const dragExceeded =
        g.exceeded ||
        (g.nodeId === node.id &&
          nodeDragExceededClickThreshold(
            { x: g.startX, y: g.startY },
            { x: node.position.x, y: node.position.y }
          ));
      nodeDragGestureRef.current = { nodeId: null, startX: 0, startY: 0, exceeded: false };
      if (!shouldOpenStepInspectorAfterNodeGesture({ dragExceededThreshold: dragExceeded })) {
        return;
      }
      onSelectNode(node.id);
    },
    [onSelectNode]
  );

  const onPaneClick = useCallback(() => {
    onSelectNode(null);
  }, [onSelectNode]);

  const handleAdd = useCallback(
    (type: Exclude<WorkflowNodeType, 'trigger'>) => {
      if (!editable || busy) return;
      try {
        const next = addNode(graphRef.current, type, {
          connectFromId: selectedNodeId || null,
          position: {
            x: 120 + graphRef.current.nodes.length * 36,
            y: 100 + (graphRef.current.nodes.length % 4) * 48,
          },
        });
        const added = next.nodes.find((n) => !graphRef.current.nodes.some((o) => o.id === n.id));
        emitGraph(next);
        if (added) onSelectNode(added.id);
      } catch (err) {
        onError?.(err instanceof Error ? err.message : String(err));
      }
    },
    [busy, editable, emitGraph, onError, onSelectNode, selectedNodeId]
  );

  return (
    <div className="flex h-[360px] overflow-hidden rounded-2xl border border-border-muted bg-background-secondary/30 sm:h-[420px]">
      {editable ? <NodePalette disabled={busy} onAdd={handleAdd} /> : null}
      <div ref={canvasRef} className="workflow-graph-canvas relative h-full min-h-0 min-w-0 flex-1">
        <ReactFlow
          className="workflow-graph-flow"
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          onNodesChange={onNodesChange}
          onEdgesChange={onEdgesChange}
          onConnect={onConnect}
          onNodeClick={onNodeClick}
          onNodeDragStart={onNodeDragStart}
          onNodeDrag={onNodeDrag}
          onNodeDragStop={onNodeDragStop}
          onPaneClick={onPaneClick}
          onMoveEnd={onMoveEnd}
          onPaneScroll={onPaneScroll}
          selectNodesOnDrag={false}
          nodesDraggable={Boolean(editable) && !busy}
          nodesConnectable={Boolean(editable) && !busy}
          elementsSelectable
          edgesReconnectable={false}
          deleteKeyCode={editable && !busy ? ['Backspace', 'Delete'] : null}
          proOptions={{ hideAttribution: true }}
          minZoom={0.2}
          maxZoom={1.5}
          defaultEdgeOptions={{ zIndex: 0 }}
        >
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
    </div>
  );
}

export function WorkflowGraphCanvas(props: {
  graph: WorkflowGraph;
  selectedNodeId?: string | null;
  runSteps?: WorkflowRunStep[];
  validationSeverityByNodeId?: Record<string, WorkflowGraphValidationSeverity>;
  editable?: boolean;
  busy?: boolean;
  onSelectNode: (id: string | null) => void;
  onGraphChange: (graph: WorkflowGraph) => void;
  onError?: (message: string) => void;
}) {
  return (
    <ReactFlowProvider>
      <CanvasInner {...props} />
    </ReactFlowProvider>
  );
}
