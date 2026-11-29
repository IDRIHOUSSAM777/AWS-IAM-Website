import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react'
import { ArrowLeft, CheckCircle2, Play, RotateCcw } from 'lucide-react'
import awsLogo from '../assets/aws-logo.png'
import Kyubi from '../kyubi/Kyubi'
import './lab.css'

type Mode = 'closed' | 'missions' | 'sandbox'
type View = 'flow' | 'users' | 'groups' | 'roles' | 'policies' | 'services'
type Effect = 'Allow' | 'Deny'
type Kind = 'S3 bucket' | 'DynamoDB table' | 'EC2 instance' | 'Billing'
type Policy = { name: string; effect: Effect; action: string; resource: string }
type Svc = { id: string; kind: Kind; name: string; arn: string }
type Sim = {
  users: { name: string; mfa: boolean; made?: boolean }[]
  groups: Record<string, string[]>
  roles: { name: string; trust: string }[]
  services: Svc[]
  policies: Policy[]
  attach: Record<string, string[]> // "user:x" | "group:x" | "role:x" -> policy names
}

const KINDS: Kind[] = ['S3 bucket', 'DynamoDB table', 'EC2 instance', 'Billing']
const TRUSTS = ['lambda.amazonaws.com', 'ec2.amazonaws.com']
const ACTIONS: Record<Kind, string[]> = {
  'S3 bucket': ['s3:GetObject', 's3:PutObject', 's3:DeleteObject'],
  'DynamoDB table': ['dynamodb:Query', 'dynamodb:PutItem'],
  'EC2 instance': ['ec2:StartInstances', 'ec2:StopInstances'],
  Billing: ['ce:GetCostAndUsage'],
}
const ARNS: Record<Kind, (n: string) => string> = {
  'S3 bucket': (n) => `arn:aws:s3:::${n}`,
  'DynamoDB table': (n) => `arn:aws:dynamodb:*:*:table/${n}`,
  'EC2 instance': (n) => `arn:aws:ec2:*:*:instance/${n}`,
  Billing: (n) => `arn:aws:billing:::${n}`,
}
const ALL_ACTIONS = ['*', ...['s3', 'dynamodb', 'ec2', 'ce'].map((p) => `${p}:*`), ...KINDS.flatMap((k) => ACTIONS[k])]
const STEPS = ['Sign in', 'Gather policies', 'Look for Deny', 'Look for Allow', 'Decision']

const SCENARIOS = [
  ['Sara reads orders', 'user:sara.dev', 'novashop-orders', 's3:GetObject'],
  ['Lambda queries table', 'role:OrderFunctionRole', 'orders', 'dynamodb:Query'],
  ['Karim opens billing', 'user:karim.fin', 'cost-reports', 'ce:GetCostAndUsage'],
  ['Karim reads orders', 'user:karim.fin', 'novashop-orders', 's3:GetObject'],
] as const

const MISSIONS = [
  { title: 'Create a user', goal: 'Create a user with a password and turn on MFA.', hint: 'Open Users, add a name and an 8+ character password, then flip MFA on.', done: (s: Sim) => s.users.some((u) => u.made && u.mfa) },
  { title: 'Group and policy', goal: 'Attach a policy to a group that has members.', hint: 'Open Groups and attach ReadOrderFiles to Developers.', done: (s: Sim) => Object.entries(s.groups).some(([g, m]) => m.length > 0 && (s.attach[`group:${g}`] ?? []).length > 0) },
  { title: 'Lambda role', goal: 'Give OrderFunctionRole a policy.', hint: 'Open Roles and attach QueryOrdersTable.', done: (s: Sim) => (s.attach['role:OrderFunctionRole'] ?? []).length > 0 },
]

const svc = (kind: Kind, name: string): Svc => ({ id: name, kind, name, arn: ARNS[kind](name) })
const clean = (v: string) => v.trim().replace(/[^A-Za-z0-9._-]/g, '')
const nm = (id: string) => id.slice(id.indexOf(':') + 1)
const cut = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t)

function seed(mode: 'missions' | 'sandbox'): Sim {
  const services = [svc('S3 bucket', 'novashop-orders'), svc('DynamoDB table', 'orders'), svc('EC2 instance', 'dev-servers'), svc('Billing', 'cost-reports')]
  return {
    users: [{ name: 'sara.dev', mfa: false }, { name: 'karim.fin', mfa: false }],
    groups: { Developers: ['sara.dev'], Finance: ['karim.fin'] },
    roles: [{ name: 'OrderFunctionRole', trust: TRUSTS[0] }],
    services,
    policies: [
      { name: 'ReadOrderFiles', effect: 'Allow', action: 's3:GetObject', resource: services[0].arn },
      { name: 'QueryOrdersTable', effect: 'Allow', action: 'dynamodb:Query', resource: services[1].arn },
      { name: 'ViewBilling', effect: 'Allow', action: 'ce:GetCostAndUsage', resource: services[3].arn },
      { name: 'DenyAllS3', effect: 'Deny', action: 's3:*', resource: '*' },
    ],
    attach: mode === 'sandbox'
      ? { 'group:Developers': ['ReadOrderFiles'], 'group:Finance': ['ViewBilling'], 'role:OrderFunctionRole': ['QueryOrdersTable'] }
      : {},
  }
}

// Every policy that reaches an identity: attached to it, or to a group it belongs to.
function gather(s: Sim, who: string) {
  const out: { p: Policy; from: string }[] = []
  const add = (key: string, from: string) =>
    (s.attach[key] ?? []).forEach((n) => {
      const p = s.policies.find((x) => x.name === n)
      if (p) out.push({ p, from })
    })
  add(who, nm(who))
  if (who.startsWith('user:')) {
    for (const [g, members] of Object.entries(s.groups)) if (members.includes(nm(who))) add(`group:${g}`, `group ${g}`)
  }
  return out
}
const hits = (p: Policy, action: string, arn: string) =>
  (p.action === '*' || p.action === action || (p.action.endsWith(':*') && action.startsWith(p.action.slice(0, -1)))) &&
  (p.resource === '*' || p.resource === arn)

const press = (fn: () => void) => ({
  role: 'button',
  tabIndex: 0,
  onClick: fn,
  onKeyDown: (e: KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault()
      fn()
    }
  },
})

interface Props {
  mode: Mode
  onClose: () => void
  onSwitchMode?: (mode: Exclude<Mode, 'closed'>) => void
}

export default function IamLab({ mode, onClose }: Props) {
  const first = mode === 'missions' ? 'missions' : 'sandbox'
  const [sim, setSim] = useState<Sim>(() => seed(first))
  const [view, setView] = useState<View>(first === 'missions' ? 'users' : 'flow')
  const [f, setF] = useState<Record<string, string>>({ user: '', pw: '', group: '', role: '', trust: TRUSTS[0], pol: '', effect: 'Allow', action: 's3:GetObject', res: '*', kind: KINDS[0], svc: '' })
  const [msg, setMsg] = useState('')
  const [req, setReq] = useState({ who: 'user:sara.dev', svcId: 'novashop-orders', action: 's3:GetObject' })
  const [stage, setStage] = useState(0)
  const [toast, setToast] = useState('')
  const timers = useRef<number[]>([])
  const doneBefore = useRef(0)
  const dialogRef = useRef<HTMLDivElement>(null)

  const set = (k: string, v: string) => setF((c) => ({ ...c, [k]: v }))
  const stop = () => {
    timers.current.forEach((t) => window.clearTimeout(t))
    timers.current = []
    setStage(0)
  }
  const run = () => {
    stop()
    ;[1, 2, 3, 4, 5].forEach((n, i) => timers.current.push(window.setTimeout(() => setStage(n), i * 750)))
  }
  const upd = (fn: (s: Sim) => Sim) => {
    setSim(fn)
    stop()
  }
  const goHome = () => {
    onClose()
    window.setTimeout(() => window.scrollTo({ top: 0, behavior: 'smooth' }), 50)
  }
  const go = (v: View) => {
    setView(v)
    setMsg('')
  }

  const done = MISSIONS.map((m) => m.done(sim))
  const doneCount = done.filter(Boolean).length
  const activeMission = done.findIndex((d) => !d)

  useEffect(() => {
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()
    return () => {
      document.body.style.overflow = prev
    }
  }, [])

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.stopImmediatePropagation()
      onClose()
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [onClose])

  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), [])

  useEffect(() => {
    if (mode !== 'missions' || doneCount <= doneBefore.current) {
      doneBefore.current = doneCount
      return
    }
    doneBefore.current = doneCount
    setToast(`Mission ${doneCount} complete`)
    const t = window.setTimeout(() => setToast(''), 2200)
    return () => window.clearTimeout(t)
  }, [doneCount, mode])

  if (mode === 'closed') return null

  // ----- changes the visitor can make -----
  const attach = (k: string, n: string) => {
    if (n) upd((s) => ({ ...s, attach: { ...s.attach, [k]: [...(s.attach[k] ?? []), n] } }))
  }
  const detach = (k: string, n: string) =>
    upd((s) => ({ ...s, attach: { ...s.attach, [k]: (s.attach[k] ?? []).filter((x) => x !== n) } }))

  const addUser = (e: FormEvent) => {
    e.preventDefault()
    const name = clean(f.user)
    if (!name || sim.users.some((u) => u.name === name)) return setMsg('Choose a user name that does not exist yet.')
    if (f.pw.length < 8) return setMsg('The password needs at least 8 characters.')
    upd((s) => ({ ...s, users: [...s.users, { name, mfa: false, made: true }] }))
    setF((c) => ({ ...c, user: '', pw: '' })) // the password is dropped right away
    setMsg('')
  }
  const addGroup = (e: FormEvent) => {
    e.preventDefault()
    const name = clean(f.group)
    if (!name || sim.groups[name]) return setMsg('Choose a group name that does not exist yet.')
    upd((s) => ({ ...s, groups: { ...s.groups, [name]: [] } }))
    set('group', '')
    setMsg('')
  }
  const addRole = (e: FormEvent) => {
    e.preventDefault()
    const name = clean(f.role)
    if (!name || sim.roles.some((r) => r.name === name)) return setMsg('Choose a role name that does not exist yet.')
    upd((s) => ({ ...s, roles: [...s.roles, { name, trust: f.trust }] }))
    set('role', '')
    setMsg('')
  }
  const addPolicy = (e: FormEvent) => {
    e.preventDefault()
    const name = clean(f.pol)
    if (!name || sim.policies.some((p) => p.name === name)) return setMsg('Choose a policy name that does not exist yet.')
    upd((s) => ({ ...s, policies: [...s.policies, { name, effect: f.effect as Effect, action: f.action, resource: f.res }] }))
    set('pol', '')
    setMsg('')
  }
  const addService = (e: FormEvent) => {
    e.preventDefault()
    const name = clean(f.svc).toLowerCase()
    if (!name || sim.services.some((s) => s.id === name)) return setMsg('Choose a service name that does not exist yet.')
    upd((s) => ({ ...s, services: [...s.services, svc(f.kind as Kind, name)] }))
    set('svc', '')
    setMsg('')
  }

  const reset = () => {
    stop()
    setSim(seed(mode === 'missions' ? 'missions' : 'sandbox'))
    doneBefore.current = 0
    setToast('')
    setMsg('')
  }
  // ----- request flow -----
  const ids = [...sim.users.map((u) => `user:${u.name}`), ...sim.roles.map((r) => `role:${r.name}`)]
  const who = ids.includes(req.who) ? req.who : ids[0]
  const sv = sim.services.find((s) => s.id === req.svcId) ?? sim.services[0]
  const action = ACTIONS[sv.kind].includes(req.action) ? req.action : ACTIONS[sv.kind][0]
  const srcs = gather(sim, who)
  const matched = srcs.filter((x) => hits(x.p, action, sv.arn))
  const deny = matched.find((x) => x.p.effect === 'Deny')
  const allow = matched.find((x) => x.p.effect === 'Allow')
  const allowed = !deny && Boolean(allow)
  const isUser = who.startsWith('user:')
  const user = sim.users.find((u) => u.name === nm(who))
  const says = [
    'Pick who sends the request, which service it goes to and which action, then press Run request.',
    isUser
      ? `${nm(who)} signs in with a password${user?.mfa ? ' and MFA' : ''}. Passwords are checked, never stored.`
      : `${nm(who)} has no password. A trusted service assumes the role and receives temporary credentials.`,
    srcs.length
      ? `IAM gathers ${srcs.length} polic${srcs.length === 1 ? 'y' : 'ies'}: ${srcs.map((x) => `${x.p.name} (${x.from})`).join(', ')}.`
      : `IAM finds no policy attached to ${nm(who)}, directly or through a group.`,
    deny ? `Explicit Deny in ${deny.p.name}. A Deny beats every Allow.` : 'No explicit Deny matches this action on this service.',
    deny ? 'IAM stops here: no Allow can save the request.' : allow ? `${allow.p.name} allows ${action} on ${sv.name}.` : 'No Allow matches this request.',
    allowed ? `ALLOW. The request reaches ${sv.name}.` : `DENY. ${deny ? 'The explicit Deny wins.' : 'Nothing allows it, so IAM refuses by default.'}`,
  ]
  const scenario = SCENARIOS.findIndex(([, w, s, a]) => w === who && s === sv.id && a === action)

  const ROW = 38
  const SROW = 54
  const idH = ids.length * ROW + 34
  const H = Math.max(idH, sim.services.length * SROW + 10, 180)
  const mid = H / 2
  const svIndex = sim.services.indexOf(sv)
  const packet =
    stage <= 1
      ? [210, 30 + ids.indexOf(who) * ROW + 15]
      : stage < 5
        ? [320, mid + 10]
        : [430, 4 + svIndex * SROW + 23]

  const attached = (k: string) => (
    <div className="lab-attach">
      {(sim.attach[k] ?? []).map((n) => (
        <span className="lab-chip" key={n}>
          {n}
          <button type="button" aria-label={`Detach ${n}`} onClick={() => detach(k, n)}>×</button>
        </span>
      ))}
      <select aria-label="Attach a policy" value="" onChange={(e) => attach(k, e.target.value)}>
        <option value="">+ Attach policy</option>
        {sim.policies.filter((p) => !(sim.attach[k] ?? []).includes(p.name)).map((p) => <option key={p.name}>{p.name}</option>)}
      </select>
    </div>
  )

  const nav: [View, string, number][] = [
    ['flow', 'Request flow', 0],
    ['users', 'Users', sim.users.length],
    ['groups', 'Groups', Object.keys(sim.groups).length],
    ['roles', 'Roles', sim.roles.length],
    ['policies', 'Policies', sim.policies.length],
    ['services', 'Services', sim.services.length],
  ]

  return (
    <div ref={dialogRef} tabIndex={-1} className="lab-backdrop" role="dialog" aria-modal="true" aria-label="IAM Lab">
      <header className="bar lab-top">
        <div className="w nav">
          <button type="button" className="logo lab-home" onClick={goHome} aria-label="AWS Student Builder, back to the main page"><img src={awsLogo} alt="AWS" /></button>
          <span className="nav-brand-name">IAM Lab</span>
          <button type="button" className="lab-icon" onClick={reset} aria-label="Reset the lab" title="Reset the lab"><RotateCcw size={16} /></button>
          <button type="button" className="pill lab-return" onClick={onClose}><ArrowLeft size={14} aria-hidden="true" /> Return</button>
        </div>
      </header>

      <div className="lab-shell">
        <nav className="lab-side" aria-label="Lab sections">
          {nav.map(([id, label, count]) => (
            <button key={id} type="button" className={`${view === id ? 'on ' : ''}${id === 'flow' ? 'lab-flow' : ''}`} aria-current={view === id ? 'page' : undefined} onClick={() => go(id)}>
              <span>{label}</span>
              {count > 0 && <i>{count}</i>}
            </button>
          ))}
          {mode === 'missions' && (
            <div className="lab-missions">
              <p>Missions {doneCount}/{MISSIONS.length}</p>
              <ol>
                {MISSIONS.map((m, i) => (
                  <li key={m.title} className={done[i] ? 'done' : i === activeMission ? 'on' : ''}>
                    <b>{done[i] ? <CheckCircle2 size={14} aria-label="Done" /> : i + 1}</b>
                    <span>{m.title}</span>
                    {i === activeMission && <small>{m.goal} {m.hint}</small>}
                  </li>
                ))}
              </ol>
            </div>
          )}
        </nav>

        <main className="lab-main">
          {mode === 'missions' && doneCount === MISSIONS.length && (
            <div className="lab-complete">
              <p><b>Lab complete.</b> You built a user, a group policy and a role.</p>
              <button type="button" className="btn" onClick={() => { go('flow'); setReq({ who: SCENARIOS[1][1], svcId: SCENARIOS[1][2], action: SCENARIOS[1][3] }); run() }}>
                <Play size={13} aria-hidden="true" /> Test a request
              </button>
            </div>
          )}
          {msg && <p className="lab-err" role="alert">{msg}</p>}

          {view === 'flow' && (
            <section className="lab-panel">
              <h3 className="lab-h">Request flow</h3>
              <p className="lab-lead">Click an identity, a service and an action. IAM checks the same steps for every request.</p>
              <div className="lab-tabs" role="group" aria-label="Scenarios">
                {SCENARIOS.map(([label, w, s, a], i) => (
                  <button key={label} type="button" aria-pressed={scenario === i} onClick={() => { setReq({ who: w, svcId: s, action: a }); run() }}>{i + 1} {label}</button>
                ))}
              </div>
              <div className="lab-card">
                <ol className="lab-steps" aria-label="Decision workflow">
                  {STEPS.map((s, i) => <li key={s} className={stage > i + 1 ? 'done' : stage === i + 1 ? 'on' : ''}>{s}</li>)}
                </ol>
                <div className="lab-scroll">
                  <svg className="lab-svg" viewBox={`0 0 640 ${H}`} role="group" aria-label="Request flow from identity through IAM to a service">
                    <rect className="lab-frame" x="0" y="0" width="170" height={idH} />
                    <text className="lab-cap" x="85" y="19" textAnchor="middle">Identities</text>
                    {ids.map((id, i) => (
                      <g key={id} className={`lab-node${who === id ? ' on' : ''}`} transform={`translate(8 ${30 + i * ROW})`} aria-pressed={who === id} aria-label={`Identity ${nm(id)}`} {...press(() => { setReq({ ...req, who: id }); stop() })}>
                        <rect width="154" height="30" />
                        <text x="10" y="19">{cut(nm(id), 18)}</text>
                      </g>
                    ))}
                    <path className="lab-wire" d={`M170 ${mid} H250`} />
                    {sim.services.map((s, i) => <path key={s.id} className="lab-wire" d={`M390 ${mid} L470 ${4 + i * SROW + 23}`} />)}
                    <g className="lab-iam">
                      <rect x="250" y={mid - 70} width="140" height="140" />
                      <text className="lab-iam-t" x="320" y={mid - 38} textAnchor="middle">IAM</text>
                      <text className="lab-dim" x="320" y={mid - 20} textAnchor="middle">policy check</text>
                      {(stage === 0 || stage === 5) && <text className="lab-act" x="320" y={mid + 14} textAnchor="middle">{cut(action, 18)}</text>}
                    </g>
                    {sim.services.map((s, i) => {
                      const picked = s.id === sv.id
                      return (
                        <g key={s.id} className={`lab-node${picked ? ' on' : ''}${picked && stage === 5 ? (allowed ? ' ok' : ' no') : ''}`} transform={`translate(470 ${4 + i * SROW})`} aria-pressed={picked} aria-label={`Service ${s.name}`} {...press(() => { setReq({ ...req, svcId: s.id, action: ACTIONS[s.kind][0] }); stop() })}>
                          <rect width="170" height="46" />
                          <text x="10" y="19">{cut(s.name, 20)}</text>
                          <text className="lab-dim" x="10" y="35">{s.kind}</text>
                          {picked && stage === 5 && <text className="lab-badge" x="160" y="35" textAnchor="end">{allowed ? 'ALLOW' : 'DENY'}</text>}
                        </g>
                      )
                    })}
                    <g className={`lab-packet${stage === 5 && !allowed ? ' no' : ''}`} style={{ transform: `translate(${packet[0]}px, ${packet[1]}px)`, opacity: stage === 0 ? 0 : 1 }}>
                      <rect x="-52" y="-11" width="104" height="22" rx="2" />
                      <text y="4" textAnchor="middle">{cut(action, 15)}</text>
                    </g>
                  </svg>
                </div>
                <div className="lab-actions" role="group" aria-label="Action">
                  <span>Action</span>
                  {ACTIONS[sv.kind].map((a) => (
                    <button key={a} type="button" aria-pressed={a === action} onClick={() => { setReq({ ...req, action: a }); stop() }}>{a}</button>
                  ))}
                  <button type="button" className="btn lab-run" onClick={run} disabled={stage > 0 && stage < 5}>
                    <Play size={13} aria-hidden="true" /> {stage > 0 && stage < 5 ? 'Checking…' : 'Run request'}
                  </button>
                </div>
                <p className={`lab-say${stage === 5 ? (allowed ? ' ok' : ' no') : ''}`} aria-live="polite">{says[stage]}</p>
              </div>
            </section>
          )}

          {view === 'users' && (
            <section className="lab-panel">
              <h3 className="lab-h">Users</h3>
              <p className="lab-lead">A user is a person or app with its own sign-in. A new user can do nothing until a policy reaches it.</p>
              <form className="lab-form" onSubmit={addUser}>
                <label>User name<input value={f.user} onChange={(e) => set('user', e.target.value)} placeholder="lina.ops" maxLength={32} autoComplete="off" /></label>
                <label>Password<input type="password" value={f.pw} onChange={(e) => set('pw', e.target.value)} placeholder="8 characters or more" autoComplete="new-password" /></label>
                <button className="btn" type="submit">Create user</button>
              </form>
              <p className="lab-note">The password is checked for length, then discarded. It is never saved or sent anywhere.</p>
              <ul className="lab-list">
                {sim.users.map((u) => (
                  <li key={u.name} className="lab-card">
                    <div className="lab-line">
                      <strong>{u.name}</strong>
                      <span className="lab-dim">{Object.entries(sim.groups).filter(([, m]) => m.includes(u.name)).map(([g]) => g).join(', ') || 'no group'}</span>
                      <button type="button" className={`lab-switchbtn${u.mfa ? ' on' : ''}`} aria-pressed={u.mfa} onClick={() => upd((s) => ({ ...s, users: s.users.map((x) => (x.name === u.name ? { ...x, mfa: !x.mfa } : x)) }))}>MFA {u.mfa ? 'on' : 'off'}</button>
                    </div>
                    {attached(`user:${u.name}`)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view === 'groups' && (
            <section className="lab-panel">
              <h3 className="lab-h">Groups</h3>
              <p className="lab-lead">Attach a policy to a group once, and every member receives it.</p>
              <form className="lab-form" onSubmit={addGroup}>
                <label>Group name<input value={f.group} onChange={(e) => set('group', e.target.value)} placeholder="Support" maxLength={32} autoComplete="off" /></label>
                <button className="btn" type="submit">Create group</button>
              </form>
              <ul className="lab-list">
                {Object.entries(sim.groups).map(([g, members]) => (
                  <li key={g} className="lab-card">
                    <div className="lab-line">
                      <strong>{g}</strong>
                      <span className="lab-dim">{members.length} member{members.length === 1 ? '' : 's'}</span>
                    </div>
                    <div className="lab-attach">
                      {members.map((m) => <span className="lab-chip user" key={m}>{m}</span>)}
                      <select aria-label={`Add a member to ${g}`} value="" onChange={(e) => e.target.value && upd((s) => ({ ...s, groups: { ...s.groups, [g]: [...s.groups[g], e.target.value] } }))}>
                        <option value="">+ Add member</option>
                        {sim.users.filter((u) => !members.includes(u.name)).map((u) => <option key={u.name}>{u.name}</option>)}
                      </select>
                    </div>
                    {attached(`group:${g}`)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view === 'roles' && (
            <section className="lab-panel">
              <h3 className="lab-h">Roles</h3>
              <p className="lab-lead">A role has no password. A trusted service assumes it and gets temporary credentials.</p>
              <form className="lab-form" onSubmit={addRole}>
                <label>Role name<input value={f.role} onChange={(e) => set('role', e.target.value)} placeholder="ReportsRole" maxLength={40} autoComplete="off" /></label>
                <label>Trusted service<select value={f.trust} onChange={(e) => set('trust', e.target.value)}>{TRUSTS.map((t) => <option key={t}>{t}</option>)}</select></label>
                <button className="btn" type="submit">Create role</button>
              </form>
              <ul className="lab-list">
                {sim.roles.map((r) => (
                  <li key={r.name} className="lab-card">
                    <div className="lab-line"><strong>{r.name}</strong><span className="lab-dim">trusted by {r.trust}</span></div>
                    {attached(`role:${r.name}`)}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view === 'policies' && (
            <section className="lab-panel">
              <h3 className="lab-h">Policies</h3>
              <p className="lab-lead">A policy says Allow or Deny for one action on one resource. Flip an effect to see how a Deny wins.</p>
              <form className="lab-form" onSubmit={addPolicy}>
                <label>Policy name<input value={f.pol} onChange={(e) => set('pol', e.target.value)} placeholder="ReadReports" maxLength={40} autoComplete="off" /></label>
                <label>Effect<select value={f.effect} onChange={(e) => set('effect', e.target.value)}><option>Allow</option><option>Deny</option></select></label>
                <label>Action<select value={f.action} onChange={(e) => set('action', e.target.value)}>{ALL_ACTIONS.map((a) => <option key={a}>{a}</option>)}</select></label>
                <label>Resource<select value={f.res} onChange={(e) => set('res', e.target.value)}><option value="*">All resources (*)</option>{sim.services.map((s) => <option key={s.id} value={s.arn}>{s.name}</option>)}</select></label>
                <button className="btn" type="submit">Create policy</button>
              </form>
              <ul className="lab-list">
                {sim.policies.map((p) => (
                  <li key={p.name} className="lab-card lab-line">
                    <strong>{p.name}</strong>
                    <code>{p.action}</code>
                    <code className="lab-dim">{p.resource === '*' ? 'all resources' : cut(p.resource, 36)}</code>
                    <button type="button" className={`lab-effect ${p.effect}`} aria-label={`${p.name} is ${p.effect}. Switch effect`} onClick={() => upd((s) => ({ ...s, policies: s.policies.map((x) => (x.name === p.name ? { ...x, effect: x.effect === 'Allow' ? 'Deny' : 'Allow' } : x)) }))}>{p.effect}</button>
                  </li>
                ))}
              </ul>
            </section>
          )}

          {view === 'services' && (
            <section className="lab-panel">
              <h3 className="lab-h">Services</h3>
              <p className="lab-lead">Services are the resources a request can reach. Add one, then write a policy for it.</p>
              <form className="lab-form" onSubmit={addService}>
                <label>Type<select value={f.kind} onChange={(e) => set('kind', e.target.value)}>{KINDS.map((k) => <option key={k}>{k}</option>)}</select></label>
                <label>Name<input value={f.svc} onChange={(e) => set('svc', e.target.value)} placeholder="invoices" maxLength={32} autoComplete="off" /></label>
                <button className="btn" type="submit">Add service</button>
              </form>
              <ul className="lab-list">
                {sim.services.map((s) => (
                  <li key={s.id} className="lab-card lab-line"><strong>{s.name}</strong><span className="lab-dim">{s.kind}</span><code className="lab-dim">{s.arn}</code></li>
                ))}
              </ul>
            </section>
          )}
        </main>
      </div>

      {toast && <div className="lab-toast" role="status"><CheckCircle2 size={15} aria-hidden="true" /> {toast}</div>}
      <Kyubi />
    </div>
  )
}