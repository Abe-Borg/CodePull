import type { WebContents } from 'electron';
import type { DomCapture, VisibleLine } from './page';

interface PseudoElement {
  pseudoType: string;
  backendNodeId: number;
}
interface AccessibleNode {
  role?: { value?: string };
  name?: { value?: string };
  nodeId: string;
}

/** Read only the marker pseudo-elements of list items in the user's selection. */
export async function readRenderedMarkers(site: WebContents, capture: DomCapture): Promise<void> {
  const items = capture.lines.filter(
    (line): line is VisibleLine & { renderedMarkerPath: string } =>
      line.kind === 'text' && !!line.renderedMarkerPath,
  );
  const debuggerSession = site.debugger;
  if (!items.length || debuggerSession.isAttached()) return;
  try {
    debuggerSession.attach('1.3');
  } catch {
    return; // An unavailable rendered value must keep its original gap.
  }
  try {
    const send = (method: string, params?: object) => debuggerSession.sendCommand(method, params);
    await send('Accessibility.enable');
    const { root } = await send('DOM.getDocument', { depth: 0 });
    for (const item of items) {
      const { nodeId } = await send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: item.renderedMarkerPath,
      });
      if (!nodeId) continue;
      const { node } = await send('DOM.describeNode', { nodeId, depth: 0 });
      if (node.localName !== 'li') continue;
      const labels: string[] = [];
      for (const pseudo of (node.pseudoElements ?? []) as PseudoElement[]) {
        if (pseudo.pseudoType !== 'marker' && pseudo.pseudoType !== 'before') continue;
        const { nodes } = await send('Accessibility.getPartialAXTree', {
          backendNodeId: pseudo.backendNodeId,
          fetchRelatives: false,
        });
        const generated = (nodes as AccessibleNode[])[0];
        if (!generated) continue;
        let label = generated.role?.value === 'ListMarker' ? generated.name?.value?.trim() : '';
        if (!label) {
          // StaticText contains the painted CSS counter pieces. Its InlineTextBox
          // children repeat those characters. Synchronous AX reads also work while
          // the account window is hidden after Return to CodePull.
          const children = await send('Accessibility.getChildAXNodes', { id: generated.nodeId });
          label = (children.nodes as AccessibleNode[])
            .filter((n) => n.role?.value === 'StaticText')
            .map((n) => n.name?.value ?? '')
            .join('')
            .trim();
        }
        if (label) labels.push(label);
      }
      if (labels.length === 1 && labels[0]!.length <= 32) {
        item.cssMarker = labels[0];
        item.markerMissing = false;
      }
    }
  } catch {
    // A transient page or unsupported pseudo-element retains the explicit missing-marker warning.
  } finally {
    if (!site.isDestroyed() && debuggerSession.isAttached()) debuggerSession.detach();
  }
}
