/**
 * dsh-btw host 半部回归测试。
 *
 * 重点验证语义（而不只是返回值）：
 * 1. 命令 handler 不等模型返回（非阻塞）；
 * 2. 开始/结束记录落在 plugin record（log-only，不派生模型消息）；
 * 3. 回答从会话派生历史生成，工具调用/结果被压缩进 transcript；
 * 4. 失败路径写 error；无参数 /btw 重开最近一次问答。
 *
 * 运行：node --test test/
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { createAssistantMessage, createToolResultMessage, createUserMessage } from '@deepseek-ai/dsh-llm'
import { apply, __test } from '../lib/index.js'

import { createSession } from './session-fixture.mjs'

const { START, END, REOPEN, buildTranscript, normalizeSettings, resolveEffort, formatDuration } = __test

/** 等待条件成立（默认 2s）。 */
async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** 造一个只提供 commands/llm/effect/logger（可选 tools）的 ctx。 */
function createHost(streamFactory, extra = {}, config = {}) {
  const commands = new Map()
  const disposers = []
  const ctx = {
    commands: {
      register(definition) {
        commands.set(definition.name, definition)
        return () => commands.delete(definition.name)
      },
    },
    llm: { stream: streamFactory },
    effect(fn) {
      const dispose = fn()
      disposers.push(dispose)
      return () => {}
    },
    logger: { info() {}, warn() {} },
    get() { return undefined },
    ...extra,
  }
  apply(ctx, config)
  return {
    ctx,
    commands,
    dispose() {
      for (const dispose of disposers.reverse()) {
        if (typeof dispose === 'function') dispose()
      }
    },
  }
}

function createAgent(session, options = { provider: 'fake', model: 'fake-model' }) {
  return { session, options }
}

function records(session, type) {
  return session.snapshotEvents()
    .filter(event => event.type === type)
    .map(event => event.data)
}

/** 正常的流：先卡在 gate 上，释放后返回 text。 */
function gatedStream(gate) {
  return async function* stream() {
    await gate
    yield { type: 'text-delta', index: 0, text: '42' }
    yield { type: 'finish', reason: { kind: 'stop' } }
    yield { type: 'usage', usage: { inputTokens: 10, outputTokens: 2 } }
  }
}

test('handler 立即返回，回答在后台落盘，且不派生模型消息', async () => {
  const session = await createSession('btw-nonblocking')
  let release
  const gate = new Promise(resolve => { release = resolve })
  const host = createHost(gatedStream(gate))
  const command = host.commands.get('btw')
  assert.ok(command, 'btw command registered')
  assert.equal(command.recordInput, false)

  const startedAt = performance.now()
  const result = await command.handler({
    agent: createAgent(session),
    rawInput: ' 我们刚才改了什么？',
    signal: new AbortController().signal,
  })
  const elapsed = performance.now() - startedAt

  assert.equal(result.kind, 'success')
  assert.ok(elapsed < 100, `handler returned in ${elapsed.toFixed(1)}ms (must not await the model)`)
  assert.equal(records(session, START).length, 1, 'start record written synchronously')
  assert.equal(records(session, END).length, 0, 'no end record before the model finishes')
  assert.equal(session.deriveMessages().length, 0, 'side question must not enter model history')

  release()
  await waitFor(() => records(session, END).length === 1)

  const [start] = records(session, START)
  const [end] = records(session, END)
  assert.equal(start.question, '我们刚才改了什么？')
  assert.equal(start.provider, 'fake')
  assert.equal(start.model, 'fake-model')
  assert.equal(end.btwId, start.btwId)
  assert.equal(end.answer, '42')
  assert.deepEqual(end.usage, { inputTokens: 10, outputTokens: 2 })
  assert.equal(session.deriveMessages().length, 0, 'still no model-visible message after completion')
  host.dispose()
})

test('旁支调用携带 pi 的「必须中文回复」约定；没有 tools 服务时退回纯问答', async () => {
  const session = await createSession('btw-chinese')
  let captured
  const host = createHost(async function* stream(options) {
    captured = options
    yield { type: 'text-delta', index: 0, text: '中文回答' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const command = host.commands.get('btw')
  await command.handler({
    agent: createAgent(session),
    rawInput: 'What is the passphrase?',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  assert.ok(captured, 'the side call reached ctx.llm.stream')
  assert.match(captured.system, /always reply in Chinese/)
  assert.match(captured.system, /Do not switch to English/)
  assert.equal(captured.tools, undefined, '没有 ctx.tools 时不挂工具（退化为纯问答）')
  assert.equal(captured.messages.length, 1)
  assert.match(captured.messages[0].content[0].text, /Side question: What is the passphrase\?/)
  assert.equal(records(session, END)[0].answer, '中文回答')
  host.dispose()
})

test('模型错误写进 error，而不是抛到主流程', async () => {  const session = await createSession('btw-error')
  const host = createHost(async function* stream() {
    yield { type: 'finish', reason: { kind: 'error', failure: { message: 'provider exploded', code: 'BOOM' } } }
  })
  const command = host.commands.get('btw')

  const result = await command.handler({
    agent: createAgent(session),
    rawInput: '会失败吗？',
    signal: new AbortController().signal,
  })
  assert.equal(result.kind, 'success')

  await waitFor(() => records(session, END).length === 1)
  const [end] = records(session, END)
  assert.match(end.error, /provider exploded/)
  assert.equal(session.deriveMessages().length, 0)
  host.dispose()
})

test('无参数 /btw 重开最近一次已完成问答', async () => {
  const session = await createSession('btw-reopen')
  const host = createHost(async function* stream() {
    yield { type: 'text-delta', index: 0, text: '暗号是 42' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const command = host.commands.get('btw')
  const agent = createAgent(session)

  await command.handler({ agent, rawInput: '暗号是什么？', signal: new AbortController().signal })
  await waitFor(() => records(session, END).length === 1)

  const reopened = await command.handler({ agent, rawInput: '   ', signal: new AbortController().signal })
  assert.equal(reopened.kind, 'success')
  const [reopen] = records(session, REOPEN)
  assert.ok(reopen, 'reopen record written')
  assert.equal(reopen.question, '暗号是什么？')
  assert.equal(reopen.answer, '暗号是 42')
  assert.equal(session.deriveMessages().length, 0)

  // 没有历史时给出用法，而不是抛错。
  const emptySession = await createSession('btw-empty')
  const empty = await command.handler({
    agent: createAgent(emptySession),
    rawInput: '',
    signal: new AbortController().signal,
  })
  assert.equal(empty.kind, 'error')
  assert.match(empty.text, /用法/)
  host.dispose()
})

test('transcript 保留 user/assistant/tool 事实并压缩工具结果', () => {
  const settings = normalizeSettings({})
  const user = createUserMessage({
    content: [{ type: 'text', text: '暗号是 42' }],
    source: { kind: 'user' },
  })
  const assistant = createAssistantMessage({
    content: [
      { type: 'text', text: '我来确认一下' },
      { type: 'tool-call', id: 'call-1', name: 'bash', arguments: '{"command":"echo 42"}' },
    ],
    source: { provider: 'fake', model: 'fake-model' },
  })
  const tool = createToolResultMessage({
    callId: 'call-1',
    content: [{ type: 'text', text: 'x'.repeat(2000) }],
    isError: false,
  })

  const transcript = buildTranscript([user, assistant, tool], settings)
  assert.match(transcript, /User: 暗号是 42/)
  assert.match(transcript, /Assistant: 我来确认一下/)
  assert.match(transcript, /Assistant called bash with \{"command":"echo 42"\}/)
  assert.match(transcript, /Tool result from bash:/)
  assert.ok(transcript.length < 2000, 'long tool result must be clipped')
})

test('巨型注入上下文不会把真正的用户提问挤出预算', () => {
  const settings = normalizeSettings({})
  const prompt = createUserMessage({
    content: [{ type: 'text', text: '请记住：暗号是 42' }],
    source: { kind: 'user', rpcId: 'rpc-1' },
  })
  const injected = createUserMessage({
    content: [{ type: 'text', text: `<system-reminder>${'x'.repeat(50_000)}</system-reminder>` }],
    source: { kind: 'agent-instructions', form: 'instructions' },
  })
  const time = createUserMessage({
    content: [{ type: 'text', text: `Time sampled while preparing turn 1: ${'y'.repeat(5_000)}` }],
    source: { kind: 'time-context', form: 'snapshot' },
  })

  const transcript = buildTranscript([prompt, injected, time], settings)
  assert.match(transcript, /User: 请记住：暗号是 42/, 'the human prompt must survive the budget')
  assert.ok(transcript.length < 2_000, 'injected context must be summarized, not carried whole')
  assert.doesNotMatch(transcript, /Time sampled while preparing/, 'time snapshots are skipped')
})

test('有 ctx.tools 时旁支调用能自己用工具，并把工具结果接回下一轮', async () => {
  const session = await createSession('btw-tools')
  const rounds = []
  const executed = []
  const host = createHost(async function* stream(options) {
    rounds.push(options)
    if (rounds.length === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'read_file', argumentsDelta: '{"path":"a.txt"}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '文件里写的是 42' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {
    tools: {
      schemas: () => [{ name: 'read_file', description: 'read a file', parameters: {} }],
      execute: async ({ calls, agent }) => {
        executed.push({ names: calls.map(call => call.name), agent })
        return {
          results: calls.map(call => ({
            callId: call.id,
            result: { content: [{ type: 'text', text: '42' }], isError: false },
          })),
          additionalContexts: [],
          concluded: false,
        }
      },
    },
  })
  const command = host.commands.get('btw')
  await command.handler({
    agent: createAgent(session),
    rawInput: 'a.txt 里写的是什么？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  assert.equal(rounds.length, 2, '工具调用后要跑第二轮模型')
  assert.equal(rounds[0].tools[0].name, 'read_file', '第一轮带上工具 schema')
  assert.equal(rounds[1].tools[0].name, 'read_file', '第二轮仍带工具（可继续用）')
  assert.equal(rounds[1].messages.length, 3, '第二轮消息链 = 提问 + assistant 工具调用 + 工具结果')
  assert.equal(rounds[1].messages[1].role, 'assistant')
  assert.equal(rounds[1].messages[2].role, 'tool', '工具结果以 tool 角色回灌')
  assert.equal(rounds[1].messages[2].content[0].text, '42')
  assert.equal(executed.length, 1, '工具确实被执行了一次')
  assert.equal(executed[0].names[0], 'read_file')

  const end = records(session, END)[0]
  assert.equal(end.answer, '文件里写的是 42')
  assert.deepEqual(end.tools, [{ name: 'read_file', isError: false }], 'end 记录带上用过的工具，供浮条展示')
  host.dispose()
})

// ── 超时语义：无进展才中止，总时长只做兜底 ───────────────────────────────

test('持续有 chunk 的活跃流不会被空闲超时误杀（每个 chunk 续期）', async () => {
  const session = await createSession('btw-idle-reset')
  const host = createHost(async function* stream(options) {
    for (let i = 0; i < 10; i += 1) {
      await sleep(40)
      if (options.signal.aborted) throw new Error('aborted')
      yield { type: 'text-delta', index: 0, text: String(i) }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {}, { idleTimeoutMs: 300, timeoutMs: 5000 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '流还在出吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, undefined, '总耗时超过 idleTimeoutMs 但一直有 chunk，不应超时')
  assert.equal(end.answer, '0123456789')
  host.dispose()
})

test('连续无流式进展：按空闲超时中止，半截回答不落盘', async () => {
  const session = await createSession('btw-idle-stall')
  const host = createHost(async function* stream(options) {
    yield { type: 'text-delta', index: 0, text: '半截回答' }
    await new Promise((_, reject) => {
      if (options.signal.aborted) return reject(new Error('aborted'))
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
  }, {}, { idleTimeoutMs: 100, timeoutMs: 5000 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '卡住了吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, '旁支回答超时（无进展 100 毫秒）')
  assert.equal(end.answer, undefined, '超时不能把半截文本当成完整回答')
  host.dispose()
})

test('第一个 chunk 之前卡住也会触发空闲超时（计时器先于流启动）', async () => {
  const session = await createSession('btw-idle-first-chunk')
  const host = createHost(async function* stream(options) {
    await new Promise((_, reject) => {
      if (options.signal.aborted) return reject(new Error('aborted'))
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
  }, {}, { idleTimeoutMs: 100, timeoutMs: 5000 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '有响应吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  assert.equal(records(session, END)[0].error, '旁支回答超时（无进展 100 毫秒）')
  host.dispose()
})

test('活跃流也会被总时长上限兜底中止，而不是记成空闲超时', async () => {
  const session = await createSession('btw-total-cap')
  let abortedAt
  const host = createHost(async function* stream(options) {
    options.signal.addEventListener('abort', () => { abortedAt = Date.now() }, { once: true })
    for (let i = 0; i < 30; i += 1) {
      await sleep(20)
      if (options.signal.aborted) {
        yield { type: 'finish', reason: { kind: 'aborted', failure: { message: 'aborted', code: 'ABORTED' } } }
        return
      }
      yield { type: 'text-delta', index: 0, text: String(i) }
    }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {}, { idleTimeoutMs: 1000, timeoutMs: 150 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '会一直跑吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, '旁支回答超时（总时长 150 毫秒）')
  assert.equal(end.answer, undefined)
  assert.ok(abortedAt !== undefined, '总时长到期必须调用 controller.abort()')
  host.dispose()
})

test('工具执行时间不计入空闲超时', async () => {
  const session = await createSession('btw-tool-pause-idle')
  let rounds = 0
  const host = createHost(async function* stream(options) {
    rounds += 1
    if (rounds === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'slow_tool', argumentsDelta: '{}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '工具之后的回答' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {
    tools: {
      schemas: () => [{ name: 'slow_tool', description: 'slow', parameters: {} }],
      execute: async ({ calls }) => {
        await sleep(250)
        return {
          results: calls.map(call => ({
            callId: call.id,
            result: { content: [{ type: 'text', text: 'done' }], isError: false },
          })),
          additionalContexts: [],
          concluded: false,
        }
      },
    },
  }, { idleTimeoutMs: 100, timeoutMs: 3000 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '慢工具会不会把旁支判超时？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, undefined, '工具跑了 250ms 大于 idle 100ms，不应触发空闲超时')
  assert.equal(end.answer, '工具之后的回答')
  host.dispose()
})

test('工具执行期间撞到总时长上限：立即中止，不再发下一轮模型请求', async () => {
  const session = await createSession('btw-tool-total-cap')
  const rounds = []
  let toolSignal
  const host = createHost(async function* stream(options) {
    rounds.push(options)
    if (rounds.length === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'slow_tool', argumentsDelta: '{}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '不应该再问模型' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {
    tools: {
      schemas: () => [{ name: 'slow_tool', description: 'slow', parameters: {} }],
      execute: async ({ calls, signal }) => {
        toolSignal = signal
        await sleep(200)
        return {
          results: calls.map(call => ({
            callId: call.id,
            result: { content: [{ type: 'text', text: 'done' }], isError: false },
          })),
          additionalContexts: [],
          concluded: false,
        }
      },
    },
  }, { idleTimeoutMs: 1000, timeoutMs: 120 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '总时限包含工具时间吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, '旁支回答超时（总时长 120 毫秒）')
  assert.equal(rounds.length, 1, '工具返回后已经超时，不应再发第二轮模型请求')
  assert.equal(toolSignal.aborted, true, '总时长到期必须 abort 正在执行的工具信号')
  host.dispose()
})

test('工具返回后的第二轮模型会重新武装空闲计时', async () => {
  const session = await createSession('btw-second-round-idle')
  let rounds = 0
  const host = createHost(async function* stream(options) {
    rounds += 1
    if (rounds === 1) {
      yield { type: 'block-start', index: 0, blockType: 'tool-call' }
      yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'read_file', argumentsDelta: '{"path":"a.txt"}' }
      yield { type: 'finish', reason: { kind: 'tool-calls' } }
      return
    }
    yield { type: 'text-delta', index: 0, text: '第二轮半截' }
    await new Promise((_, reject) => {
      if (options.signal.aborted) return reject(new Error('aborted'))
      options.signal.addEventListener('abort', () => reject(new Error('aborted')), { once: true })
    })
  }, {
    tools: {
      schemas: () => [{ name: 'read_file', description: 'read', parameters: {} }],
      execute: async ({ calls }) => ({
        results: calls.map(call => ({
          callId: call.id,
          result: { content: [{ type: 'text', text: '42' }], isError: false },
        })),
        additionalContexts: [],
        concluded: false,
      }),
    },
  }, { idleTimeoutMs: 120, timeoutMs: 1000 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '工具之后的第二轮呢？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(rounds, 2)
  assert.equal(end.error, '旁支回答超时（无进展 120 毫秒）')
  assert.equal(end.answer, undefined)
  host.dispose()
})

test('工具忽略 abort 且永不返回：总时长到期仍写超时记录并结束调用', async () => {
  const session = await createSession('btw-tool-hang')
  let rounds = 0
  let toolSignal
  const host = createHost(async function* stream() {
    rounds += 1
    yield { type: 'block-start', index: 0, blockType: 'tool-call' }
    yield { type: 'tool-call-delta', index: 0, id: 'call-1', name: 'hang_tool', argumentsDelta: '{}' }
    yield { type: 'finish', reason: { kind: 'tool-calls' } }
  }, {
    tools: {
      schemas: () => [{ name: 'hang_tool', description: 'never returns', parameters: {} }],
      execute: async ({ signal }) => {
        toolSignal = signal
        await new Promise(() => {})
      },
    },
  }, { idleTimeoutMs: 1000, timeoutMs: 100 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '工具卡死了会怎样？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, '旁支回答超时（总时长 100 毫秒）')
  assert.equal(end.answer, undefined)
  assert.equal(rounds, 1)
  assert.equal(toolSignal.aborted, true)
  host.dispose()
})

test('空闲超时先触发后，更晚到的总时长/正常 finish 不能改写超时原因', async () => {
  const session = await createSession('btw-first-timeout-wins')
  const host = createHost(async function* stream() {
    // 模拟不响应 abort 的流：空闲超时先触发，总时长随后也到期，最后才正常收尾。
    await sleep(250)
    yield { type: 'text-delta', index: 0, text: '迟到正文' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {}, { idleTimeoutMs: 80, timeoutMs: 150 })

  await host.commands.get('btw').handler({
    agent: createAgent(session),
    rawInput: '谁先超时？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, '旁支回答超时（无进展 80 毫秒）', '必须是先触发的空闲超时')
  assert.equal(end.answer, undefined, '超时后正常收尾也不能把半截正文当成回答')
  host.dispose()
})


// ── 输出上限 / reasoning effort ──────────────────────────────────────────
// 现场故障：继承主会话的 effort=max + maxOutputTokens=1500，推理先吃光预算，
// 正文 0 字撞上限，用户只收到一句「旁支回答达到 maxOutputTokens 上限」。

test('撞输出上限但已有正文：交截断的回答，不写成错误', async () => {
  const session = await createSession('btw-truncated-partial')
  const host = createHost(async function* stream() {
    yield { type: 'text-delta', index: 0, text: '先说结论：三条' }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })
  const command = host.commands.get('btw')
  await command.handler({
    agent: createAgent(session),
    rawInput: '结论是什么？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(end.error, undefined, '有正文时不能只回一句上限错误')
  assert.match(end.answer, /先说结论：三条/)
  assert.match(end.answer, /maxOutputTokens=16384/, '截断要标注出来')
  assert.equal(end.truncated, true)
  host.dispose()
})

test('继承主会话的 effort：max 就是 max，旁支不偷偷降档', async () => {
  const session = await createSession('btw-inherit-effort')
  const calls = []
  const host = createHost(async function* stream(options) {
    calls.push(options)
    yield { type: 'text-delta', index: 0, text: '按 max 档回答' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  // 会话请求头带 effort=max（与 profile 的 agent-default-model 一致）
  session.append('request/header', {
    header: { config: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' } },
    reason: 'initial',
  })
  const command = host.commands.get('btw')
  await command.handler({
    agent: createAgent(session),
    rawInput: '现在什么情况？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  assert.equal(calls.length, 1)
  assert.equal(calls[0].reasoningEffort, 'max', '默认 inherit：请求头是 max 就发 max')
  host.dispose()
})

test('推理吃光预算且正文为空：只跑一次、不换档，错误带上限值和用量', async () => {
  const session = await createSession('btw-truncated-empty')
  const calls = []
  const host = createHost(async function* stream(options) {
    calls.push(options)
    yield { type: 'block-start', index: 0, blockType: 'reasoning' }
    yield { type: 'reasoning-delta', index: 0, text: '想很久…' }
    yield { type: 'usage', usage: { inputTokens: 5, outputTokens: 16384, reasoningTokens: 16384, totalTokens: 16389 } }
    yield { type: 'finish', reason: { kind: 'max-tokens' } }
  })
  session.append('request/header', {
    header: { config: { provider: 'deepseek-official', model: 'deepseek-flash', reasoningEffort: 'max' } },
    reason: 'initial',
  })
  const command = host.commands.get('btw')
  await command.handler({
    agent: createAgent(session),
    rawInput: '有结论吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  const [end] = records(session, END)
  assert.equal(calls.length, 1, '不许为了绕开上限把 effort 换掉重试')
  assert.equal(end.error.includes('maxOutputTokens'), true)
  assert.match(end.error, /maxOutputTokens=16384/)
  assert.equal(end.usage.reasoningTokens, 16384, '失败记录留用量，便于判断是不是推理耗尽')
  host.dispose()
})

test('provider 不认这个 effort：摘掉 effort 重试一次（修调用，不是降档选择）', async () => {
  const session = await createSession('btw-unsupported-effort')
  const calls = []
  const host = createHost(async function* stream(options) {
    calls.push(options)
    if (calls.length === 1) {
      yield {
        type: 'finish',
        reason: {
          kind: 'error',
          failure: {
            message: 'pi-ai provider "magpie" model "group/ds-flash" does not support reasoning effort "low"',
            code: 'UNSUPPORTED_REASONING_EFFORT',
          },
        },
      }
      return
    }
    yield { type: 'text-delta', index: 0, text: '照常回答' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  session.append('request/header', {
    header: { config: { provider: 'magpie', model: 'group/ds-flash', reasoningEffort: 'max' } },
    reason: 'initial',
  })
  const command = host.commands.get('btw')
  await command.handler({
    agent: createAgent(session),
    rawInput: '在吗？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  assert.equal(calls.length, 2)
  assert.equal(calls[1].reasoningEffort, undefined)
  const [end] = records(session, END)
  assert.equal(end.error, undefined)
  assert.equal(end.answer, '照常回答')
  host.dispose()
})

test('默认参数：effort 继承会话、上限 16384；显式档位原样下发', () => {
  const defaults = normalizeSettings({})
  assert.equal(defaults.reasoningEffort, 'inherit')
  assert.equal(defaults.maxOutputTokens, 16384)
  assert.equal(defaults.idleTimeoutMs, 120_000)
  assert.equal(defaults.timeoutMs, 600_000, '总时长兜底默认 10 分钟')
  assert.equal(normalizeSettings({ idleTimeoutMs: 0 }).idleTimeoutMs, 120_000, '非法 idle 超时退回默认')
  assert.equal(normalizeSettings({ timeoutMs: -1 }).timeoutMs, 600_000, '非法总时长退回默认')
  assert.equal(formatDuration(120_000), '120 秒')
  assert.equal(formatDuration(600_000), '600 秒')
  assert.equal(formatDuration(100), '100 毫秒')
  assert.equal(
    resolveEffort(defaults, { provider: 'p', model: 'm', reasoningEffort: 'max' }),
    'max',
    '请求头写 max 就必须发 max（不降档）',
  )
  assert.equal(resolveEffort(defaults, { provider: 'p', model: 'm' }), undefined, '请求头没有 effort 就不指定')
  assert.equal(
    resolveEffort(normalizeSettings({ reasoningEffort: 'max' }), { provider: 'p', model: 'm', reasoningEffort: 'off' }),
    'max',
    '显式配置覆盖请求头',
  )
  assert.equal(normalizeSettings({ reasoningEffort: 'nonsense' }).reasoningEffort, 'inherit', '未知取值退回继承')
  assert.equal(normalizeSettings({ maxOutputTokens: 0 }).maxOutputTokens, 16384, '非法上限退回默认')
})
