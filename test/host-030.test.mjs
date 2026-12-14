/**
 * DSH 0.3 专属回归：真实 Session 类 + 真实工具服务形状。
 *
 * 背景（review-01 P1-1）：0.3 把 Session 与 appendPluginRecord/pluginRecordOf 一起
 * 移到了 dsh-session-store。链接安装若解析不到 session-store，插件会回退到旧
 * dsh-session 的 helper，写入 0.3 Session 时被 `instanceof Session` 拒绝：
 * `Receiver must be an instance of class Session`。
 *
 * 这里补齐 0.2.x 测试覆盖不到的三件事：
 * 1. 记录 helper 必须来自构造当前 Session 的 dsh-session-store；
 * 2. 0.2.x/旧安装写下的 start/end 记录在 0.3 仍可读、无参 /btw 仍能重开；
 * 3. 0.3 ToolsService 只有 getAll(scope)：要用 projectToolSchema 投影工具 schema，
 *    否则旁支会静默退化成纯问答。
 *
 * 0.2.x 环境没有 dsh-session-store，整份文件跳过。
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { apply, __test } from '../lib/index.js'

const storeModule = await import('@deepseek-ai/dsh-session-store').catch(() => undefined)
const opts = storeModule === undefined
  ? { skip: 'dsh-session-store is not installed (0.2.x SDK)' }
  : {}
const { appendPluginRecord } = storeModule ?? {}

const { START, END, REOPEN } = __test

import { createSession } from './session-fixture.mjs'

function createHost(streamFactory, extra = {}) {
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
  apply(ctx, {})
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

function records(session, type) {
  return session.snapshotEvents()
    .filter(event => event.type === type)
    .map(event => event.data)
}

function agentOf(session) {
  return { session, options: { provider: 'fake', model: 'fake-model' } }
}

async function waitFor(predicate, timeoutMs = 2000) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 5))
  }
}

test('0.3: plugin record helper 来自 dsh-session-store', opts, () => {
  assert.equal(__test.recordHelpersSource, '@deepseek-ai/dsh-session-store')
})

test('0.3: 旧安装写下的 start/end 记录仍可读，无参 /btw 能重开', opts, async () => {
  const session = await createSession('btw-030-history')
  // 与生产 0.2.2 记录逐字段同形（取自真实冷归档 plugin:dsh-btw/start|end）。
  appendPluginRecord(session, START, {
    btwId: 'legacy-btw-1',
    question: '进展如何？',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    startedAt: Date.now() - 60_000,
    reasoningEffort: 'max',
  })
  appendPluginRecord(session, END, {
    btwId: 'legacy-btw-1',
    question: '进展如何？',
    provider: 'deepseek-official',
    model: 'deepseek-flash',
    elapsedMs: 1200,
    answer: '正在跑真实 0.3 会话测试。',
  })

  const host = createHost(async function* stream() {
    yield { type: 'text-delta', index: 0, text: '不应调用模型' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const result = await host.commands.get('btw').handler({
    agent: agentOf(session),
    rawInput: '  ',
    signal: new AbortController().signal,
  })
  assert.equal(result.kind, 'success')

  const reopens = records(session, REOPEN)
  assert.equal(reopens.length, 1)
  assert.equal(reopens[0].reopenedFrom, 'legacy-btw-1')
  assert.equal(reopens[0].question, '进展如何？')
  assert.equal(reopens[0].answer, '正在跑真实 0.3 会话测试。')
  assert.equal(session.deriveMessages().length, 0, '重开只写 plugin record，不进模型历史')
  host.dispose()
})

test('0.3: tools 只有 getAll 时用 projectToolSchema 投影，而不是退化成纯问答', opts, async () => {
  const definitions = [{
    name: 'read_file',
    description: 'read a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] },
  }]
  let toolsScopes = 0
  let captured
  const session = await createSession('btw-030-tools')
  const host = createHost(async function* stream(options) {
    captured = options
    yield { type: 'text-delta', index: 0, text: '读完了' }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }, {
    tools: {
      getAll(scope) {
        toolsScopes += 1
        assert.equal(scope, agent, '工具清单必须按当前 agent scope 取')
        return definitions
      },
    },
  })
  const agent = agentOf(session)
  await host.commands.get('btw').handler({
    agent,
    rawInput: 'a.txt 里是什么？',
    signal: new AbortController().signal,
  })
  await waitFor(() => records(session, END).length === 1)

  assert.equal(toolsScopes, 1, '0.3 下应当走 getAll 分支')
  assert.deepEqual(captured.tools, [{
    name: 'read_file',
    description: 'read a file',
    parameters: definitions[0].parameters,
  }], 'getAll 的可见定义要投影成模型侧 schema')
  assert.equal(records(session, END)[0].answer, '读完了')
  host.dispose()
})
