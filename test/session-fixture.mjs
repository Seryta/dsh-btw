/**
 * 测试用真实 Session 工厂（跨 0.2.x / 0.3）。
 *
 * 0.3：Session 的 requestHeader()/deriveMessages() 依赖 data 绑定的 ctx.sessionData；
 * 手工 new ArraySessionData 会以 undefined service 失败（getState of undefined）。
 * 这里按宿主真实装配：用 cordis Context 挂 dsh-session-data-persisted 与
 * dsh-session-store，再 ctx.sessionData.create() → sessions.prepare/enter/announce。
 * 无持久化后端时数据只留内存，足够测试写入、派生与 request/header 路由，不落盘。
 *
 * 0.2.x：没有 dsh-session-store / persisted data 服务，继续用 Session.create()。
 */
import { SessionId } from '@deepseek-ai/dsh-session'

const storeModule = await import('@deepseek-ai/dsh-session-store').catch(() => undefined)

let sessionData
let store
if (storeModule !== undefined) {
  const [{ Context }, { default: PersistedSessionData }, { default: SessionStore }] = await Promise.all([
    import('@deepseek-ai/cordis'),
    import('@deepseek-ai/dsh-session-data-persisted'),
    import('@deepseek-ai/dsh-session-store'),
  ])
  const ctx = new Context()
  const dataOwner = ctx.plugin(PersistedSessionData)
  const storeOwner = ctx.plugin(SessionStore)
  await Promise.all([dataOwner.await(), storeOwner.await()])
  sessionData = ctx.sessionData
  store = ctx.sessions
}

export async function createSession(id, meta = { cwd: '/tmp' }) {
  const { Session } = storeModule ?? await import('@deepseek-ai/dsh-session')
  if (typeof Session.create === 'function') return Session.create(SessionId(id))
  const data = await sessionData.create(id, meta)
  // 与宿主一致：store.prepare → enter → announce。未进入 store 的 detached Session
  // 拿不到 request/header 等 sessionData 状态（requestHeader() 会读不到路由）。
  const session = store.prepare(data, { mode: 'create' })
  store.enter(session)
  store.announce(session)
  return session
}
