// 验证 dsh-btw client 半部的渲染接线：Markdown 路径 / 纯文本回退 / 宽度 CSS。
import fs from 'node:fs'
import assert from 'node:assert/strict'

const SRC = process.env.BTW_CLIENT ?? new URL('../lib/client.js', import.meta.url).pathname
const source = fs.readFileSync(SRC, 'utf8')

function makeReact() {
  return {
    createElement(type, props, ...children) {
      const flat = children.length === 0 ? undefined : children.length === 1 ? children[0] : children
      return { type, props: { ...(props ?? {}), ...(flat === undefined ? {} : { children: flat }) } }
    },
    memo: fn => fn,
    useState: init => [typeof init === 'function' ? init() : init, () => {}],
    useEffect: () => {},
    useMemo: fn => fn(),
    useRef: value => ({ current: value }),
    useCallback: fn => fn,
  }
}

function loadBundle({ primitives }) {
  let factory
  globalThis.window = { __ModuleLoader__: { load: handoff => { factory = handoff.factory } } }
  const React = makeReact()
  const loaded = (0, eval)(source)
  void loaded
  return factory(spec => {
    if (spec === 'react') return React
    if (spec === '@deepseek-ai/dsh-client-ui-primitives') {
      if (primitives === undefined) throw new Error('not seeded')
      return primitives
    }
    throw new Error('unexpected require: ' + spec)
  })
}

function MarkdownTextStub(props) { return { type: 'MarkdownTextStub', props } }
// shell 导出的 MarkdownText 是 memo() 包装过的对象组件（typeof === 'object'），
// 这里按真实形态打桩，避免只测到「函数形态」这种不存在的形状。
const memoMarkdown = { $$typeof: Symbol.for('react.memo'), displayName: 'MarkdownText', type: MarkdownTextStub }

function boot({ primitives }) {
  const exports = loadBundle({ primitives })
  const registered = []
  const ctx = {
    effect: fn => { fn() },
    uiConversation: { events: { register: () => () => {} } },
    slots: {
      inject: (_name, fn) => fn(),
      register: (spec, component) => { registered.push({ spec, component }); return () => {} },
    },
  }
  exports.apply(ctx)
  const dock = registered.find(entry => entry.spec.name === 'conversation.input.dock')
  assert.ok(dock, 'dock slot registered')
  return { dock: dock.component, registered }
}

function snapshotOf(data) {
  return {
    views: new Map([['chat', {
      nodes: new Map([['n1', {
        kind: 'btw', anchorSeq: 1, data: { btwId: 'b1', question: '这是什么？', ...data },
      }]]),
    }]]),
  }
}

const useConversationFor = data => (selector) => selector(snapshotOf(data))

function collect(node, out = [], depth = 0) {
  if (node === null || node === undefined || typeof node !== 'object' || depth > 20) return out
  if (Array.isArray(node)) { for (const item of node) collect(item, out, depth); return out }
  out.push(node)
  // 函数组件：把元素本身留下（用来识别 MarkdownText），再展开它渲染出的子树。
  if (typeof node.type === 'function') {
    collect(node.type(node.props ?? {}), out, depth + 1)
    return out
  }
  collect(node.props?.children, out, depth + 1)
  return out
}

// ---- 1. Markdown 路径 ----
const md = boot({ primitives: { MarkdownText: memoMarkdown } })
const tree = md.dock({ sessionId: 's1', useConversation: useConversationFor({ status: 'answer', answer: '**粗体** and `code`', elapsedMs: 1200 }) })
const nodes = collect(tree)
const dockRoot = nodes.find(n => n.props?.className === 'dsh-btw-dock')
assert.ok(dockRoot, 'renders .dsh-btw-dock')
const mdNode = nodes.find(n => n.type === memoMarkdown)
assert.ok(mdNode, 'answer goes through MarkdownText')
assert.equal(mdNode.props.text, '**粗体** and `code`', 'markdown source passed through verbatim')
const body = nodes.find(n => n.props?.className === 'dsh-btw-a-body')
assert.ok(body, 'markdown body wrapper has .dsh-btw-a-body')
assert.ok(!body.props.className.includes('is-plain'), 'markdown body is not the plain variant')
const label = nodes.find(n => n.props?.className === 'dsh-btw-a-label')
assert.equal(label?.props?.children, '答：', 'answer label kept outside the markdown body')

// ---- 2. 渲染器缺席时的回退 ----
const fallback = boot({ primitives: undefined })
const plainTree = fallback.dock({ sessionId: 's2', useConversation: useConversationFor({ status: 'answer', answer: 'line1\nline2' }) })
const plainNodes = collect(plainTree)
const plainBody = plainNodes.find(n => n.props?.className === 'dsh-btw-a-body is-plain')
assert.ok(plainBody, 'falls back to plain body without primitives')
assert.equal(plainBody.props.children, 'line1\nline2')

// ---- 3. loading / error 态不被 markdown 分支吃掉 ----
const runningTree = md.dock({ sessionId: 's3', useConversation: useConversationFor({ status: 'running' }) })
const runningNodes = collect(runningTree)
assert.ok(runningNodes.some(n => n.props?.className === 'dsh-btw-loading'), 'running state still shows loading text')
assert.ok(!runningNodes.some(n => n.type === memoMarkdown), 'running state renders no markdown body')

const errorTree = md.dock({ sessionId: 's4', useConversation: useConversationFor({ status: 'error', error: 'boom' }) })
const errorNodes = collect(errorTree)
const errorRoot = errorNodes.find(n => typeof n.props?.className === 'string' && n.props.className.includes('dsh-btw-a is-error'))
assert.ok(errorRoot, 'error state keeps is-error styling')
assert.ok(errorNodes.some(n => n.props?.className === 'dsh-btw-a-body is-plain' && n.props.children === 'boom'), 'error uses plain body')

// ---- 4. 宽度 CSS：收窄到正文列 + 居中 ----
const cssStart = source.indexOf('const CSS = `') + 'const CSS = `'.length
const css = source.slice(cssStart, source.indexOf('\n`\n', cssStart))
assert.ok(/\.dsh-btw-dock\s*\{[^}]*max-width:\s*var\(--dsh-chat-content-width/.test(css), 'dock caps at the transcript column width')
assert.ok(/\.dsh-btw-dock\s*\{[^}]*margin:\s*0 auto/.test(css), 'dock is centered')
assert.ok(/\.dsh-btw-dock\s*\{[^}]*box-sizing:\s*border-box/.test(css), 'dock width includes padding/border')
assert.ok(!/\.dsh-btw-a\s*\{[^}]*white-space:\s*pre-wrap/.test(css), 'markdown answer body no longer forces pre-wrap')

console.log('OK: 4 groups of client-side assertions passed')