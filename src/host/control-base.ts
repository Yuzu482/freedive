// One authorized NEXT window observation. Ranking never grants permission to act.
export type Layer = 'menu' | 'popover' | 'sheet' | 'dialog'
export type OverlayHint = 'cancel-group' | 'new-menu-group'

export interface AxElement {
  readonly element_index: number
  readonly role: string
  readonly parent_index?: number
  readonly frame?: { x: number; y: number; w: number; h: number }
  readonly enabled?: boolean
  readonly label?: string
  readonly value?: string
  readonly selected?: boolean
  readonly actions?: readonly string[]
  readonly secondaryActions?: readonly string[]
  readonly subrole?: string
  readonly layer?: Layer
}

export interface RankedControl<T extends AxElement> {
  readonly element: T
  readonly layer?: Layer
  /** Ranking evidence only. Does not imply a known layer or an available action. */
  readonly overlayHint?: OverlayHint
  readonly inactiveMenu?: boolean
  readonly kind: 'control' | 'disabled' | 'content'
  /** Local reading order, never a NEXT element_index. */
  readonly rank: number
}

const interactive = new Set([
  'AXButton', 'AXCheckBox', 'AXRadioButton', 'AXMenuItem', 'AXMenuButton',
  'AXPopUpButton', 'AXLink', 'AXDisclosureTriangle', 'AXMenuBarItem', 'AXTab',
  'AXTextField', 'AXTextArea', 'AXSearchField', 'AXComboBox', 'AXCell', 'AXRow', 'AXToggleButton',
])

export interface ControlObservation<T extends AxElement = AxElement> {
  readonly elements: readonly T[]
  readonly tree_markdown?: string
  /** Caller-owned identity of task, window generation and observation coverage. */
  readonly scope?: string
}

export interface MenuTransition {
  readonly previous: ControlObservation
  /** Index in previous, supplied only after a menu opener was actually invoked. */
  readonly openerIndex: number
}

function childrenByParent(rows: readonly AxElement[]) {
  const children = new Map<number, AxElement[]>()
  for (const row of rows) {
    if (row.parent_index === undefined) continue
    const siblings = children.get(row.parent_index) ?? []
    siblings.push(row)
    children.set(row.parent_index, siblings)
  }
  return children
}

// Compare group shapes, never indices or labels across observations. A changed
// label, a reordered list or a single tooltip should not become a new menu.
function menuShape(children: readonly AxElement[]) {
  return children.length >= 2 && children.every(c => c.role === 'AXMenuItem' || c.role === 'AXUnknown')
}

function overlayRoots(observation: ControlObservation, transition?: MenuTransition) {
  const roots = new Map<number, OverlayHint>()
  const children = childrenByParent(observation.elements)
  const previous = transition?.previous
  const opener = previous?.elements.find(e => e.element_index === transition?.openerIndex)
  const compare = observation.scope && observation.scope === previous?.scope && opener
    && opener.enabled !== false && ['AXPopUpButton', 'AXMenuButton', 'AXMenuBarItem'].includes(opener.role)
  let canInfer = false
  if (compare && previous) {
    const old = childrenByParent(previous.elements)
    // An existing anonymous group may have gained or lost rows. Without
    // stable identity we cannot tell that refresh from a new overlay.
    canInfer = !previous.elements.some(row =>
      row.role === 'AXGroup' && menuShape(old.get(row.element_index) ?? []))
  }

  const possible: number[] = []
  for (const row of observation.elements) {
    if (row.role !== 'AXGroup') continue
    const items = children.get(row.element_index)
    if (!items?.length) continue
    const cancellable = [row.actions, row.secondaryActions].some(list =>
      list?.some(action => action === 'AXCancel' || action === 'Cancel'))
    if (cancellable && items.some(c => c.role === 'AXUnknown' || interactive.has(c.role))) {
      roots.set(row.element_index, 'cancel-group')
    } else if (canInfer && menuShape(items)) {
      possible.push(row.element_index)
    }
  }
  if (!roots.size && possible.length === 1) roots.set(possible[0], 'new-menu-group')
  return roots
}

function layerOf(role: string, subrole?: string): Layer | undefined {
  switch (role) {
    case 'AXMenu': return 'menu'
    case 'AXPopover': return 'popover'
    case 'AXSheet': return 'sheet'
    case 'AXDialog': return 'dialog'
  }
  if (subrole && /^AX(?:System|Application|ApplicationAlert)?Dialog$/.test(subrole)) return 'dialog'
}

// NEXT renders some containers only in tree_markdown. Treat indentation as a
// ranking hint only. Never manufacture a control or an action from app text.
function treeLayers(tree: string, elements: ReadonlyMap<number, AxElement>) {
  const stack: (Layer | undefined)[] = []
  const hints = new Map<number, Layer>()
  const seen = new Set<number>()
  for (const line of tree.split('\n')) {
    const match = /^( *)- (?:\[(\d+)\] )?(AX\w+)\b/.exec(line)
    if (!match || match[1].length % 2) {
      stack.length = 0
      continue
    }
    const depth = match[1].length / 2
    if (depth > stack.length) continue
    stack.length = depth
    const layer = layerOf(match[3]) ?? stack.at(-1)
    stack.push(layer)
    if (match[2] === undefined) continue
    const id = Number(match[2])
    if (seen.has(id)) hints.delete(id)
    else if (layer && elements.get(id)?.role === match[3]) hints.set(id, layer)
    seen.add(id)
  }
  return hints
}

function position(frame: AxElement['frame']) {
  if (!frame || !Number.isFinite(frame.x) || !Number.isFinite(frame.y)
    || !(frame.w > 0 && frame.h > 0)) return [Infinity, Infinity]
  return [Math.trunc(frame.y / 8), frame.x]
}

// NEXT includes the entire menu bar, even closed menus. A hidden entry can
// still advertise AXPress and AXCancel. Keep it indexed, below window content.
function menuBarDescendants(elements: ReadonlyMap<number, AxElement>) {
  const result = new Set<number>()
  const queue = [...elements.values()].filter(e => e.role === 'AXMenuBar' || e.role === 'AXMenuBarItem')
  const visited = new Set(queue.map(e => e.element_index))
  if (!queue.length) return result
  const children = childrenByParent([...elements.values()])
  for (const entry of queue) {
    for (const child of children.get(entry.element_index) ?? []) {
      result.add(child.element_index)
      if (visited.has(child.element_index)) continue
      visited.add(child.element_index)
      queue.push(child)
    }
  }
  return result
}

/** Keep all received rows for later task searches. Only the preview has a budget. */
export function buildControlBase<T extends AxElement>(
  observation: ControlObservation<T>,
  limit = 150,
  transition?: MenuTransition,
) {
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('Invalid preview limit')
  const elements = new Map<number, T>()
  for (const element of observation.elements) {
    const id = element.element_index
    if (!Number.isSafeInteger(id) || id < 0 || elements.has(id)) {
      throw new Error('Invalid or duplicate NEXT element_index')
    }
    elements.set(id, element)
  }

  const hints = treeLayers(observation.tree_markdown ?? '', elements)
  const bar = menuBarDescendants(elements)
  const overlays = overlayRoots(observation, transition)
  type Placement = { layer?: Layer; overlayHint?: OverlayHint }
  const layers = new Map<number, Placement>()
  function resolveLayer(element: T) {
    const path: number[] = []
    let current: T | undefined = element
    let placement: Placement = {}
    while (current) {
      const id = current.element_index
      const known = layers.get(id)
      if (known) {
        placement = known
        break
      }
      layers.set(id, {}) // Break cycles in incomplete or malformed parent chains.
      path.push(id)
      const layer = current.layer ?? layerOf(current.role, current.subrole) ?? hints.get(id)
      if (layer) {
        placement = { layer }
        break
      }
      if (current.parent_index === undefined) break
      current = elements.get(current.parent_index)
    }
    for (const id of path.reverse()) {
      if (!placement.layer && overlays.has(id)) placement = { overlayHint: overlays.get(id) }
      layers.set(id, placement)
    }
    return placement
  }

  const ordered = observation.elements.map(element => {
    const [row, x] = position(element.frame)
    const menuItem = element.role === 'AXMenuItem'
    const inactive = bar.has(element.element_index) && !Number.isFinite(row)
    const placement: Placement = inactive ? {} : resolveLayer(element)
    // Electron can attach open items directly to AXWebArea without AXMenu.
    const directMenu = menuItem && Number.isFinite(row) && element.actions?.includes('AXCancel')
    const resolved: Placement = directMenu && !placement.layer ? { layer: 'menu' } : placement
    const actionable = interactive.has(element.role)
      || element.actions?.some(action => !['AXCancel', 'Cancel', 'AXShowMenu', 'AXScrollToVisible'].includes(action))
    // Missing AXEnabled gets the normal sorting priority but remains unknown.
    const kind = !actionable ? 'content' : element.enabled === false ? 'disabled' : 'control'
    const band = inactive ? 10 : resolved.layer ? 0 : resolved.overlayHint ? 3 : 7
    const priority = band + (overlays.has(element.element_index) && placement.overlayHint
      ? 3 : kind === 'content' ? 2 : kind === 'disabled' ? 1 : 0)
    return { element, placement: resolved, kind, priority, row, x, inactive } as const
  })
  // Stable sort preserves observation order for ties and missing coordinates.
  ordered.sort((a, b) => a.priority - b.priority || a.row - b.row || a.x - b.x)
  const ranked = ordered.map<RankedControl<T>>(({ element, placement, kind, inactive }, i) =>
    ({ element, ...placement, ...(inactive ? { inactiveMenu: true } : {}), kind, rank: i + 1 }))
  const byIndex = new Map(ranked.map(item => [item.element.element_index, item]))
  return {
    ranked,
    byIndex,
    preview: ranked.slice(0, limit),
    previewTruncated: ranked.length > limit,
  }
}
