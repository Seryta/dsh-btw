/**
 * dsh-btw — 旁支问答（/btw）client 半部。
 *
 * 零构建手写 bundle（与 dsh-node-nav / dsh-file-guard 同款形态）：
 * - 注册一个 target=chat 的 Conversation Definition，把 plugin:dsh-btw/* 日志记录
 *   折成隐藏节点（不占聊天流），只作为浮条的数据源；
 * - 注册 conversation.input.dock，在当前会话输入框上方渲染可关闭的「旁支问答」
 *   浮条：跑动中显示加载态，完成后显示回答，可 ‹ › 翻历史、× 关闭；
 * - 新问答到达时自动重新打开（与 pi 的 /btw 面板一致）。
 *
 * 所有记录都是 log-only 的 plugin record，不进模型上下文；client 只读展示。
 */
window.__ModuleLoader__.load({
  id: 'dsh-btw',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const React = require('react')
    const h = React.createElement

    /**
     * 正文同款 Markdown 渲染器：shell 把 client primitives 作为静态模块塞进
     * 模块表，插件的 require 能同步取到。取不到（旧 shell）就返回 undefined，
     * 浮条退回纯文本，不因为渲染器缺席炸掉。
     */
    function loadMarkdownText() {
      try {
        const primitives = require('@deepseek-ai/dsh-client-ui-primitives')
        if (primitives === null || typeof primitives !== 'object') return undefined
        const candidate = primitives.MarkdownText
        // shell 里导出的是 memo() 包装过的组件 —— typeof 是 'object' 而不是
        // 'function'，只认函数会把渲染器判成缺席、退回纯文本。
        if (candidate === null || candidate === undefined) return undefined
        const kind = typeof candidate
        return kind === 'function' || kind === 'object' ? candidate : undefined
      } catch {
        return undefined
      }
    }

    const MarkdownText = loadMarkdownText()

    const START = 'plugin:dsh-btw/start'
    const END = 'plugin:dsh-btw/end'
    const REOPEN = 'plugin:dsh-btw/reopen'
    const NODE_KIND = 'btw'
    const CSS_ID = 'dsh-btw-style'

    /* 侧边节点轨旁支标记的布局常量（见下方 BtwRail）。 */
    /** 圆点中心距官方 mark 右缘的距离：贴进轨道右端留白，与 tick 末端相接，
        又留在官方 0..20px tick 主体的右侧；同一 turn 多个旁支也聚合为一个点。 */
    const RAIL_MARKER_INSET_PX = 4
    const RAIL_PREVIEW_WIDTH_PX = 260
    const RAIL_PREVIEW_HEIGHT_PX = 112
    const RAIL_PREVIEW_GAP_PX = 12
    const RAIL_EDGE_PAD_PX = 8
    const RAIL_MENU_WIDTH_PX = 280
    const RAIL_MENU_HEAD_PX = 26
    const RAIL_MENU_ITEM_PX = 52
    const RAIL_MENU_MAX_HEIGHT_PX = 320
    /** 官方轨不存在/被收起时的重试间隔（不常驻 60fps 测量）。 */
    const RAIL_RETRY_DELAY_MS = 250

    const EMPTY_TURNS = Object.freeze([])
    const EMPTY_MARKERS = Object.freeze([])

    const inject = ['uiConversation', 'slots']

    const CSS = `
/* 收窄到正文列：composerStack 是整宽容器，浮条若不自己收窄就会横向铺满
   整个会话区。宽度取 --dsh-chat-content-width（消息列宽，随拖拽列宽变化），
   窄屏时退化成输入卡同款左右 inset。 */
.dsh-btw-dock {
  box-sizing: border-box;
  flex: none;
  width: calc(100% - var(--dsh-composer-side-clearance, 16px) - var(--dsh-composer-side-clearance, 16px));
  max-width: var(--dsh-chat-content-width, 748px);
  margin: 0 auto;
  border: 1px solid rgba(127, 127, 127, 0.28);
  border-radius: 10px;
  background: rgba(127, 127, 127, 0.07);
  padding: 9px 11px 8px;
  font-size: 12.5px;
  line-height: 1.55;
  color: inherit;
}
.dsh-btw-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 20px;
}
.dsh-btw-title {
  font-weight: 600;
  letter-spacing: 0.02em;
}
.dsh-btw-meta {
  color: rgba(127, 127, 127, 0.95);
  font-size: 11.5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-btw-actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
}
.dsh-btw-actions button {
  border: 0;
  background: transparent;
  color: inherit;
  opacity: 0.65;
  cursor: pointer;
  font: inherit;
  line-height: 1;
  padding: 3px 5px;
  border-radius: 5px;
}
.dsh-btw-actions button:hover:not(:disabled) {
  opacity: 1;
  background: rgba(127, 127, 127, 0.18);
}
.dsh-btw-actions button:disabled {
  opacity: 0.25;
  cursor: default;
}
.dsh-btw-q {
  margin-top: 5px;
  font-weight: 500;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dsh-btw-a {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  margin-top: 4px;
  max-height: 320px;
  overflow: auto;
  overflow-wrap: anywhere;
}
.dsh-btw-a-label {
  flex: none;
  opacity: 0.75;
}
/* 回答体走 MarkdownText（正文同款渲染器）。块元素自带 16px 外边距，这里只
   裁掉首尾两条，浮条上下不会空出一截。 */
.dsh-btw-a-body {
  flex: 1 1 auto;
  min-width: 0;
}
.dsh-btw-a-body.is-plain {
  white-space: pre-wrap;
}
.dsh-btw-a-body > div > :first-child {
  margin-top: 0;
}
.dsh-btw-a-body > div > :last-child {
  margin-bottom: 0;
}
.dsh-btw-a.is-error {
  color: #c0392b;
}
.dsh-btw-loading {
  color: rgba(127, 127, 127, 0.95);
}
.dsh-btw-loading::after {
  content: '…';
  animation: dsh-btw-pulse 1.2s ease-in-out infinite;
}
@keyframes dsh-btw-pulse {
  0%, 100% { opacity: 0.2; }
  50% { opacity: 1; }
}
/* ── 官方侧边节点轨旁的旁支标记 ─────────────────────────────────────────
   官方 TurnNavigator 的 DOM/样式/交互一律不动；这里只是 shell.overlay
   里的一层 fixed 按钮，读取官方 mark 的几何位置来对齐。容器整体不吃
   指针事件（shell.overlay 的直系子元素默认 auto，必须显式关掉），
   只有按钮自己接管点击/预览。 */
.dsh-btw-rail {
  position: fixed;
  inset: 0;
  pointer-events: none;
}
.dsh-btw-marker {
  position: fixed;
  box-sizing: border-box;
  width: 10px;
  height: 10px;
  padding: 0;
  margin: 0;
  border: 0;
  border-radius: 50%;
  background: transparent;
  cursor: pointer;
  pointer-events: auto;
  transform: translate(-50%, -50%);
  -webkit-tap-highlight-color: transparent;
}
.dsh-btw-marker::before {
  position: absolute;
  top: 50%;
  left: 50%;
  width: 6px;
  height: 6px;
  margin: -3px 0 0 -3px;
  border-radius: 50%;
  background: rgba(20, 184, 166, 0.95);
  content: '';
  transition: transform 140ms ease, background-color 140ms ease, box-shadow 140ms ease;
}
.dsh-btw-marker:hover::before,
.dsh-btw-marker:focus-visible::before {
  background: rgb(13, 148, 136);
  box-shadow: 0 0 0 2px rgba(20, 184, 166, 0.32);
  transform: scale(1.25);
}
.dsh-btw-marker.is-active::before {
  background: rgb(15, 118, 110);
  box-shadow: 0 0 0 2px rgba(20, 184, 166, 0.5);
}
body[data-ds-dark-theme] .dsh-btw-marker::before {
  background: rgba(45, 212, 191, 0.95);
}
body[data-ds-dark-theme] .dsh-btw-marker:hover::before,
body[data-ds-dark-theme] .dsh-btw-marker:focus-visible::before {
  background: rgb(94, 234, 212);
  box-shadow: 0 0 0 2px rgba(45, 212, 191, 0.35);
}
body[data-ds-dark-theme] .dsh-btw-marker.is-active::before {
  background: rgb(45, 212, 191);
  box-shadow: 0 0 0 2px rgba(94, 234, 212, 0.5);
}
.dsh-btw-marker.is-running::before {
  animation: dsh-btw-rail-pulse 1.2s ease-in-out infinite;
}
@keyframes dsh-btw-rail-pulse {
  0%, 100% { opacity: 0.45; }
  50% { opacity: 1; }
}
.dsh-btw-marker:focus-visible {
  outline: 2px solid rgba(20, 184, 166, 0.7);
  outline-offset: 1px;
}
.dsh-btw-rail-backdrop {
  position: fixed;
  inset: 0;
  pointer-events: auto;
}
.dsh-btw-rail-menu {
  position: fixed;
  box-sizing: border-box;
  width: 280px;
  max-height: min(320px, calc(100dvh - 16px));
  padding: 5px;
  overflow: auto;
  border: 0;
  border-radius: var(--dsw-radius-lg, 10px);
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, rgba(30, 30, 30, 0.96));
  box-shadow: var(--dsw-elevation-panel, 0 8px 24px rgba(0, 0, 0, 0.25));
  pointer-events: auto;
  font-size: 12px;
  line-height: 1.45;
}
.dsh-btw-rail-menu-head {
  padding: 3px 6px 4px;
  color: var(--dsw-alias-label-caption, rgba(127, 127, 127, 0.95));
  font-size: 11px;
}
.dsh-btw-rail-menu-item {
  display: flex;
  flex-direction: column;
  gap: 2px;
  box-sizing: border-box;
  width: 100%;
  padding: 5px 6px;
  border: 0;
  border-radius: var(--dsw-radius-sm, 6px);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}
.dsh-btw-rail-menu-item:hover,
.dsh-btw-rail-menu-item:focus-visible,
.dsh-btw-rail-menu-item.is-active {
  background: var(--dsw-alias-interactive-bg-hover, rgba(127, 127, 127, 0.16));
  outline: none;
}
.dsh-btw-rail-menu-q {
  display: -webkit-box;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 2;
  overflow-wrap: anywhere;
}
.dsh-btw-rail-menu-meta {
  color: var(--dsw-alias-label-caption, rgba(127, 127, 127, 0.95));
  font-size: 10.5px;
}
.dsh-btw-rail-preview {
  position: fixed;
  box-sizing: border-box;
  width: 260px;
  padding: 9px 11px;
  border: 0;
  border-radius: var(--dsw-radius-lg, 10px);
  color: var(--dsw-alias-label-primary, inherit);
  background: var(--dsw-alias-bg-layer-1, rgba(30, 30, 30, 0.96));
  box-shadow: var(--dsw-elevation-panel, 0 8px 24px rgba(0, 0, 0, 0.25));
  pointer-events: none;
  font-size: 12px;
  line-height: 1.5;
}
.dsh-btw-rail-preview-title {
  color: rgb(13, 148, 136);
  font-size: 11.5px;
  font-weight: 600;
  letter-spacing: 0.02em;
}
body[data-ds-dark-theme] .dsh-btw-rail-preview-title {
  color: rgb(94, 234, 212);
}
.dsh-btw-rail-preview-q {
  display: -webkit-box;
  margin-top: 3px;
  overflow: hidden;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
  overflow-wrap: anywhere;
}
.dsh-btw-rail-preview-meta {
  margin-top: 4px;
  color: var(--dsw-alias-label-caption, rgba(127, 127, 127, 0.95));
  font-size: 11px;
}
@media (prefers-reduced-motion: reduce) {
  .dsh-btw-marker::before,
  .dsh-btw-marker.is-running::before,
  .dsh-btw-rail-preview {
    transition: none;
    animation: none;
  }
}
/* /btw 的 command 生命周期行不进入聊天流：内容由浮条展示。 */
div:has(> [data-dsh-btw-command]) {
  display: none !important;
}
`

    /** @param {unknown} value */
    function asRecord(value) {
      return value !== null && typeof value === 'object' && !Array.isArray(value) ? value : undefined
    }

    /** @param {unknown} value */
    function asString(value) {
      return typeof value === 'string' && value.length > 0 ? value : undefined
    }

    /** @param {unknown} value */
    function asNumber(value) {
      return typeof value === 'number' && Number.isFinite(value) ? value : undefined
    }

    /** 非负安全整数（turn / seq / data-index 的取值域）。 */
    function asIndex(value) {
      const number = asNumber(value)
      return number !== undefined && Number.isSafeInteger(number) && number >= 0 ? number : undefined
    }

    /* ── 旁支 → turn 的锚定 ──────────────────────────────────────────────
       官方侧边节点轨的 mark 按 turn 排列；旁支节点只带自己开始时的 seq，
       需要换算成「它的 seq 落在哪个 turn 内」。turn 锚点来自两处：
       turnOutline 投影（turn/start 的 seq，优先）与已加载 chat 窗口的
       navigation.items()（按 anchorKey 找节点 anchorSeq，补全 outline 缺的
       turn）。两者按 turn 升序合并即可得到单调的 seq 表。 */

    /**
     * 合并 turn 锚点：outline 的 turn/start seq 优先，loaded 窗口补全。
     * @param {unknown} outline - `turnOutline` 投影值（wire 数据，防御性解包）。
     * @param {unknown} chat - Chat target 的 conversation snapshot。
     * @returns {ReadonlyArray<{ turn: number, seq: number }>} 按 turn 升序。
     */
    function collectTurnAnchors(outline, chat) {
      const byTurn = new Map()
      const outlineEntries = Array.isArray(outline) ? outline : EMPTY_TURNS
      for (const raw of outlineEntries) {
        const entry = asRecord(raw)
        const turn = asIndex(entry?.turn)
        const seq = asIndex(entry?.seq)
        if (turn === undefined || seq === undefined) continue
        byTurn.set(turn, seq)
      }
      const snapshot = asRecord(chat)
      const navigation = asRecord(snapshot?.navigation)
      let loaded
      try {
        loaded = navigation !== undefined && typeof navigation.items === 'function' ? navigation.items() : undefined
      } catch {
        loaded = undefined
      }
      if (Array.isArray(loaded)) {
        const nodes = asRecord(snapshot?.nodes)
        for (const raw of loaded) {
          const entry = asRecord(raw)
          const turn = asIndex(entry?.turn)
          const key = asString(entry?.anchorKey)
          if (turn === undefined || key === undefined || byTurn.has(turn)) continue
          let node
          try {
            node = nodes !== undefined && typeof nodes.get === 'function' ? nodes.get(key) : undefined
          } catch {
            node = undefined
          }
          const seq = asIndex(asRecord(node)?.anchorSeq)
          if (seq === undefined) continue
          byTurn.set(turn, seq)
        }
      }
      if (byTurn.size === 0) return EMPTY_TURNS
      const turns = []
      for (const [turn, seq] of byTurn) turns.push({ turn, seq })
      turns.sort((left, right) => left.turn - right.turn)
      return turns
    }

    /** turn 锚点表的轻量签名：发布时判断锚点是否真的变了。 */
    function turnAnchorsKey(turns) {
      let key = ''
      for (const entry of turns) key += `${entry.turn}:${entry.seq};`
      return key
    }

    /**
     * 最后一个 `seq <= anchorSeq` 的 turn；早于第一个 turn 时返回 undefined。
     * @param {unknown} anchorSeq - 旁支节点的事件 seq。
     * @param {unknown} turns - collectTurnAnchors 的结果。
     */
    function anchorTurnFor(anchorSeq, turns) {
      const seq = asIndex(anchorSeq)
      if (seq === undefined || !Array.isArray(turns)) return undefined
      let anchor
      for (const raw of turns) {
        const entry = asRecord(raw)
        const turn = asIndex(entry?.turn)
        const startSeq = asIndex(entry?.seq)
        if (turn === undefined || startSeq === undefined) continue
        if (startSeq <= seq) anchor = turn
      }
      return anchor
    }

    /**
     * 从官方 mark 的 aria-label 解析 turn 号。所有 locale 的
     * `chat.turnNavigation.jump/jumpLoad` 都带 `{ turn }`，取第一段数字即可。
     * @param {unknown} label
     */
    function parseTurnFromLabel(label) {
      if (typeof label !== 'string' || label.length === 0) return undefined
      const matched = /(\d+)/.exec(label)
      if (matched === null) return undefined
      const turn = Number(matched[1])
      return Number.isSafeInteger(turn) && turn >= 0 ? turn : undefined
    }

    /* ── 官方轨 DOM 读取 ────────────────────────────────────────────────
       只读几何，不写官方 DOM。哈希每次构建都变，所以只认跨构建稳定的
       `_frame` / `_mark` / `data-index` 后缀。 */

    /** @param {unknown} element */
    function readRect(element) {
      if (element === null || element === undefined || typeof element.getBoundingClientRect !== 'function') return undefined
      let raw
      try {
        raw = element.getBoundingClientRect()
      } catch {
        return undefined
      }
      const rect = asRecord(raw)
      if (!rect) return undefined
      const left = asNumber(rect.left) ?? 0
      const top = asNumber(rect.top) ?? 0
      const right = asNumber(rect.right)
      const bottom = asNumber(rect.bottom)
      const width = asNumber(rect.width) ?? (right === undefined ? undefined : right - left)
      const height = asNumber(rect.height) ?? (bottom === undefined ? undefined : bottom - top)
      if (width === undefined || height === undefined) return undefined
      return { left, top, width, height }
    }

    /** @param {unknown} element */
    function computedStyleOf(element) {
      if (typeof getComputedStyle !== 'function' || element === null || element === undefined) return undefined
      try {
        return asRecord(getComputedStyle(element))
      } catch {
        return undefined
      }
    }

    /** 元素是否真的画在屏幕上（官方轨窄屏/折叠时是 `display:none`）。 */
    function isDisplayed(element) {
      const style = computedStyleOf(element)
      if (style !== undefined && (style.display === 'none' || style.visibility === 'hidden')) return false
      const rect = readRect(element)
      return rect !== undefined && rect.width > 0 && rect.height > 0
    }

    /** 一个 nav 里的全部官方 mark 按钮（可能为空：虚拟窗口不含任何 mark）。 */
    function marksOf(nav) {
      if (nav === null || nav === undefined || typeof nav.querySelectorAll !== 'function') return []
      try {
        return Array.from(nav.querySelectorAll('button[class*="_mark"][data-index]'))
      } catch {
        return []
      }
    }

    /** 容器内第一个带 mark 的官方轨。 */
    function findRailNav(root) {
      if (root === null || root === undefined || typeof root.querySelectorAll !== 'function') return undefined
      let navs
      try {
        navs = Array.from(root.querySelectorAll('nav[class*="_frame"]'))
      } catch {
        navs = []
      }
      for (const nav of navs) {
        if (marksOf(nav).length > 0) return nav
      }
      return undefined
    }

    /**
     * 找当前会话的 Chat 根与官方轨。优先用
     * `[data-conversation-content][data-conversation-session="<id>"]` 精确圈定；
     * 老版本 shell 没有这组标记时退回文档里任意带 mark 的轨。
     * @param {unknown} doc
     * @param {unknown} sessionId
     */
    function findRailContext(doc, sessionId) {
      if (doc === null || doc === undefined || typeof doc.querySelectorAll !== 'function') return undefined
      let roots = []
      try {
        roots = Array.from(doc.querySelectorAll('[data-conversation-content]'))
      } catch {
        roots = []
      }
      const wanted = sessionId === undefined ? undefined : String(sessionId)
      let sawSessionScope = false
      for (const root of roots) {
        if (root === null || root === undefined || typeof root.getAttribute !== 'function') continue
        let bound
        try {
          bound = root.getAttribute('data-conversation-session')
        } catch {
          bound = undefined
        }
        if (bound !== null && bound !== undefined) sawSessionScope = true
        if (wanted === undefined ? bound === null || bound === undefined : bound === wanted) {
          const nav = findRailNav(root)
          if (nav !== undefined) return { root, nav }
        }
      }
      // 新版 DOM 已经能按会话区分时，绝不退回到别的会话的轨上。
      if (wanted !== undefined && sawSessionScope) return undefined
      let frames = []
      try {
        frames = Array.from(doc.querySelectorAll('nav[class*="_frame"]'))
      } catch {
        frames = []
      }
      for (const nav of frames) {
        if (marksOf(nav).length === 0) continue
        return { root: nav, nav }
      }
      return undefined
    }

    /** 官方轨本身是否可见（窄屏被 CSS 收起时整条不显示）。 */
    function isRailDisplayed(nav) {
      const style = computedStyleOf(nav)
      if (style !== undefined && (style.display === 'none' || style.visibility === 'hidden')) return false
      const rect = readRect(nav)
      return rect !== undefined && rect.width > 0 && rect.height > 0
    }

    /**
     * 读取当前可见的 mark。turn 号优先从 aria-label 解析；失败时按
     * data-index 映射到已发布的 turn 表（离线 DOM/测试替身用）。
     * @param {unknown} nav
     * @param {unknown} turns
     */
    function readVisibleMarks(nav, turns) {
      const marks = []
      const seen = new Set()
      // 官方轨自己会在 `.scroller` 里裁剪（overflow-y:auto + 上下渐隐），
      // 虚拟列表 overscan 渲染出来的 mark 可能已经落在可视区之外。浮层不在
      // 那个裁剪容器里，所以必须按官方可视区把那些 mark 过滤掉，否则圆点会
      // 飘到轨道外面。
      let clip
      try {
        const scroller = typeof nav.querySelector === 'function' ? nav.querySelector('[class*="_scroller"]') : null
        clip = scroller === null || scroller === undefined ? readRect(nav) : readRect(scroller)
      } catch {
        clip = readRect(nav)
      }
      for (const element of marksOf(nav)) {
        if (!isDisplayed(element)) continue
        let label
        let rawIndex
        try {
          label = element.getAttribute('aria-label')
          rawIndex = element.getAttribute('data-index')
        } catch {
          label = undefined
          rawIndex = undefined
        }
        let turn = parseTurnFromLabel(label)
        if (turn === undefined && rawIndex !== null && rawIndex !== undefined && rawIndex !== '') {
          const index = Number(rawIndex)
          if (Number.isSafeInteger(index) && index >= 0 && Array.isArray(turns)) {
            turn = asIndex(asRecord(turns[index])?.turn)
          }
        }
        const rect = readRect(element)
        if (turn === undefined || rect === undefined || seen.has(turn)) continue
        if (clip !== undefined) {
          const centerY = rect.top + rect.height / 2
          if (centerY < clip.top || centerY > clip.top + clip.height) continue
        }
        seen.add(turn)
        marks.push({ turn, left: rect.left, top: rect.top, width: rect.width, height: rect.height })
      }
      return marks
    }

    /**
     * 把旁支条目对齐到可见 mark：每个 turn 只画一个小圆点，中心贴在官方
     * mark 右端留白里（`mark.right - 4`，与 tick 末端相接），y 取 mark
     * 垂直中心。同一 turn 有多个旁支时也只有一个点，点里记录该 turn 全部
     * 条目（点击单条直接打开，多条先弹出列表再选）。
     * @param {unknown} items - BTW_BUS.items（含 anchorTurn）。
     * @param {unknown} marks - readVisibleMarks 的结果。
     */
    function computeRailMarkers(items, marks) {
      if (!Array.isArray(items) || items.length === 0 || !Array.isArray(marks) || marks.length === 0) return EMPTY_MARKERS
      const byTurn = new Map()
      for (const raw of marks) {
        const entry = asRecord(raw)
        const turn = asIndex(entry?.turn)
        const left = asNumber(entry?.left)
        const top = asNumber(entry?.top)
        const width = asNumber(entry?.width)
        const height = asNumber(entry?.height)
        if (turn === undefined || left === undefined || top === undefined || width === undefined || height === undefined) continue
        if (!byTurn.has(turn)) byTurn.set(turn, { left, top, width, height })
      }
      if (byTurn.size === 0) return EMPTY_MARKERS
      const groups = new Map()
      for (const raw of items) {
        const item = asRecord(raw)
        const btwId = asString(item?.btwId)
        const turn = asIndex(item?.anchorTurn)
        if (btwId === undefined || turn === undefined || !byTurn.has(turn)) continue
        if (!groups.has(turn)) groups.set(turn, [])
        groups.get(turn).push({ btwId, anchorSeq: asIndex(item?.anchorSeq) ?? 0 })
      }
      const markers = []
      for (const [turn, group] of groups) {
        const mark = byTurn.get(turn)
        group.sort((left, right) => left.anchorSeq - right.anchorSeq)
        const btwIds = group.map(entry => entry.btwId)
        markers.push({
          turn,
          btwId: btwIds[btwIds.length - 1],
          btwIds,
          count: btwIds.length,
          left: mark.left + mark.width - RAIL_MARKER_INSET_PX,
          top: mark.top + mark.height / 2,
        })
      }
      return markers
    }

    /** 标记列表的轻量签名：RAF 每帧只在几何/分组真变了时才 setState。 */
    function markersSignature(markers) {
      let signature = ''
      for (const marker of markers) signature += `${marker.btwIds.join(',')}:${marker.left}:${marker.top}|`
      return signature
    }

    /**
     * 预览卡位置：默认放 marker 右侧，右边放不下改放左侧；纵向居中并夹在
     * 视口内（永不整个移出屏幕）。
     * @param {number} markerLeft - marker 中心 x。
     * @param {number} markerTop - marker 中心 y。
     * @param {{ width?: number, height?: number }} viewport
     */
    function placeRailPreview(markerLeft, markerTop, viewport) {
      return placeRailPopover(markerLeft, markerTop, viewport, RAIL_PREVIEW_WIDTH_PX, RAIL_PREVIEW_HEIGHT_PX)
    }

    /**
     * 浮层（预览卡/列表菜单）位置：默认放 marker 右侧，右边放不下改左侧；
     * 纵向居中并夹在视口内（永不整个移出屏幕）。
     * @param {number} markerLeft - marker 中心 x。
     * @param {number} markerTop - marker 中心 y。
     * @param {{ width?: number, height?: number }} viewport
     * @param {number} width
     * @param {number} height
     */
    function placeRailPopover(markerLeft, markerTop, viewport, width, height) {
      const viewWidth = asNumber(asRecord(viewport)?.width) ?? 0
      const viewHeight = asNumber(asRecord(viewport)?.height) ?? 0
      let left = markerLeft + RAIL_PREVIEW_GAP_PX
      if (left + width > viewWidth - RAIL_EDGE_PAD_PX) left = markerLeft - RAIL_PREVIEW_GAP_PX - width
      if (left < RAIL_EDGE_PAD_PX) left = RAIL_EDGE_PAD_PX
      let top = markerTop - height / 2
      if (top + height > viewHeight - RAIL_EDGE_PAD_PX) top = viewHeight - RAIL_EDGE_PAD_PX - height
      if (top < RAIL_EDGE_PAD_PX) top = RAIL_EDGE_PAD_PX
      return { left, top }
    }

    /** 当前视口尺寸（无 window 的测试/SSR 环境给 0，由 placeRailPreview 夹住）。 */
    function readViewport() {
      if (typeof window === 'undefined') return { width: 0, height: 0 }
      return {
        width: asNumber(window.innerWidth) ?? 0,
        height: asNumber(window.innerHeight) ?? 0,
      }
    }

    /** 一帧测量：当前会话官方轨里可见 mark 与旁支条目的对齐结果。 */
    function measureRailMarkers(sessionId) {
      if (typeof document === 'undefined') return EMPTY_MARKERS
      const context = findRailContext(document, sessionId)
      if (context === undefined || !isRailDisplayed(context.nav)) return EMPTY_MARKERS
      const marks = readVisibleMarks(context.nav, BTW_BUS.turns)
      if (marks.length === 0) return EMPTY_MARKERS
      return computeRailMarkers(BTW_BUS.items, marks)
    }

    /**
     * 注入/刷新样式表。HMR 重放时旧的 <style> 可能还在，这里整段覆盖而不是
     * 沿用——否则改过样式后页面拿到的仍是上一版 CSS。
     */
    function ensureStyle() {
      if (typeof document === 'undefined') return undefined
      const existing = document.getElementById(CSS_ID)
      if (existing !== null) {
        existing.textContent = CSS
        return existing
      }
      const style = document.createElement('style')
      style.id = CSS_ID
      style.dataset.plugin = 'dsh-btw'
      style.textContent = CSS
      document.head.appendChild(style)
      return style
    }

    /* ── 跨插件总线 ────────────────────────────────────────────────────────
       浮条、侧边节点轨旁的标记和 window 契约共用一条总线：items 是要显示的
       旁支条目（含锚定的 turn），turns 是当前已知的 turn 锚点表（供浮层按
       data-index 解析兜底），selectedId 是当前选中的那一条，displayedId 是
       浮条此刻实际展示的那一条（没有展示时 undefined，圆点高亮跟它走）。
       浮层挂在 shell.overlay 上、拿不到 session props，所以 sessionId 也随
       快照发布。 */
    const BTW_BUS = {
      items: Object.freeze([]),
      turns: Object.freeze([]),
      sessionId: undefined,
      selectedId: undefined,
      /** 浮条当前实际显示的那一条（关闭/隐藏时为 undefined），轨道高亮只看它。 */
      displayedId: undefined,
      /** 选中时刻的条目数：新条目到达后旧选中自动作废，浮条回到最新一条。 */
      selectedItemCount: 0,
      openSeq: 0,
      listeners: new Set(),
    }

    function notifyBus() {
      for (const listener of [...BTW_BUS.listeners]) {
        try { listener() } catch (error) { console.warn('[dsh-btw] bus listener failed', error) }
      }
    }

    /**
     * 把当前会话的旁支节点折成对外快照（只带导航需要的字段）。
     * @param {ReadonlyArray<unknown>} items
     * @param {unknown} sessionId
     * @param {ReadonlyArray<{ turn: number, seq: number }>} turns
     */
    function publishItems(items, sessionId, turns) {
      const anchors = Array.isArray(turns) ? turns : EMPTY_TURNS
      const next = []
      for (const node of items) {
        const data = asRecord(node.data) ?? {}
        const btwId = asString(data.btwId)
        if (btwId === undefined) continue
        const anchorSeq = asNumber(node.anchorSeq)
        next.push({
          btwId,
          anchorSeq,
          anchorTurn: anchorTurnFor(anchorSeq, anchors),
          question: asString(data.question) ?? '',
          status: asString(data.status) ?? 'answer',
          startedAt: asNumber(data.startedAt),
          elapsedMs: asNumber(data.elapsedMs),
        })
      }
      const nextSessionId = asString(sessionId)
      const unchanged = turnAnchorsKey(anchors) === turnAnchorsKey(BTW_BUS.turns)
        && BTW_BUS.sessionId === nextSessionId
        && next.length === BTW_BUS.items.length && next.every((item, index) => {
        const prev = BTW_BUS.items[index]
        return prev.btwId === item.btwId && prev.status === item.status
          && prev.anchorSeq === item.anchorSeq && prev.anchorTurn === item.anchorTurn
          && prev.question === item.question
      })
      if (unchanged) return
      BTW_BUS.items = Object.freeze(next)
      BTW_BUS.turns = Object.freeze(anchors.map(entry => ({ turn: entry.turn, seq: entry.seq })))
      BTW_BUS.sessionId = nextSessionId
      // 条目数变了 = 有新问答落地：把选中拉到最新一条。否则用户永远停在上一轮
      // 看过的那条上，新回答只能靠手动翻（2026-11-05 实测反馈）。
      if (BTW_BUS.selectedId !== undefined && BTW_BUS.selectedItemCount !== next.length) {
        BTW_BUS.selectedId = next.length === 0 ? undefined : next[next.length - 1].btwId
        BTW_BUS.displayedId = BTW_BUS.selectedId
        BTW_BUS.selectedItemCount = next.length
      }
      notifyBus()
    }

    /** window 契约：node-nav 只依赖版本号 + 这四个方法。 */
    function installBus() {
      if (typeof window === 'undefined') return
      window.__dshBtw = Object.freeze({
        version: 1,
        list: () => BTW_BUS.items,
        selected: () => BTW_BUS.selectedId,
        open(btwId) {
          selectBusItem(btwId)
        },
        subscribe(listener) {
          if (typeof listener !== 'function') return () => {}
          BTW_BUS.listeners.add(listener)
          return () => { BTW_BUS.listeners.delete(listener) }
        },
      })
    }

    /** 选中某一条：浮条 ‹ › 与侧边圆点共用这条链路，选中态不会分叉。 */
    function selectBusItem(btwId) {
      const id = asString(btwId)
      if (id === undefined) return
      BTW_BUS.selectedId = id
      // 打开/翻页必然让浮条展示这一条：同步更新 displayedId，避免轨道再触发
      // 一次额外 notify（订阅方对一次 open 只收到一次通知）。
      BTW_BUS.displayedId = id
      BTW_BUS.selectedItemCount = BTW_BUS.items.length
      // 递增序号让「同一条被再开一次」也能触发重新展开（幂等的状态差不够用）。
      BTW_BUS.openSeq += 1
      notifyBus()
    }

    /** 从浮条自身点名（‹ › 翻页）。 */
    function openBtw(btwId) {
      selectBusItem(btwId)
    }

    /** 订阅总线状态（选中项 + 打开序号）：右侧节点串点了某条 → 浮条跳过去。 */
    function useBusState() {
      const [state, setState] = React.useState({ selectedId: BTW_BUS.selectedId, seq: BTW_BUS.openSeq })
      React.useEffect(() => {
        const sync = () => setState({ selectedId: BTW_BUS.selectedId, seq: BTW_BUS.openSeq })
        sync()
        BTW_BUS.listeners.add(sync)
        return () => { BTW_BUS.listeners.delete(sync) }
      }, [])
      return state
    }

    /** 旧 runtime/测试 stub 没有 useProjection：保持调用形状，返回空投影。 */
    function noopProjection() {
      return undefined
    }

    /** 浮层订阅的总线快照（浮层在 root scope，拿不到会话 props）。 */
    function readRailBus() {
      return {
        items: BTW_BUS.items,
        displayedId: BTW_BUS.displayedId,
        sessionId: BTW_BUS.sessionId,
      }
    }

    /** @param {ReturnType<typeof readRailBus>} left @param {ReturnType<typeof readRailBus>} right */
    function sameRailBus(left, right) {
      return left.items === right.items && left.displayedId === right.displayedId && left.sessionId === right.sessionId
    }

    /** 浮条报告自己当前实际展示的条目（关闭/收起时传 undefined），供轨道同步高亮。 */
    function setDisplayedBtw(btwId) {
      const next = asString(btwId)
      if (BTW_BUS.displayedId === next) return
      BTW_BUS.displayedId = next
      notifyBus()
    }

    /** 把一条 end 记录折叠到状态上；无法识别时给出错误态。 */
    function applyEnd(state, data) {
      const answer = asString(data.answer)
      const error = asString(data.error) ?? (answer === undefined ? '旁支问答返回了无法识别的结果' : undefined)
      return {
        ...state,
        status: error !== undefined ? 'error' : 'answer',
        ...(answer === undefined ? {} : { answer }),
        ...(error === undefined ? {} : { error }),
        ...(asNumber(data.elapsedMs) === undefined ? {} : { elapsedMs: data.elapsedMs }),
        ...(asRecord(data.usage) === undefined ? {} : { usage: data.usage }),
      }
    }

    /** target=chat 的隐藏 Conversation Node：只给浮条提供可观察数据。 */
    const btwDefinition = {
      kind: NODE_KIND,
      target: 'chat',
      match(event) {
        const type = event.type
        if (type !== START && type !== END && type !== REOPEN) return null
        const data = asRecord(event.data)
        const btwId = asString(data?.btwId)
        if (!data || btwId === undefined) return null
        return { id: btwId, role: type === END ? 'update' : 'start' }
      },
      start(_context, match) {
        const data = asRecord(match.event.data) ?? {}
        const btwId = asString(data.btwId)
        const question = asString(data.question) ?? '（问题内容缺失）'
        const base = {
          btwId,
          question,
          provider: asString(data.provider),
          model: asString(data.model),
          startedAt: asNumber(data.startedAt) ?? match.event.time,
        }
        if (match.event.type === START) return { ...base, status: 'running' }
        const merged = applyEnd({ ...base, status: 'running' }, data)
        return { ...merged, reopenedFrom: asString(data.reopenedFrom) }
      },
      update(context, match) {
        if (match.event.type !== END) return context.state
        const data = asRecord(match.event.data)
        if (!data) return context.state
        return applyEnd(context.state, data)
      },
      buildViewNode(context) {
        if (context.start === undefined) return null
        return {
          key: context.key,
          kind: NODE_KIND,
          id: context.id,
          target: 'chat',
          anchorSeq: context.start.event.seq,
          location: context.start.location,
          visibility: 'hidden',
          data: { ...context.state },
        }
      },
    }

    /** 从 Chat target 快照里取出全部旁支节点，按日志顺序排序。 */
    const EMPTY_ITEMS = Object.freeze([])

    function collectItems(chat) {
      if (!chat || !chat.nodes || typeof chat.nodes.values !== 'function') return EMPTY_ITEMS
      const items = []
      for (const node of chat.nodes.values()) {
        if (!node || node.kind !== NODE_KIND) continue
        const data = asRecord(node.data)
        if (!data || asString(data.btwId) === undefined) continue
        items.push(node)
      }
      items.sort((a, b) => (asNumber(a.anchorSeq) ?? 0) - (asNumber(b.anchorSeq) ?? 0))
      return items.length === 0 ? EMPTY_ITEMS : items
    }

    /**
     * 把 host 端点 `/plugins/dsh-btw/api/rail` 返回的全量旁支记录折成与
     * 隐藏 chat 节点同形的对象，供侧边节点轨和浮条使用（分页窗口外的旧记录
     * 也能显示圆点并点击查看答案）。
     * @param {unknown} payload
     */
    function normalizeRemoteItems(payload) {
      const rawList = asRecord(payload)?.items
      if (!Array.isArray(rawList)) return EMPTY_ITEMS
      const nodes = []
      for (const raw of rawList) {
        const entry = asRecord(raw)
        const btwId = asString(entry?.btwId)
        const anchorSeq = asNumber(entry?.anchorSeq)
        if (btwId === undefined || anchorSeq === undefined) continue
        const data = {
          btwId,
          question: asString(entry.question) ?? '',
          status: asString(entry.status) ?? 'answer',
        }
        if (asString(entry.provider) !== undefined) data.provider = entry.provider
        if (asString(entry.model) !== undefined) data.model = entry.model
        if (asNumber(entry.startedAt) !== undefined) data.startedAt = entry.startedAt
        if (asNumber(entry.elapsedMs) !== undefined) data.elapsedMs = entry.elapsedMs
        if (asString(entry.answer) !== undefined) data.answer = entry.answer
        if (asString(entry.error) !== undefined) data.error = entry.error
        if (asRecord(entry.usage) !== undefined) data.usage = entry.usage
        if (Array.isArray(entry.tools)) data.tools = entry.tools
        if (entry.truncated === true) data.truncated = true
        if (asString(entry.reopenedFrom) !== undefined) data.reopenedFrom = entry.reopenedFrom
        nodes.push({
          kind: NODE_KIND,
          key: `btw:remote:${btwId}`,
          id: btwId,
          anchorSeq,
          data,
        })
      }
      nodes.sort((a, b) => a.anchorSeq - b.anchorSeq)
      return nodes.length === 0 ? EMPTY_ITEMS : nodes
    }

    /**
     * 合并已加载 chat 窗口里的旁支节点与 host 全量历史：同一 btwId 以已加载
     * 节点为准（它带实时 running/answer 更新），按 anchorSeq 排序。
     * @param {unknown} loadedItems
     * @param {unknown} remoteItems
     */
    function mergeBtwItems(loadedItems, remoteItems) {
      const loaded = Array.isArray(loadedItems) ? loadedItems : EMPTY_ITEMS
      const remote = Array.isArray(remoteItems) ? remoteItems : EMPTY_ITEMS
      if (remote.length === 0) return loaded
      const byId = new Map()
      for (const node of remote) {
        const id = idOfNode(node)
        if (id !== undefined) byId.set(id, node)
      }
      for (const node of loaded) {
        const id = idOfNode(node)
        if (id !== undefined) byId.set(id, node)
      }
      const merged = [...byId.values()].sort((a, b) => (asNumber(a.anchorSeq) ?? 0) - (asNumber(b.anchorSeq) ?? 0))
      return merged.length === 0 ? EMPTY_ITEMS : merged
    }

    /** 节点引用不变就不重渲染：主回答流式输出时不跟着每个 token 刷新浮条。 */
    function sameNodeList(a, b) {
      if (a === b) return true
      if (a.length !== b.length) return false
      for (let index = 0; index < a.length; index += 1) {
        if (a[index] !== b[index]) return false
      }
      return true
    }

    /** turn 锚点内容没变就不重渲染（selector 每次返回新数组，靠 equality 门控）。 */
    function sameTurnAnchors(a, b) {
      if (a === b) return true
      if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false
      for (let index = 0; index < a.length; index += 1) {
        if (a[index].turn !== b[index].turn || a[index].seq !== b[index].seq) return false
      }
      return true
    }

    function metaText(data) {
      const parts = []
      if (data.provider && data.model) parts.push(`${data.provider}/${data.model}`)
      else if (data.model) parts.push(String(data.model))
      parts.push('不进入模型上下文')
      if (data.status === 'running') parts.push('回答中')
      else if (asNumber(data.elapsedMs) !== undefined) parts.push(`${(data.elapsedMs / 1000).toFixed(1)}s`)
      const tools = Array.isArray(data.tools) ? data.tools : []
      if (tools.length > 0) parts.push(`工具 ×${tools.length}`)
      const usage = asRecord(data.usage)
      if (usage && asNumber(usage.outputTokens) !== undefined) parts.push(`↓${usage.outputTokens} tokens`)
      return parts.join(' · ')
    }

    /**
     * 回答体：有渲染器就按 Markdown 渲染，没有就退回保留换行的纯文本。
     * 回退会打 data-dsh-btw-plain 标记——渲染器缺席是静默降级，留个可查的口子，
     * 免得下次又只能靠肉眼猜「为什么没渲染」。
     */
    function AnswerBody({ text }) {
      if (MarkdownText === undefined) {
        return h('div', { className: 'dsh-btw-a-body is-plain', 'data-dsh-btw-plain': '1' }, text)
      }
      return h('div', { className: 'dsh-btw-a-body' }, h(MarkdownText, { text }))
    }

    /** 关闭状态按会话持久化：关掉后刷新不复活，新问答会自动重新打开。 */
    function dismissedStorageKey(sessionId) {
      return `dsh-btw:dismissed:${String(sessionId)}`
    }

    function readDismissed(sessionId) {
      try {
        return window.sessionStorage.getItem(dismissedStorageKey(sessionId)) ?? undefined
      } catch {
        return undefined
      }
    }

    function writeDismissed(sessionId, btwId) {
      try {
        if (btwId === undefined) window.sessionStorage.removeItem(dismissedStorageKey(sessionId))
        else window.sessionStorage.setItem(dismissedStorageKey(sessionId), btwId)
      } catch {
        /* 隐私模式等场景静默降级 */
      }
    }

    /** 节点 → btwId（两处共用，避免重复解包）。 */
    function idOfNode(node) {
      return node === undefined ? undefined : asString(asRecord(node.data)?.btwId)
    }

    /**
     * 输入框上方的浮条：默认跟随当前会话最新一条旁支问答；侧边节点轨上的
     * 圆点点了一下时，浮条切到那一条。叉掉不再等于丢失——轨道上的圆点
     * 是常驻入口。
     *
     * 选中与可见性都从总线状态推导，不做 effect 同步：open() 会把 openSeq 加
     * 一，所以「叉掉之后又点同一条」也能重新展开（纯状态差做不到这点）。
     */
    function BtwDock({ sessionId, useConversation, useProjection }) {
      const loadedItems = typeof useConversation === 'function'
        ? useConversation(snapshot => collectItems(snapshot.views.get('chat')), sameNodeList)
        : EMPTY_ITEMS
      // useProjection 是 live shell 的 session 标准 props；旧 runtime/测试 stub
      // 没有它，用 noop 保持 hook 调用形状（不能按条件少调一个 hook）。
      const projectionHook = typeof useProjection === 'function' ? useProjection : noopProjection
      const turnOutline = projectionHook('turnOutline')
      // 旁支锚定 turn 需要 turnOutline + 已加载 chat 的 navigation.items()/节点
      // anchorSeq。selector 只返回轻量锚点表，靠 equality 门控，避免主回答流式
      // 输出时每个 token 都让浮条跟着重渲染。
      const turnAnchors = typeof useConversation === 'function'
        ? useConversation(snapshot => collectTurnAnchors(turnOutline, snapshot.views.get('chat')), sameTurnAnchors)
        : EMPTY_TURNS
      // 全量历史（含分页窗口外的旧旁支）：host 端点不可用时退回已加载窗口。
      const [remoteItems, setRemoteItems] = React.useState(EMPTY_ITEMS)
      React.useEffect(() => {
        let alive = true
        if (
          typeof fetch !== 'function'
          || typeof window === 'undefined'
          || window.location === undefined
          || sessionId === undefined
        ) return undefined
        let url
        try {
          url = new URL(
            `/plugins/dsh-btw/api/rail?sessionId=${encodeURIComponent(String(sessionId))}`,
            window.location.origin,
          ).href
        } catch {
          return undefined
        }
        Promise.resolve(fetch(url, { cache: 'no-store' }))
          .then(response => (response !== undefined && response !== null && response.ok !== false ? response.json() : undefined))
          .then(payload => {
            if (!alive) return
            setRemoteItems(normalizeRemoteItems(payload))
          })
          .catch(() => {})
        return () => { alive = false }
      }, [sessionId])
      const items = mergeBtwItems(loadedItems, remoteItems)
      const latestId = idOfNode(loadedItems.length > 0 ? loadedItems[loadedItems.length - 1] : undefined)
      const bus = useBusState()

      // 关闭状态：哪一条 + 关闭时刻的 openSeq；只有之后的 open() 才能重新展开。
      // 从 sessionStorage 恢复必须取**当前** openSeq：用 -1 当哨兵会让"切会话回来"
      // 每次都判成过期，收起的那条自己又弹回来（2026-11-05 实测）。
      const [dismissed, setDismissed] = React.useState(
        () => ({ id: readDismissed(sessionId), seq: BTW_BUS.openSeq }),
      )

      // 对外快照：侧边节点轨旁的浮层据此把旁支对齐到锚定 turn 的 mark。
      React.useEffect(() => {
        publishItems(items, sessionId, turnAnchors)
      }, [items, sessionId, turnAnchors])

      React.useEffect(() => {
        setDismissed({ id: readDismissed(sessionId), seq: BTW_BUS.openSeq })
      }, [sessionId, latestId])

      const focused = bus.selectedId === undefined ? -1 : items.findIndex(node => idOfNode(node) === bus.selectedId)
      const defaultIndex = latestId === undefined ? -1 : items.findIndex(node => idOfNode(node) === latestId)
      const index = focused >= 0 ? focused : defaultIndex
      const shownId = index >= 0 ? idOfNode(items[index]) : undefined
      const hidden = dismissed.id !== undefined && dismissed.id === shownId && dismissed.seq === bus.seq
      const displayedId = shownId === undefined || hidden ? undefined : shownId
      // 轨道高亮与浮条"此刻真正显示的那一条"对齐：没选中时浮条显示最新一条，
      // 收起浮条时显示为空——圆点不再错位高亮。
      React.useEffect(() => {
        setDisplayedBtw(displayedId)
      }, [displayedId])
      if (index < 0 || shownId === undefined || hidden) return null

      const node = items[index]
      const data = asRecord(node.data)
      if (!data) return null

      const status = data.status
      const hasHistory = items.length > 1

      return h('div', { className: 'dsh-btw-dock', 'data-dsh-btw': 'dock', role: 'status' },
        h('div', { className: 'dsh-btw-head' },
          h('span', { className: 'dsh-btw-title' }, '旁支问答'),
          h('span', { className: 'dsh-btw-meta' }, metaText(data)),
          h('div', { className: 'dsh-btw-actions' },
            h('button', {
              type: 'button',
              title: '上一条',
              disabled: !hasHistory,
              onClick: () => openBtw(idOfNode(items[Math.max(0, index - 1)]) ?? latestId),
            }, '‹'),
            h('button', {
              type: 'button',
              title: '下一条',
              disabled: !hasHistory,
              onClick: () => openBtw(idOfNode(items[Math.min(items.length - 1, index + 1)]) ?? latestId),
            }, '›'),
            hasHistory ? h('span', { className: 'dsh-btw-meta' }, `${index + 1}/${items.length}`) : null,
            h('button', {
              type: 'button',
              title: '关闭（侧边轨道上的圆点可再打开）',
              onClick: () => {
                setDismissed({ id: shownId, seq: bus.seq })
                writeDismissed(sessionId, shownId)
              },
            }, '×'),
          ),
        ),
        h('div', { className: 'dsh-btw-q' }, `问：${asString(data.question) ?? '（问题内容缺失）'}`),
        h('div', { className: status === 'error' ? 'dsh-btw-a is-error' : 'dsh-btw-a' },
          h('span', { className: 'dsh-btw-a-label' }, '答：'),
          status === 'running'
            ? h('span', { className: 'dsh-btw-loading' }, '正在从当前会话记录回答')
            : status === 'error'
              ? h('div', { className: 'dsh-btw-a-body is-plain' }, asString(data.error) ?? '未知错误')
              : h(AnswerBody, { text: asString(data.answer) ?? '（空回答）' }),
        ),
      )
    }

    /**
     * 按会话重挂浮条：切会话时用 key 强制重挂，关闭状态直接从 sessionStorage
     * 初始化，不再先渲染旧会话的可见态再被 effect 收起（那一帧就是"自己弹出来"）。
     */
    function BtwDockForSession(props) {
      return h(BtwDock, { ...props, key: props.sessionId })
    }

    /** 占位渲染器：把 /btw 的 command 行从聊天流里藏掉（CSS 隐藏父行）。 */
    function BtwCommandHider() {
      return h('span', { 'data-dsh-btw-command': 'hidden' })
    }

    /**
     * 侧边节点轨旁的旁支标记浮层（`shell.overlay`，root list slot）。
     *
     * 只读官方 TurnNavigator 的几何位置，把自己的一层青色圆点对齐到旁支
     * 锚定 turn 的 mark 同行右侧；官方轨的 DOM、样式与交互一概不碰。
     * - 没有 btw 条目 → 渲染 null、不启动 RAF；
     * - 官方轨不存在 / 被 CSS 收起 / 锚定 turn 的 mark 不在虚拟窗口 → 不显示；
     * - 每帧只做廉价闸门检查（轨道 rect / 滚动位置 / mark 数），变化了才读
     *   mark 几何；坐标签名变了才 setState（滚动/缩放/侧栏开合自动跟随）；
     * - 轨道不存在或被收起时降频到 250ms 重试，不常驻 60fps 测量；
     * - 卸载或无条目时取消 RAF；组件不额外注册全局监听。
     */
    function BtwRail() {
      const [bus, setBus] = React.useState(readRailBus)
      const [markers, setMarkers] = React.useState(EMPTY_MARKERS)
      const [hovered, setHovered] = React.useState(undefined)
      const [menu, setMenu] = React.useState(undefined)
      const signature = React.useRef('')

      React.useEffect(() => {
        const sync = () => setBus(prev => (sameRailBus(prev, readRailBus()) ? prev : readRailBus()))
        sync()
        BTW_BUS.listeners.add(sync)
        return () => { BTW_BUS.listeners.delete(sync) }
      }, [])

      React.useEffect(() => {
        if (bus.items.length === 0) {
          if (signature.current !== '') {
            signature.current = ''
            setMarkers(EMPTY_MARKERS)
          }
          return undefined
        }
        let alive = true
        let frame
        let timer
        let context
        let marksEl
        let scrollerEl
        let gate
        const cancelScheduled = () => {
          if (frame !== undefined && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(frame)
          frame = undefined
          if (timer !== undefined) clearTimeout(timer)
          timer = undefined
        }
        const schedule = (delay) => {
          if (!alive) return
          cancelScheduled()
          if (delay !== undefined) {
            timer = setTimeout(step, delay)
            return
          }
          // 无 RAF 的测试/旧环境只测一帧，不排空转循环。
          if (typeof requestAnimationFrame === 'function') frame = requestAnimationFrame(step)
        }
        const relocate = () => {
          context = findRailContext(document, bus.sessionId)
          marksEl = undefined
          scrollerEl = undefined
          gate = undefined
          if (context === undefined) return
          try {
            const marks = context.nav.querySelector('[class*="_marks"]')
            marksEl = marks === null || marks === undefined ? undefined : marks
            const scroller = context.nav.querySelector('[class*="_scroller"]')
            scrollerEl = scroller === null || scroller === undefined ? undefined : scroller
          } catch {
            marksEl = undefined
            scrollerEl = undefined
          }
        }
        const applyMarkers = (next) => {
          const nextSignature = markersSignature(next)
          if (nextSignature === signature.current) return
          signature.current = nextSignature
          setMarkers(next)
        }
        const step = () => {
          if (!alive) return
          frame = undefined
          timer = undefined
          if (context === undefined || context.nav === null || context.nav === undefined || context.nav.isConnected === false) {
            relocate()
          } else if (marksEl === undefined || marksEl.isConnected === false) {
            relocate()
          }
          let visible = false
          if (context !== undefined) {
            const rect = readRect(context.nav)
            if (rect !== undefined && rect.width > 0 && rect.height > 0) {
              visible = true
              const scrollTop = scrollerEl !== undefined && typeof scrollerEl.scrollTop === 'number' ? scrollerEl.scrollTop : 0
              const count = marksEl !== undefined ? marksEl.childElementCount : -2
              const nextGate = `${rect.left}:${rect.top}:${rect.width}:${rect.height}|${scrollTop}|${count}`
              if (gate !== nextGate) {
                gate = nextGate
                const marks = readVisibleMarks(context.nav, BTW_BUS.turns)
                applyMarkers(computeRailMarkers(BTW_BUS.items, marks))
              }
            }
          }
          if (!visible) {
            gate = undefined
            applyMarkers(EMPTY_MARKERS)
            schedule(RAIL_RETRY_DELAY_MS)
            return
          }
          schedule()
        }
        relocate()
        step()
        return () => {
          alive = false
          cancelScheduled()
        }
      }, [bus.items, bus.sessionId])

      // 轨滚动/虚拟化让 hover 的标记消失时清掉悬停态：否则滚回来会无端弹出预览。
      React.useEffect(() => {
        setHovered(current => (
          current !== undefined && !markers.some(marker => marker.turn === current) ? undefined : current
        ))
      }, [markers])
      React.useEffect(() => {
        setMenu(current => (
          current !== undefined && !markers.some(marker => marker.turn === current) ? undefined : current
        ))
      }, [markers])

      if (bus.items.length === 0 || markers.length === 0) return null

      const itemsById = new Map()
      for (const item of bus.items) itemsById.set(item.btwId, item)

      let hoveredMarker
      for (const marker of markers) {
        if (marker.turn === hovered) hoveredMarker = marker
      }
      const hoveredItem = hoveredMarker === undefined ? undefined : itemsById.get(hoveredMarker.btwId)
      let preview = null
      if (menu === undefined && hoveredMarker !== undefined && hoveredItem !== undefined) {
        const placed = placeRailPreview(hoveredMarker.left, hoveredMarker.top, readViewport())
        preview = h('div', {
          id: 'dsh-btw-rail-preview',
          className: 'dsh-btw-rail-preview',
          'data-dsh-btw-preview': hoveredMarker.btwId,
          role: 'tooltip',
          style: { left: placed.left, top: placed.top },
        },
          h('div', { className: 'dsh-btw-rail-preview-title' },
            hoveredMarker.count > 1 ? `旁支问答 ×${hoveredMarker.count}` : '旁支问答'),
          h('div', { className: 'dsh-btw-rail-preview-q' }, asString(hoveredItem.question) ?? '（问题内容缺失）'),
          h('div', { className: 'dsh-btw-rail-preview-meta' },
            hoveredMarker.count > 1
              ? `${hoveredItem.status === 'running' ? '回答中… · ' : ''}共 ${hoveredMarker.count} 条，点击查看全部`
              : (hoveredItem.status === 'running' ? '回答中…' : '不进入模型上下文')),
        )
      }

      const buttons = markers.map((marker) => {
        const item = itemsById.get(marker.btwId)
        const selected = bus.displayedId !== undefined && marker.btwIds.includes(bus.displayedId)
        const running = marker.btwIds.some(id => itemsById.get(id)?.status === 'running')
        const classes = ['dsh-btw-marker']
        if (selected) classes.push('is-active')
        if (running) classes.push('is-running')
        const question = asString(item?.question) ?? '（问题内容缺失）'
        const shortQuestion = question.length > 60 ? `${question.slice(0, 60)}…` : question
        const countLabel = marker.count > 1 ? `，共 ${marker.count} 条` : ''
        return h('button', {
          key: marker.turn,
          type: 'button',
          className: classes.join(' '),
          'data-dsh-btw-marker': marker.btwId,
          'data-dsh-btw-turn': marker.turn,
          'data-dsh-btw-count': marker.count,
          'aria-label': `旁支问答（第 ${marker.turn} 轮${countLabel}）：${shortQuestion}`,
          'aria-haspopup': marker.count > 1 ? 'menu' : undefined,
          'aria-expanded': marker.count > 1 ? (menu === marker.turn) : undefined,
          'aria-describedby': hovered === marker.turn ? 'dsh-btw-rail-preview' : undefined,
          'aria-current': selected ? 'true' : undefined,
          style: { left: marker.left, top: marker.top },
          onPointerEnter: () => setHovered(marker.turn),
          onPointerLeave: () => setHovered(current => (current === marker.turn ? undefined : current)),
          onFocus: () => setHovered(marker.turn),
          onBlur: () => setHovered(current => (current === marker.turn ? undefined : current)),
          onKeyDown: (event) => {
            if (event && event.key === 'Escape') {
              setHovered(current => (current === marker.turn ? undefined : current))
            }
          },
          onClick: () => {
            if (marker.count > 1) {
              setMenu(current => (current === marker.turn ? undefined : marker.turn))
              return
            }
            selectBusItem(marker.btwId)
          },
        })
      })

      let menuBackdrop = null
      let menuPopover = null
      if (menu !== undefined) {
        let menuMarker
        for (const marker of markers) {
          if (marker.turn === menu) menuMarker = marker
        }
        if (menuMarker !== undefined && menuMarker.count > 1) {
          const menuItems = menuMarker.btwIds.slice().reverse()
            .map(id => itemsById.get(id))
            .filter(entry => entry !== undefined)
          const estimatedHeight = Math.min(
            RAIL_MENU_MAX_HEIGHT_PX,
            RAIL_MENU_HEAD_PX + menuItems.length * RAIL_MENU_ITEM_PX + 10,
          )
          const placed = placeRailPopover(menuMarker.left, menuMarker.top, readViewport(), RAIL_MENU_WIDTH_PX, estimatedHeight)
          menuBackdrop = h('div', {
            key: 'backdrop',
            className: 'dsh-btw-rail-backdrop',
            'aria-hidden': 'true',
            onClick: () => setMenu(undefined),
          })
          menuPopover = h('div', {
            key: 'menu',
            className: 'dsh-btw-rail-menu',
            'data-dsh-btw-menu': menuMarker.turn,
            role: 'menu',
            style: { left: placed.left, top: placed.top },
            onKeyDown: (event) => {
              if (event && event.key === 'Escape') setMenu(undefined)
            },
          },
            h('div', { className: 'dsh-btw-rail-menu-head' },
              `第 ${menuMarker.turn} 轮 · 旁支问答（${menuMarker.count} 条）`),
            menuItems.map((entry, index) => {
              const entryId = asString(entry.btwId)
              const active = entryId !== undefined && bus.displayedId === entryId
              const questionText = asString(entry.question) ?? '（问题内容缺失）'
              return h('button', {
                key: entryId ?? String(index),
                type: 'button',
                role: 'menuitem',
                className: 'dsh-btw-rail-menu-item' + (active ? ' is-active' : ''),
                'data-dsh-btw-menu-item': entryId,
                autoFocus: index === 0,
                onClick: () => {
                  if (entryId !== undefined) selectBusItem(entryId)
                  setMenu(undefined)
                },
              },
                h('span', { className: 'dsh-btw-rail-menu-q' }, questionText),
                h('span', { className: 'dsh-btw-rail-menu-meta' },
                  entry.status === 'running' ? '回答中…' : '已回答'),
              )
            }),
          )
        }
      }

      return h('div', {
        className: 'dsh-btw-rail',
        'data-dsh-btw-rail': '',
        style: { position: 'fixed', inset: '0', pointerEvents: 'none' },
      }, menuBackdrop, buttons, menuPopover, preview)
    }

    /** 样式表代次：HMR 先装新实例再卸旧实例时，旧实例的清理不能摘掉新版样式。 */
    let styleGeneration = 0

    /** @param {any} ctx */
    function apply(ctx) {
      installBus()
      const style = ensureStyle()
      const generation = (styleGeneration += 1)
      ctx.effect(() => () => {
        if (generation === styleGeneration && style && style.isConnected) style.remove()
      }, 'dsh-btw: remove style')

      ctx.effect(
        () => ctx.uiConversation.events.register(btwDefinition),
        'dsh-btw: conversation definition',
      )

      ctx.effect(
        () => ctx.slots.inject('conversation.input.dock', () => ctx.slots.register({
          name: 'conversation.input.dock',
          id: 'btw',
          order: 30,
        }, BtwDockForSession)),
        'dsh-btw: dock',
      )

      ctx.effect(
        () => ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'btw',
        }, BtwCommandHider)),
        'dsh-btw: hide command row',
      )

      ctx.effect(
        () => ctx.slots.inject('shell.overlay', () => ctx.slots.register({
          name: 'shell.overlay',
          id: 'dsh-btw-rail',
        }, BtwRail)),
        'dsh-btw: rail',
      )

      console.info('[dsh-btw] client ready')
    }

    exports.apply = apply
    exports.inject = inject
    exports.__test = Object.freeze({
      BTW_BUS,
      collectTurnAnchors,
      turnAnchorsKey,
      anchorTurnFor,
      parseTurnFromLabel,
      computeRailMarkers,
      placeRailPreview,
      markersSignature,
      measureRailMarkers,
      readVisibleMarks,
      findRailContext,
      publishItems,
      selectBusItem,
      normalizeRemoteItems,
      mergeBtwItems,
    })
    return module.exports
  },
})
