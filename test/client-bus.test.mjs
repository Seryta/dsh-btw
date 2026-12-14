import fs from 'node:fs'
import assert from 'node:assert/strict'

const SRC = new URL('../lib/client.js', import.meta.url).pathname
const source = fs.readFileSync(SRC, 'utf8')

/* 迷你 hook 运行时：单实例、deps 变化重跑 effect、支持从外部换 props 触发重渲染。 */
function createRuntime() {
  const state = []
  const depSlots = []
  const cleanups = []
  let index = 0
  let effects = []
  let instance = null
  let last = null
  let props = null
  const React = {
    createElement(type, p, ...children) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(p ?? {}), ...(flat === undefined ? {} : { children: flat }) } }
    },
    memo: f => f,
    useState(initial) {
      const i = index++
      if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial
      const set = value => { state[i] = typeof value === 'function' ? value(state[i]) : value; rerender() }
      return [state[i], set]
    },
    useEffect(fn, deps) {
      const i = index++
      const prev = depSlots[i]
      const same = prev !== undefined && deps !== undefined && prev.length === deps.length && deps.every((d, k) => Object.is(d, prev[k]))
      if (same) return
      depSlots[i] = deps
      effects.push({ fn, i })
    },
    useRef(value) { const i = index++; if (!(i in state)) state[i] = { current: value }; return state[i] },
  }
  function rerender() { if (instance !== null) instance() }
  return {
    React,
    mount(component, initialProps) {
      props = initialProps
      const run = () => {
        index = 0
        effects = []
        const out = component(props)
        last = out
        for (const { fn, i } of effects) {
          if (typeof cleanups[i] === 'function') cleanups[i]()
          const cleanup = fn()
          cleanups[i] = typeof cleanup === 'function' ? cleanup : undefined
        }
        return out
      }
      instance = run
      return run()
    },
    update(patch) { props = { ...props, ...patch }; rerender() },
    settled() { return last },
  }
}

/** 同一个 tab 的 sessionStorage：收起状态按会话持久化，跨 boot 共享。 */
const STORAGE = new Map()

function boot(nodes, { primitives } = {}) {
  let factory
  const runtime = createRuntime()
  globalThis.window = {
    __ModuleLoader__: { load: h => { factory = h.factory } },
    sessionStorage: {
      getItem: key => (STORAGE.has(key) ? STORAGE.get(key) : null),
      setItem: (key, value) => { STORAGE.set(key, String(value)) },
      removeItem: key => { STORAGE.delete(key) },
    },
  }
  new Function(source)()
  const exports = factory(spec => {
    if (spec === 'react') return runtime.React
    if (spec === '@deepseek-ai/dsh-client-ui-primitives') {
      if (primitives === undefined) throw new Error('not seeded')
      return primitives
    }
    throw new Error('unexpected require: ' + spec)
  })
  const registered = []
  exports.apply({
    effect: fn => fn(),
    uiConversation: { events: { register: () => () => {} } },
    slots: { inject: (_n, fn) => fn(), register: (spec, component) => { registered.push({ spec, component }); return () => {} } },
  })
  // 注册的是「按会话重挂」的包装层；测试直接挂内层组件（hooks 才会真跑）。
  let dock = registered.find(e => e.spec.name === 'conversation.input.dock').component
  const probe = dock({ sessionId: 'probe', useConversation: () => null })
  if (probe !== null && typeof probe === 'object' && typeof probe.type === 'function') dock = probe.type
  const api = globalThis.window.__dshBtw
  const useConversation = selector => selector({ views: new Map([['chat', { nodes: new Map(nodes.map(n => [n.data.btwId, n])) }]]) })
  runtime.mount(dock, { sessionId: 's1', useConversation })
  return { runtime, api, dock, nodes }
}

const node = (btwId, anchorSeq, status = 'answer') => ({ kind: 'btw', anchorSeq, data: { btwId, question: '问题 ' + btwId, status, startedAt: anchorSeq * 1000 } })
const collect = (n, out = []) => {
  if (n === null || n === undefined || typeof n !== 'object') return out
  if (Array.isArray(n)) { n.forEach(x => collect(x, out)); return out }
  out.push(n)
  if (typeof n.type === 'function') { collect(n.type(n.props ?? {}), out); return out }
  collect(n.props?.children, out)
  return out
}
const question = tree => collect(tree).filter(n => n.props?.className === 'dsh-btw-q').map(n => n.props.children).join('|')

// ── 1. window 契约就位 ──
const A = boot([node('b1', 3), node('b2', 7)], { primitives: { MarkdownText: { $$typeof: Symbol.for('react.memo'), type: p => ({ type: 'md', props: p }) } } })
assert.equal(typeof A.api, 'object')
assert.equal(A.api.version, 1)

// ── 2. 渲染即发布快照 ──
const published = A.api.list()
assert.deepEqual(published.map(b => b.btwId), ['b1', 'b2'])
assert.deepEqual(published.map(b => b.anchorSeq), [3, 7])
assert.equal(published[0].question, '问题 b1')

// ── 3. 默认展示最新一条 ──
assert.equal(question(A.runtime.settled()), '问：问题 b2')

// ── 4. 右侧菱形 = api.open(id)：切到那一条；叉掉后再点同一条能重开 ──
A.api.open('b1')
assert.equal(question(A.runtime.settled()), '问：问题 b1')
const closeButton = () => collect(A.runtime.settled()).find(n => typeof n.props?.title === 'string' && n.props.title.startsWith('关闭'))
closeButton().props.onClick()
assert.equal(question(A.runtime.settled()), '', '叉掉后浮条消失')
A.api.open('b1')
assert.equal(question(A.runtime.settled()), '问：问题 b1', '再点同一条能重新展开')

// ── 5. ‹ › 与右侧轨共用选中链路 ──
const pager = title => collect(A.runtime.settled()).find(n => n.props?.title === title)
pager('下一条').props.onClick()
assert.equal(question(A.runtime.settled()), '问：问题 b2')
assert.equal(A.api.selected(), 'b2')
pager('上一条').props.onClick()
assert.equal(question(A.runtime.settled()), '问：问题 b1')

// ── 6. 新增：停在旧的一条时来了新问答，浮条必须自动跟到最新（2026-11-05 反馈）──
A.api.open('b1')
assert.equal(question(A.runtime.settled()), '问：问题 b1')
const withNew = [node('b1', 3), node('b2', 7), node('b3', 11, 'running')]
A.runtime.update({ useConversation: sel => sel({ views: new Map([['chat', { nodes: new Map(withNew.map(n => [n.data.btwId, n])) }]]) }) })
assert.equal(question(A.runtime.settled()), '问：问题 b3', '新问答到达后自动展示最新一条')
assert.equal(A.api.selected(), 'b3', '选中态同时跟到最新（右侧菱形高亮不错位）')

// ── 7. 同一条状态从 running 变 answer（条目数不变）不应打断当前选择 ──
A.api.open('b2')
const patched = [node('b1', 3), node('b2', 7), node('b3', 11, 'answer')]
A.runtime.update({ useConversation: sel => sel({ views: new Map([['chat', { nodes: new Map(patched.map(n => [n.data.btwId, n])) }]]) }) })
assert.equal(question(A.runtime.settled()), '问：问题 b2', '条目数没变时保持用户选择')

// ── 8. subscribe / 退订 ──
let hits = 0
const off = A.api.subscribe(() => { hits += 1 })
A.api.open('b1')
assert.equal(hits, 1)
off()
A.api.open('b2')
assert.equal(hits, 1)

// ── 9. 空会话清空快照 ──
const B = boot([])
assert.equal(B.api.list().length, 0)

// ── 10. 收起后切换会话再回来，保持收起（2026-11-05 反馈：切会话总是弹回最新一条）──
const viewOf = nodes => sel => sel({ views: new Map([['chat', { nodes: new Map(nodes.map(n => [n.data.btwId, n])) }]]) })
const nodeC = [node('c1', 3)]
const nodeD = [node('d1', 5)]
const S = (() => {
  STORAGE.clear()
  let factory
  const runtime = createRuntime()
  globalThis.window = {
    __ModuleLoader__: { load: h => { factory = h.factory } },
    sessionStorage: {
      getItem: key => (STORAGE.has(key) ? STORAGE.get(key) : null),
      setItem: (key, value) => { STORAGE.set(key, String(value)) },
      removeItem: key => { STORAGE.delete(key) },
    },
  }
  new Function(source)()
  const exports = factory(spec => {
    if (spec === 'react') return runtime.React
    throw new Error('unexpected require: ' + spec)
  })
  const registered = []
  exports.apply({
    effect: fn => fn(),
    uiConversation: { events: { register: () => () => {} } },
    slots: { inject: (_n, fn) => fn(), register: (spec, component) => { registered.push({ spec, component }); return () => {} } },
  })
  let dock = registered.find(e => e.spec.name === 'conversation.input.dock').component
  const probe = dock({ sessionId: 'probe', useConversation: () => null })
  if (probe !== null && typeof probe === 'object' && typeof probe.type === 'function') dock = probe.type
  runtime.mount(dock, { sessionId: 's1', useConversation: viewOf(nodeC) })
  return { runtime }
})()
const closeNow = () => collect(S.runtime.settled()).find(n => typeof n.props?.title === 'string' && n.props.title.startsWith('关闭')).props.onClick()

assert.equal(question(S.runtime.settled()), '问：问题 c1', 's1 默认显示自己的旁支')
closeNow()
assert.equal(question(S.runtime.settled()), '', 's1 收起后不显示')
S.runtime.update({ sessionId: 's2', useConversation: viewOf(nodeD) })
assert.equal(question(S.runtime.settled()), '问：问题 d1', '切到 s2 显示 s2 自己的旁支')
S.runtime.update({ sessionId: 's1', useConversation: viewOf(nodeC) })
assert.equal(question(S.runtime.settled()), '', '切回 s1：已收起的那条不能自己弹回来')

console.log('OK: bus 契约 10 组断言通过')