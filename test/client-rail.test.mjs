// dsh-btw：官方 TurnNavigator 轨旁支标记（锚定 / 几何对齐 / 组件交互 / 不改官方 DOM）。
import fs from 'node:fs'
import assert from 'node:assert/strict'

const SRC = new URL('../lib/client.js', import.meta.url).pathname
const source = fs.readFileSync(SRC, 'utf8')

/* 迷你 hook 运行时：支持多组件实例（dock + rail）、效果清理、依赖门控、卸载。 */
function createRuntime() {
  let current = null

  const React = {
    createElement(type, p, ...children) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(p ?? {}), ...(flat === undefined ? {} : { children: flat }) } }
    },
    memo: f => f,
    useState(initial) {
      const inst = current
      const i = inst.index++
      if (!(i in inst.state)) inst.state[i] = typeof initial === 'function' ? initial() : initial
      const set = value => {
        const next = typeof value === 'function' ? value(inst.state[i]) : value
        if (Object.is(next, inst.state[i])) return
        inst.state[i] = next
        if (inst.alive) render(inst)
      }
      return [inst.state[i], set]
    },
    useEffect(fn, deps) {
      const inst = current
      const i = inst.index++
      const prev = inst.depSlots[i]
      const same = prev !== undefined && deps !== undefined && prev.length === deps.length && deps.every((d, k) => Object.is(d, prev[k]))
      if (same) return
      inst.depSlots[i] = deps
      inst.effects.push({ fn, i })
    },
    useRef(value) {
      const inst = current
      const i = inst.index++
      if (!(i in inst.state)) inst.state[i] = { current: value }
      return inst.state[i]
    },
  }

  function runEffects(inst) {
    const pending = inst.effects
    inst.effects = []
    for (const { fn, i } of pending) {
      if (typeof inst.cleanups[i] === 'function') {
        const old = inst.cleanups[i]
        inst.cleanups[i] = undefined
        old()
      }
      const cleanup = fn()
      inst.cleanups[i] = typeof cleanup === 'function' ? cleanup : undefined
    }
  }

  function render(inst) {
    const previous = current
    current = inst
    inst.index = 0
    inst.effects = []
    try {
      inst.last = inst.component(inst.props)
    } finally {
      current = previous
    }
    runEffects(inst)
    return inst.last
  }

  return {
    React,
    mount(component, initialProps) {
      const inst = {
        component,
        props: initialProps,
        state: [],
        depSlots: [],
        cleanups: [],
        effects: [],
        index: 0,
        last: null,
        alive: true,
      }
      const handle = {
        update(patch) {
          inst.props = { ...inst.props, ...patch }
          if (inst.alive) render(inst)
        },
        rerender() {
          if (inst.alive) render(inst)
        },
        settled() {
          return inst.last
        },
        unmount() {
          inst.alive = false
          for (let i = 0; i < inst.cleanups.length; i += 1) {
            if (typeof inst.cleanups[i] === 'function') {
              const cleanup = inst.cleanups[i]
              inst.cleanups[i] = undefined
              cleanup()
            }
          }
        },
      }
      render(inst)
      return handle
    },
  }
}

function collect(node, out = [], depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object' || depth > 30) return out
  if (Array.isArray(node)) {
    for (const item of node) collect(item, out, depth)
    return out
  }
  out.push(node)
  if (typeof node.type === 'function') {
    collect(node.type(node.props ?? {}), out, depth + 1)
    return out
  }
  collect(node.props?.children, out, depth + 1)
  return out
}

/* 假 DOM：只实现 client.js 读取官方轨用到的几何/属性查询，不模拟 React。 */
function makeFakeDom({ sessionId = 's1', marks = [], clip = { top: 90, bottom: 150 }, displayed = true } = {}) {
  const styles = new WeakMap()
  const rects = new WeakMap()
  const setStyle = (element, style) => styles.set(element, style)
  const setRect = (element, rect) => rects.set(element, { right: rect.left + rect.width, bottom: rect.top + rect.height, ...rect })
  const rectOf = element => rects.get(element) ?? { left: 0, top: 0, width: 0, height: 0, right: 0, bottom: 0 }

  const scroller = { getBoundingClientRect: () => rectOf(scroller) }
  setRect(scroller, { left: 12, top: clip.top, width: 28, height: clip.bottom - clip.top })
  setStyle(scroller, { display: 'block', visibility: 'visible' })

  const markElements = marks.map((spec, i) => {
    const el = {
      isConnected: true,
      getAttribute(name) {
        if (name === 'aria-label') return spec.label
        if (name === 'data-index') return String(spec.index ?? i)
        return null
      },
      getBoundingClientRect: () => rectOf(el),
    }
    setRect(el, spec.rect ?? { left: 12, top: 100 + i * 10, width: 28, height: 10 })
    setStyle(el, { display: spec.display ?? 'block', visibility: 'visible' })
    return el
  })
  const marksContainer = { isConnected: true, childElementCount: markElements.length }

  const nav = {
    isConnected: true,
    querySelector(selector) {
      if (selector.includes('_scroller')) return scroller
      if (selector.includes('_marks')) return marksContainer
      return null
    },
    querySelectorAll(selector) {
      return selector.includes('_mark') ? markElements : []
    },
    getBoundingClientRect: () => rectOf(nav),
  }
  setRect(nav, displayed
    ? { left: 12, top: clip.top, width: 28, height: clip.bottom - clip.top }
    : { left: 0, top: 0, width: 0, height: 0 })
  setStyle(nav, { display: displayed ? 'block' : 'none', visibility: 'visible' })

  const root = {
    isConnected: true,
    getAttribute(name) {
      return name === 'data-conversation-session' ? sessionId : null
    },
    querySelectorAll(selector) {
      return selector.includes('_frame') ? [nav] : []
    },
    getBoundingClientRect: () => rectOf(root),
  }
  setRect(root, { left: 0, top: 0, width: 900, height: 700 })
  setStyle(root, { display: 'block', visibility: 'visible' })

  const document = {
    getElementById: () => null,
    createElement: () => ({ dataset: {}, isConnected: false, textContent: '', remove() {} }),
    head: { appendChild() {} },
    querySelectorAll(selector) {
      if (selector === '[data-conversation-content]') return [root]
      if (selector === 'nav[class*="_frame"]') return [nav]
      return []
    },
  }

  return {
    document, nav, root, scroller, marksContainer, markElements,
    getComputedStyle: element => styles.get(element) ?? { display: 'block', visibility: 'visible' },
    setRect, setStyle,
  }
}

function boot({ dom, raf = false, origin } = {}) {
  let factory
  const runtime = createRuntime()
  const rafQueue = []
  globalThis.window = {
    __ModuleLoader__: { load: handoff => { factory = handoff.factory } },
    innerWidth: 1200,
    innerHeight: 800,
    sessionStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
  }
  if (origin !== undefined) globalThis.window.location = { origin }
  if (dom !== undefined) {
    globalThis.document = dom.document
    globalThis.getComputedStyle = dom.getComputedStyle
  } else {
    globalThis.document = undefined
    globalThis.getComputedStyle = undefined
  }
  if (raf) {
    globalThis.requestAnimationFrame = cb => {
      rafQueue.push(cb)
      return rafQueue.length
    }
    globalThis.cancelAnimationFrame = id => { rafQueue[id - 1] = undefined }
  } else {
    globalThis.requestAnimationFrame = undefined
    globalThis.cancelAnimationFrame = undefined
  }
  new Function(source)()
  const exports = factory(spec => {
    if (spec === 'react') return runtime.React
    if (spec === '@deepseek-ai/dsh-client-ui-primitives') throw new Error('not seeded')
    throw new Error('unexpected require: ' + spec)
  })
  const registered = []
  exports.apply({
    effect: fn => fn(),
    uiConversation: { events: { register: () => () => {} } },
    slots: {
      inject: (_name, fn) => fn(),
      register: (spec, component) => { registered.push({ spec, component }); return () => {} },
    },
  })
  const overlay = registered.find(entry => entry.spec.name === 'shell.overlay')
  const dock = registered.find(entry => entry.spec.name === 'conversation.input.dock')
  const flushRaf = () => {
    const pending = rafQueue.splice(0)
    for (const cb of pending) if (typeof cb === 'function') cb(0)
  }
  return { runtime, exports, api: globalThis.window.__dshBtw, overlay, dock, flushRaf }
}

const node = (btwId, anchorSeq, status = 'answer', question = '问题 ' + btwId) => ({
  kind: 'btw',
  anchorSeq,
  data: { btwId, question, status, startedAt: anchorSeq * 1000 },
})

/* ── 1. 纯函数：turn 锚点合并与 anchorSeq → turn 映射 ───────────────────── */
{
  const B = boot()
  const t = B.exports.__test
  const outline = [{ turn: 1, seq: 5 }, { turn: 2, seq: 10 }, { turn: 3, seq: 20 }]
  const chat = {
    navigation: { items: () => [{ turn: 2, anchorKey: 'k2' }, { turn: 4, anchorKey: 'k4' }] },
    nodes: {
      get: key => ({ k2: { anchorSeq: 12 }, k4: { anchorSeq: 30 } })[key],
    },
  }
  const anchors = t.collectTurnAnchors(outline, chat)
  assert.deepEqual(anchors, [
    { turn: 1, seq: 5 },
    { turn: 2, seq: 10 }, // outline 的 turn/start seq 优先于 loaded 的用户消息 seq
    { turn: 3, seq: 20 },
    { turn: 4, seq: 30 },
  ], 'outline 优先、loaded 补全、按 turn 升序')
  assert.equal(t.anchorTurnFor(4, anchors), undefined, '早于第一个 turn 的 seq 不锚定')
  assert.equal(t.anchorTurnFor(5, anchors), 1)
  assert.equal(t.anchorTurnFor(11, anchors), 2)
  assert.equal(t.anchorTurnFor(20, anchors), 3)
  assert.equal(t.anchorTurnFor(29, anchors), 3)
  assert.equal(t.anchorTurnFor(30, anchors), 4)
  assert.equal(t.anchorTurnFor(undefined, anchors), undefined)

  const loadedOnly = t.collectTurnAnchors(undefined, {
    navigation: { items: () => [{ turn: 1, anchorKey: 'a' }, { turn: 2, anchorKey: 'b' }] },
    nodes: { get: key => ({ a: { anchorSeq: 7 }, b: { anchorSeq: 9 } })[key] },
  })
  assert.deepEqual(loadedOnly, [{ turn: 1, seq: 7 }, { turn: 2, seq: 9 }], '无 outline 时用 loaded 节点的 anchorSeq')
  assert.deepEqual(t.collectTurnAnchors(undefined, { nodes: { values: () => [] } }), [], '无导航数据时安全返回空表')
}

/* ── 2. 纯函数：mark aria-label 解析 ───────────────────────────────────── */
{
  const B = boot()
  const t = B.exports.__test
  assert.equal(t.parseTurnFromLabel('跳转到第 12 轮'), 12)
  assert.equal(t.parseTurnFromLabel('加载并跳转到第 3 轮'), 3)
  assert.equal(t.parseTurnFromLabel('Jump to turn 7'), 7)
  assert.equal(t.parseTurnFromLabel('Load and jump to turn 2'), 2)
  assert.equal(t.parseTurnFromLabel(''), undefined)
  assert.equal(t.parseTurnFromLabel(undefined), undefined)
}

/* ── 3. 读官方轨几何：裁剪 overscan、隐藏 mark、data-index 兜底 ──────────── */
{
  const dom = makeFakeDom({
    marks: [
      { label: '跳转到第 1 轮', index: 0, rect: { left: 12, top: 100, width: 28, height: 10 } },
      { label: '跳转到第 2 轮', index: 1, rect: { left: 12, top: 110, width: 28, height: 10 } },
      { label: '跳转到第 4 轮', index: 3, rect: { left: 12, top: 170, width: 28, height: 10 } }, // overscan 落在可视区外
      { label: '跳转到第 5 轮', index: 4, rect: { left: 12, top: 120, width: 28, height: 10 }, display: 'none' },
    ],
  })
  const B = boot({ dom })
  const t = B.exports.__test
  const turns = [{ turn: 1, seq: 0 }, { turn: 2, seq: 10 }, { turn: 3, seq: 20 }, { turn: 4, seq: 30 }]
  const marks = t.readVisibleMarks(dom.nav, turns)
  assert.deepEqual(marks.map(m => m.turn), [1, 2], '只留官方可视区内的 mark；裁剪 overscan 与 display:none')
  assert.equal(marks[0].left, 12)
  assert.equal(marks[0].top, 100)

  // 无 aria-label 时按 data-index 映射到 turn 表
  const dom2 = makeFakeDom({
    marks: [
      { index: 0, rect: { left: 12, top: 100, width: 28, height: 10 } },
      { index: 2, rect: { left: 12, top: 120, width: 28, height: 10 } },
    ],
  })
  const B2 = boot({ dom: dom2 })
  const marks2 = B2.exports.__test.readVisibleMarks(dom2.nav, turns)
  assert.deepEqual(marks2.map(m => m.turn), [1, 3], 'aria-label 缺失时用 data-index 查 turn 表')
}

/* ── 4. 纯函数：圆点对齐（每个 turn 一个点、同 turn 多条聚合、不可见跳过） ─ */
{
  const B = boot()
  const t = B.exports.__test
  const marks = [
    { turn: 1, left: 12, top: 100, width: 28, height: 10 },
    { turn: 2, left: 12, top: 110, width: 28, height: 10 },
  ]
  const items = [
    { btwId: 'b2', anchorSeq: 12, anchorTurn: 2 },
    { btwId: 'b1', anchorSeq: 11, anchorTurn: 2 },
    { btwId: 'b0', anchorSeq: 1, anchorTurn: 1 },
    { btwId: 'b9', anchorSeq: 99, anchorTurn: 9 }, // 轨道上不可见
    { btwId: 'bx', anchorSeq: 2 }, // 未锚定
  ]
  const markers = t.computeRailMarkers(items, marks)
  const byTurn = Object.fromEntries(markers.map(m => [m.turn, m]))
  assert.deepEqual(Object.keys(byTurn).sort(), ['1', '2'], '不可见/未锚定的条目不显示；每个 turn 只出一个圆点')
  assert.equal(byTurn[1].left, 12 + 28 - 4, '圆点贴进官方 mark 右端留白（right-4），与 tick 相接')
  assert.equal(byTurn[1].top, 105, '单条居中于 mark 垂直中心')
  assert.equal(byTurn[1].count, 1)
  assert.equal(byTurn[1].btwId, 'b0')
  assert.deepEqual(byTurn[1].btwIds, ['b0'])
  assert.equal(byTurn[2].left, 36, '同 turn 多条也只有一个圆点、不横向排开')
  assert.equal(byTurn[2].top, 115)
  assert.equal(byTurn[2].count, 2, '同 turn 两个聚合为一个点')
  assert.deepEqual(byTurn[2].btwIds, ['b1', 'b2'], '按 anchorSeq 排好')
  assert.equal(byTurn[2].btwId, 'b2', '默认指向最新一条（悬停预览用）')
  assert.deepEqual(t.computeRailMarkers([], marks), [])
  assert.deepEqual(t.computeRailMarkers(items, []), [])
}

/* ── 5. findRailContext 只认当前会话的 Chat 根 ─────────────────────────── */
{
  const domA = makeFakeDom({ sessionId: 's1', marks: [{ label: '跳转到第 1 轮', index: 0 }] })
  const domB = makeFakeDom({ sessionId: 's2', marks: [{ label: '跳转到第 1 轮', index: 0 }] })
  const B = boot({ dom: domA })
  const t = B.exports.__test
  const doc = {
    querySelectorAll(selector) {
      if (selector === '[data-conversation-content]') return [domB.root, domA.root]
      if (selector === 'nav[class*="_frame"]') return [domB.nav, domA.nav]
      return []
    },
  }
  const hit = t.findRailContext(doc, 's1')
  assert.equal(hit?.nav, domA.nav, '按 data-conversation-session 精确圈定当前会话')
  assert.equal(t.findRailContext(doc, 's3'), undefined, '当前会话没有轨时不回退到其他会话的轨')
}

/* ── 6. BtwDock 把 anchorTurn 发布到总线；BtwRail 渲染并对齐官方 mark ───── */
{
  const dom = makeFakeDom({
    sessionId: 's1',
    marks: [
      { label: '跳转到第 1 轮', index: 0, rect: { left: 12, top: 100, width: 28, height: 10 } },
      { label: '跳转到第 2 轮', index: 1, rect: { left: 12, top: 110, width: 28, height: 10 } },
      { label: '跳转到第 3 轮', index: 2, rect: { left: 12, top: 120, width: 28, height: 10 } },
      { label: '跳转到第 4 轮', index: 3, rect: { left: 12, top: 170, width: 28, height: 10 } }, // 轨道可视区外
    ],
  })
  const B = boot({ dom, raf: true })
  const t = B.exports.__test
  const outline = [{ turn: 1, seq: 0 }, { turn: 2, seq: 10 }, { turn: 3, seq: 20 }, { turn: 4, seq: 30 }]
  const nodes = [
    node('b1', 11, 'answer', '问题一'),
    node('b2', 12, 'running', '问题二'),
    node('b3', 25, 'answer', '问题三'),
    node('b4', 31, 'answer', '问题四'), // 锚定 turn 4，但 mark 被虚拟化/裁剪 → 不应显示
  ]
  const chat = {
    nodes: new Map(nodes.map(n => [n.data.btwId, n])),
    navigation: { items: () => [] },
  }
  const snapshot = { views: new Map([['chat', chat]]) }
  const useConversation = selector => selector(snapshot)
  const useProjection = key => (key === 'turnOutline' ? outline : undefined)

  // 先挂 dock，让总线拿到 items/sessionId/turns/anchorTurn
  const probed = B.dock.component({ sessionId: 's1', useConversation, useProjection })
  const runtimeDock = B.runtime.mount(probed.type, { sessionId: 's1', useConversation, useProjection })
  assert.deepEqual(B.api.list().map(i => [i.btwId, i.anchorTurn]), [
    ['b1', 2], ['b2', 2], ['b3', 3], ['b4', 4],
  ])
  assert.equal(t.BTW_BUS.sessionId, 's1')
  assert.deepEqual(t.BTW_BUS.turns.map(x => x.turn), [1, 2, 3, 4])

  // 侧边节点浮层
  const rail = B.overlay.component
  const runtimeRail = B.runtime.mount(rail, {})
  const tree = runtimeRail.settled()
  const nodesOut = collect(tree)
  const buttons = nodesOut.filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.deepEqual(buttons.map(b => b.props['data-dsh-btw-marker']).sort(), ['b2', 'b3'], '每个 turn 一个圆点；b4 在轨道可视区外')
  const turn2 = buttons.find(b => b.props['data-dsh-btw-turn'] === 2)
  const turn3 = buttons.find(b => b.props['data-dsh-btw-turn'] === 3)
  assert.equal(turn2.props['data-dsh-btw-count'], 2, '同一 turn 两个旁支也只有一个点')
  assert.equal(turn3.props['data-dsh-btw-count'], 1)
  assert.equal(turn2.props.style.left, 36, '圆点贴进官方 mark 右端留白（right-4）')
  assert.equal(turn2.props.style.top, 115, 'turn 2 行中心')
  assert.equal(turn3.props.style.left, 36)
  assert.equal(turn3.props.style.top, 125, 'turn 3 中心 125')
  assert.ok(turn2.props.className.includes('is-running'), '组内有 running 时脉冲标记')
  assert.ok(!turn3.props.className.includes('is-running'))
  assert.equal(turn2.props['aria-label'], '旁支问答（第 2 轮，共 2 条）：问题二')
  assert.equal(turn2.props['aria-haspopup'], 'menu', '多条点：先弹列表')
  assert.equal(turn3.props['aria-haspopup'], undefined, '单条点：直接打开')
  assert.deepEqual(collect(turn2.props.children), [], '不渲染数字角标')

  // hover 预览
  turn2.props.onPointerEnter()
  const preview = collect(runtimeRail.settled()).find(n => n.props?.['data-dsh-btw-preview'] === 'b2')
  assert.ok(preview, 'hover 时显示旁支预览')
  const previewText = JSON.stringify(preview.props.children)
  assert.ok(previewText.includes('问题二'), '预览显示该 turn 最新一条的提问文本')
  assert.ok(previewText.includes('×2') || previewText.includes('共 2 条'), '预览标出该 turn 有 2 条旁支')
  assert.ok(!previewText.includes('问题三'), '预览只属于 hover 的那一个圆点')

  // 多条：第一次点击先弹出列表选项，再点列表里的一条才打开浮条
  turn2.props.onClick()
  assert.equal(B.api.selected(), undefined, '多条时第一次点击只展开列表')
  const menu = collect(runtimeRail.settled()).find(n => n.props?.['data-dsh-btw-menu'] === 2)
  assert.ok(menu, '点击多条圆点弹出列表选项')
  const menuItems = collect(menu).filter(n => n.props?.['data-dsh-btw-menu-item'] !== undefined)
  assert.deepEqual(menuItems.map(n => n.props['data-dsh-btw-menu-item']), ['b2', 'b1'], '列表按最新在前列出该 turn 全部旁支')
  menuItems.find(n => n.props['data-dsh-btw-menu-item'] === 'b1').props.onClick()
  assert.equal(B.api.selected(), 'b1', '在列表里再点一条直接打开浮条对应条目')
  assert.equal(t.BTW_BUS.displayedId, 'b1', '浮条实际展示的条目同步到总线')
  assert.equal(collect(runtimeRail.settled()).find(n => n.props?.['data-dsh-btw-menu'] !== undefined), undefined, '选中后列表收起')
  const activeAfter = collect(runtimeRail.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.ok(activeAfter.find(b => b.props['data-dsh-btw-turn'] === 2).props.className.includes('is-active'), '浮条显示同 turn 任一条时圆点高亮')
  assert.ok(activeAfter.find(b => b.props['data-dsh-btw-turn'] === 2).props['aria-current'] === 'true')
  assert.ok(!activeAfter.find(b => b.props['data-dsh-btw-turn'] === 3).props.className.includes('is-active'))

  // 单条：点击圆点直接打开
  turn3.props.onClick()
  assert.equal(B.api.selected(), 'b3', '单条圆点点击直接打开')
  assert.equal(t.BTW_BUS.displayedId, 'b3')
  const activeAfterSingle = collect(runtimeRail.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.ok(activeAfterSingle.find(b => b.props['data-dsh-btw-turn'] === 3).props.className.includes('is-active'))
  assert.ok(!activeAfterSingle.find(b => b.props['data-dsh-btw-turn'] === 2).props.className.includes('is-active'))

  // 叉掉浮条 → 高亮清空；再点圆点打开列表选一条能重新展开并恢复高亮
  const closeBtn = collect(runtimeDock.settled()).find(n => typeof n.props?.title === 'string' && n.props.title.startsWith('关闭'))
  closeBtn.props.onClick()
  assert.equal(runtimeDock.settled(), null, '关闭后浮条不显示')
  const afterClose = collect(runtimeRail.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.ok(afterClose.every(n => !n.props.className.includes('is-active')), '浮条收起后圆点不再高亮')
  turn2.props.onClick()
  const menuAgain = collect(runtimeRail.settled()).find(n => n.props?.['data-dsh-btw-menu'] === 2)
  assert.ok(menuAgain, '关闭浮条后仍可再开列表')
  collect(menuAgain).find(n => n.props?.['data-dsh-btw-menu-item'] === 'b2').props.onClick()
  assert.equal(B.api.selected(), 'b2')
  const afterReopen = collect(runtimeRail.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.ok(afterReopen.find(b => b.props['data-dsh-btw-turn'] === 2).props.className.includes('is-active'), '从列表选一条能重开并高亮')

  // 官方轨 DOM 没被修改：几何/属性读取前后样式与 className 不变
  assert.ok(!dom.nav.style)
  assert.ok(!dom.nav.className)

  // 卸载取消 RAF（不留下悬挂的动画帧循环）
  runtimeRail.unmount()
  runtimeDock.unmount()
}

/* ── 7. 官方轨隐藏 / 不存在时不显示任何标记 ─────────────────────────────── */
{
  const dom = makeFakeDom({ sessionId: 's1', marks: [{ label: '跳转到第 1 轮', index: 0 }], displayed: false })
  const B = boot({ dom })
  const t = B.exports.__test
  const outline = [{ turn: 1, seq: 0 }]
  t.publishItems([node('b1', 1)], 's1', outline)
  const runtime = B.runtime.mount(B.overlay.component, {})
  const buttons = collect(runtime.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.deepEqual(buttons, [], '官方轨 display:none 时不画圆点')
  runtime.unmount()

  const dom2 = makeFakeDom({ sessionId: 's1', marks: [] })
  const B2 = boot({ dom: dom2 })
  B2.exports.__test.publishItems([node('b1', 1)], 's1', [{ turn: 1, seq: 0 }])
  const runtime2 = B2.runtime.mount(B2.overlay.component, {})
  const buttons2 = collect(runtime2.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.deepEqual(buttons2, [], '没有官方轨（<2 turns 未渲染）时不画圆点')
  runtime2.unmount()
}

/* ── 8. 未选中时浮条默认显示最新一条，圆点高亮必须跟浮条一致 ───────────── */
{
  const dom = makeFakeDom({
    sessionId: 's1',
    marks: [
      { label: '跳转到第 1 轮', index: 0, rect: { left: 12, top: 100, width: 28, height: 10 } },
      { label: '跳转到第 2 轮', index: 1, rect: { left: 12, top: 110, width: 28, height: 10 } },
    ],
  })
  const B = boot({ dom })
  const outline = [{ turn: 1, seq: 0 }, { turn: 2, seq: 10 }]
  const chat = {
    nodes: new Map([node('b1', 1), node('b2', 11)].map(n => [n.data.btwId, n])),
    navigation: { items: () => [] },
  }
  const useConversation = selector => selector({ views: new Map([['chat', chat]]) })
  const probed = B.dock.component({ sessionId: 's1', useConversation, useProjection: key => (key === 'turnOutline' ? outline : undefined) })
  const runtimeDock = B.runtime.mount(probed.type, { sessionId: 's1', useConversation, useProjection: key => (key === 'turnOutline' ? outline : undefined) })
  const runtimeRail = B.runtime.mount(B.overlay.component, {})
  assert.equal(B.exports.__test.BTW_BUS.displayedId, 'b2', '浮条默认显示最新一条 b2')
  const buttons = collect(runtimeRail.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  const b1 = buttons.find(b => b.props['data-dsh-btw-marker'] === 'b1')
  const b2 = buttons.find(b => b.props['data-dsh-btw-marker'] === 'b2')
  assert.ok(b2.props.className.includes('is-active'), '默认高亮最新一条 b2')
  assert.ok(!b1.props.className.includes('is-active'), '不误高亮 b1')
  runtimeRail.unmount()
  runtimeDock.unmount()
}

/* ── 9. host 全量历史：分页窗口外的旧旁支也出圆点，点开能显示历史答案 ──── */
{
  const dom = makeFakeDom({
    sessionId: 's1',
    marks: [
      { label: '跳转到第 1 轮', index: 0, rect: { left: 12, top: 100, width: 28, height: 10 } },
      { label: '跳转到第 2 轮', index: 1, rect: { left: 12, top: 110, width: 28, height: 10 } },
      { label: '跳转到第 3 轮', index: 2, rect: { left: 12, top: 120, width: 28, height: 10 } },
    ],
  })
  const outline = [{ turn: 1, seq: 0 }, { turn: 2, seq: 10 }, { turn: 3, seq: 20 }]
  // 已加载窗口里只有 turn 3 的新旁支 b3；b1/b2 在分页窗口外的历史里。
  const loadedNode = node('b3', 25, 'answer', '问题三')
  const chat = { nodes: new Map([['b3', loadedNode]]), navigation: { items: () => [] } }
  const remotePayload = {
    items: [
      { btwId: 'b1', anchorSeq: 11, question: '旧问题一', status: 'answer', answer: '旧答案一', startedAt: 111, elapsedMs: 100 },
      { btwId: 'b2', anchorSeq: 12, question: '旧问题二', status: 'answer', answer: '旧答案二', startedAt: 112, elapsedMs: 200 },
    ],
  }
  const calls = []
  const originalFetch = globalThis.fetch
  globalThis.fetch = async (url) => {
    calls.push(String(url))
    return { ok: true, json: async () => remotePayload }
  }
  const B = boot({ dom, origin: 'https://example.test' })
  const useConversation = selector => selector({ views: new Map([['chat', chat]]) })
  const useProjection = key => (key === 'turnOutline' ? outline : undefined)
  const probed = B.dock.component({ sessionId: 's1', useConversation, useProjection })
  const dock = B.runtime.mount(probed.type, { sessionId: 's1', useConversation, useProjection })
  await new Promise(resolve => setTimeout(resolve, 0))
  assert.equal(calls.length, 1, '按当前 sessionId 拉取全量旁支历史')
  assert.ok(calls[0].includes('/plugins/dsh-btw/api/rail?sessionId=s1'))
  assert.deepEqual(B.api.list().map(i => [i.btwId, i.anchorTurn]), [['b1', 2], ['b2', 2], ['b3', 3]])
  assert.ok(
    collect(dock.settled()).some(n => n.props?.className === 'dsh-btw-q' && String(n.props.children).includes('问题三')),
    '默认浮条仍只跟随已加载窗口里的最新旁支，不因历史拉取凭空弹出旧浮条',
  )
  const rail = B.runtime.mount(B.overlay.component, {})
  const buttons = collect(rail.settled()).filter(n => n.props?.['data-dsh-btw-marker'] !== undefined)
  assert.deepEqual(buttons.map(b => b.props['data-dsh-btw-turn']).sort(), [2, 3], '窗口外的旧旁支也显示在对应 turn')
  const turn2 = buttons.find(b => b.props['data-dsh-btw-turn'] === 2)
  assert.equal(turn2.props['data-dsh-btw-count'], 2, '历史 turn 2 的两条旁支聚合在一个圆点上')
  turn2.props.onClick()
  const menu = collect(rail.settled()).find(n => n.props?.['data-dsh-btw-menu'] === 2)
  assert.ok(menu, '点击历史圆点弹出历史旁支列表')
  const itemB1 = collect(menu).find(n => n.props?.['data-dsh-btw-menu-item'] === 'b1')
  assert.ok(itemB1)
  itemB1.props.onClick()
  assert.equal(B.api.selected(), 'b1')
  const dockNodes = collect(dock.settled())
  assert.ok(dockNodes.some(n => n.props?.className === 'dsh-btw-q' && String(n.props.children).includes('旧问题一')), '选中历史旁支后浮条显示其问题')
  assert.ok(dockNodes.some(n => n.props?.className === 'dsh-btw-a-body is-plain' && String(n.props.children).includes('旧答案一')), '并显示其历史答案')
  rail.unmount()
  dock.unmount()
  globalThis.fetch = originalFetch
}

/* ── 10. 源码级约束：不隐藏/不接管官方轨（dsh-node-nav 已下线，不引入） ────── */
{
  assert.ok(!/require\(\s*['"]dsh-node-nav|window\.__dshNodeNav/.test(source), 'client.js 不依赖已下线的 dsh-node-nav')
  assert.ok(!/installOfficialRailOverride|display\s*:\s*none\s*!important[^`]*_frame/.test(source), '不隐藏官方轨')
  assert.ok(!/\.style\.display\s*=\s*['"]none['"]/.test(source), '不强制写官方节点 display:none')
  assert.ok(source.includes("id: 'dsh-btw-rail'"), '通过 shell.overlay 注册自己的浮层')
}
