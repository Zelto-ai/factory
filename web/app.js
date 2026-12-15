const paths = {
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  close: 'M6 6l12 12M6 18 18 6',
  pipeline: 'M4 3h6v6H4zM14 15h6v6h-6zM7 9v6q0 3 3 3h4',
  runs: 'M3 12a9 9 0 1 0 2-6L3 8m0-5v5h5m4-1v5l3 2',
  sessions: 'M3 4h18v14H8l-5 3zM7 9l3 2-3 2m6 0h4',
  git: 'M6 3v12M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0ZM21 6a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm-3 3q0 9-9 9',
  settings:
    'M4 7h5m5 0h6M4 17h9m5 0h2M14 7a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0ZM18 17a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z',
  play: 'M6 4l13 8-13 8z',
  right: 'M9 6l6 6-6 6',
  down: 'M6 9l6 6 6-6',
  arrowUp: 'M12 20V4m-6 6 6-6 6 6',
  arrowDown: 'M12 4v16m-6-6 6 6 6-6',
  template: 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6m-6 4h4',
  agent:
    'M12 3v4M9 3h6M6 7h12q3 0 3 3v7q0 3-3 3H6q-3 0-3-3v-7q0-3 3-3ZM9 12v3m6-3v3M1 12v3m22-3v3',
  review:
    'M14 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0ZM2 20v-2q0-4 6-4h3m3 3 2.5 2.5L22 14',
  handoff:
    'M4 6h10q5 0 5 5v7m-4-4 4 4 4-4M4 18h3q4 0 4-4V6M6 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0Z',
  input: 'M4 12h12m-5-5 5 5-5 5M15 4h5v16h-5',
  check: 'M4 12l5 5L20 6',
  trash: 'M3 6h18M9 6V3h6v3M6 6l1 15h10l1-15m-8 4v7m4-7v7',
  fit: 'M9 4H4v5m11-5h5v5M4 15v5h5m6 0h5v-5',
  menu: 'M4 6h16M4 12h16M4 18h16',
  copy: 'M9 9h11v12H9zM15 6V3H4v12h2',
}
const types = {
  agent: ['Agent', 'Send instructions and input to a model.'],
  template: ['Template', 'Format the input with a text template.'],
  review: ['Human review', 'Pause for an edit, approval or rejection.'],
  handoff: ['Handoff', 'Continue in another pipeline.'],
}
const $ = (sel) => document.querySelector(sel)
const app = $('#app'),
  dialog = $('dialog')
const esc = (s) =>
  String(s ?? '').replace(
    /[&<>"']/g,
    (c) =>
      ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[
        c
      ],
  )
const icon = (name) =>
  `<svg viewBox="0 0 24 24" fill="${name === 'play' ? 'currentColor' : 'none'}" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="${paths[name]}"/></svg>`
const btn = (action, name, label, cls = 'icon', disabled = false) =>
  `<button type="button" data-action="${action}" class="${cls}" aria-label="${label}" title="${label}" ${disabled ? 'disabled' : ''}>${icon(name)}${cls.includes('icon') ? '' : label}</button>`
const glyph = (k) => `<span class="glyph ${k}">${icon(k)}</span>`
const options = (pairs, value) =>
  pairs
    .map(
      ([k, v]) =>
        `<option value="${esc(k)}" ${k === value ? 'selected' : ''}>${esc(v)}</option>`,
    )
    .join('')
const api = async (url, body) => {
  const r = await fetch(
    '/api/' + url,
    body && {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
  )
  if (!r.ok) throw new Error(await r.text())
  return r.json()
}
let state,
  selected,
  step = matchMedia('(max-width:865px)').matches ? -1 : 1,
  zoom = 1,
  busy = false
let toastTimer,
  edited = false
function notice(message, error = false) {
  if (dialog.open) {
    const el = $('#message')
    el.textContent = message
    el.className = error ? 'alert' : 'muted'
    el.hidden = false
    el.scrollIntoView({ block: 'nearest' })
    return
  }
  clearTimeout(toastTimer)
  $('#toast').textContent = message
  $('#toast').hidden = false
  toastTimer = setTimeout(
    () => ($('#toast').hidden = true),
    error ? 5500 : 2500,
  )
}
function modal(title, body) {
  dialog.innerHTML = `<div class="panel-title"><h2 id="dialog-title" style="font:inherit">${esc(title)}</h2>${btn('close', 'close', 'Close')}</div><div class="form">${body}<div id="message" hidden></div></div>`
  if (!dialog.open) dialog.showModal()
  dialog.scrollTop = 0
  dialog.querySelector('[autofocus]')?.focus()
}
const pipeline = () => state.workspace.pipelines.find((p) => p.id === selected)
const waiting = (r) =>
  !r.failure && !r.rejected && r.outputs.length < r.plan.length
const status = (r) =>
  r.failure
    ? 'Failed'
    : r.rejected
      ? 'Rejected'
      : !waiting(r)
        ? 'Completed'
        : r.plan[r.outputs.length].step.kind === 'review'
          ? 'Needs approval'
          : 'Needs reply'
async function refresh() {
  state = await api('state')
  if (!pipeline()) selected = state.workspace.pipelines[0].id
  if (step >= pipeline().steps.length) step = 0
  render()
}
async function change(edit, after) {
  if (busy) return
  busy = true
  const scope = dialog.open ? dialog : app
  scope.inert = true
  if (dialog.open) notice('Working…')
  try {
    const res = await api('edit', { base: state.workspace, ...edit })
    dialog.close()
    await refresh()
    after?.(res)
  } finally {
    busy = false
    scope.inert = false
  }
}
async function save(mutator, next = step, id = selected) {
  const workspace = structuredClone(state.workspace)
  mutator(
    workspace.pipelines.find((p) => p.id === selected),
    workspace.pipelines,
  )
  await change({ action: 'save', workspace }, () => {
    selected = id
    step = next
    render()
    $('.node.active')?.scrollIntoView({ block: 'nearest' })
    notice('Saved to factory.json')
  })
}

function render() {
  edited = false
  const p = pipeline(),
    git = state.git,
    pipelines = state.workspace.pipelines
  const pending = state.runs.filter(waiting).length
  const scroll = $('.scroller')?.scrollTop || 0
  const prev = app.dataset.pipeline
  app.dataset.pipeline = selected
  document.title = p.name + ' · Factory'
  app.className = step < 0 ? 'closed' : ''
  app.innerHTML = `
    <nav>
      <div class="brand"><img class="day" src="/factory-light.svg" alt="Factory"><img class="night" src="/factory-dark.svg" alt="Factory"><div class="spacer"></div>${btn('hide-nav', 'close', 'Close menu', 'icon mobile')}</div>
      <button data-action="history">${icon('runs')}Run history${pending ? `<span class="badge">${pending}</span>` : ''}</button>
      ${btn('sessions', 'sessions', 'Sessions', 'nav')}
      <div class="section">Pipelines${btn('create', 'plus', 'New pipeline')}</div>
      ${pipelines.map((q, i) => `<button data-action="pipeline:${i}" class="${p === q ? 'selected' : ''}">${icon('pipeline')}<span class="truncate">${esc(q.name)}</span></button>`).join('')}
      <div class="spacer"></div>
      <hr>
      <button data-action="git">${icon('git')}Git changes${git?.dirty ? '<span class="badge">1</span>' : ''}</button>
      ${btn('settings', 'settings', 'Appearance', 'nav')}
    </nav>
    <header>
      ${btn('menu', 'menu', 'Menu', 'icon mobile')}
      <span class="crumb row">Pipelines ${icon('right')}</span>
      <h1 class="truncate">${esc(p.name)}</h1>${btn('rename', 'down', 'Pipeline settings')}
      <div class="spacer"></div>
      <button class="branch" data-action="git">${icon('git')}<span class="truncate">${esc(git?.branch || 'Git offline')}</span></button>
      <span class="divider"></span>
      ${btn('run', 'play', 'Run pipeline', 'primary')}
    </header>
    <main>
      <div class="scroller">
        <div class="flow">
          <div class="row endpoint">${icon('input')}Input</div>
          ${p.steps
            .map((s, i) => {
              const target = pipelines.find((q) => q.id === s.target)
              const sub =
                types[s.kind][0] +
                (target
                  ? ' · ' + target.name
                  : s.kind === 'agent'
                    ? ' · ' +
                      (s.session === 'manual' ? 'Manual session' : s.session)
                    : '')
              return `${link(i)}<button class="node ${step === i ? 'active' : ''}" data-action="step:${i}" aria-pressed="${step === i}">
              ${glyph(s.kind)}<span class="info"><strong class="truncate">${esc(s.name)}</strong><small class="truncate">${esc(sub)}</small></span>
              <span class="num">${String(i + 1).padStart(2, '0')}</span></button>`
            })
            .join('')}
          ${p.steps.at(-1).kind === 'handoff' ? '' : `${link(p.steps.length)}<div class="row endpoint">${icon('check')}Output</div>`}
        </div>
      </div>
      <div class="tools">${btn('minus', 'minus', 'Zoom out')}<button class="percent" data-action="reset" title="Reset zoom">${Math.round(zoom * 100)}%</button>${btn('plus', 'plus', 'Zoom in')}${btn('fit', 'fit', 'Fit pipeline')}</div>
    </main>
    <aside>${step < 0 ? '' : inspector(p)}</aside>`
  if (prev === selected) $('.scroller').scrollTop = scroll
}
function link(i) {
  return `<div class="link">${btn('add:' + i, 'plus', 'Insert step ' + (i + 1))}</div>`
}
function inspector(p) {
  const s = p.steps[step]
  return `<div class="panel-title">Step settings${btn('deselect', 'close', 'Close settings')}</div>
    <form id="editor" class="form">
      <label>Step name<input name="name" required value="${esc(s.name)}" maxlength="100"></label>
      <label>Step type<select name="kind" id="kind">${options(
        Object.entries(types)
          .filter(([k]) => k !== 'handoff' || step === p.steps.length - 1)
          .map(([k, [label]]) => [k, label]),
        s.kind,
      )}</select></label>
      <div id="fields">${fields(s)}</div>
      <button class="primary" type="submit">Save changes</button>
    </form>
    <footer>${btn('up', 'arrowUp', 'Move up', 'icon', !step || s.kind === 'handoff')}${btn('down', 'arrowDown', 'Move down', 'icon', step === p.steps.length - 1 || p.steps[step + 1]?.kind === 'handoff')}
      <div class="spacer"></div>${btn('delete-step', 'trash', 'Delete step', 'icon danger', p.steps.length === 1)}</footer>`
}
function fields(s) {
  const other = state.workspace.pipelines.filter((p) => p.id !== selected)
  const sessions = [
    ...new Set(
      [...state.sessions, s.session].filter((k) => k && k !== 'manual'),
    ),
  ]
  if (s.kind === 'handoff')
    return `<label>Destination<select name="target" required>${options(
      other.map((p) => [p.id, p.name]),
      s.target,
    )}</select><small>${other.length ? 'Pass the current output to the next pipeline.' : 'Create a second pipeline first.'}</small></label>`
  if (s.kind === 'template')
    return `<label>Template<textarea name="template" rows="7" required>${esc(s.template)}</textarea><small>Use {{input}} to insert the previous output.</small></label>`
  const agent = s.kind === 'agent'
  return `${agent ? `<label style="margin-bottom:19px">Session<select name="session">${options([['manual', 'Manual session'], ...sessions.map((k) => [k, k + (state.sessions.includes(k) ? '' : ' (offline)')])], s.session)}</select><small>Use a session you have open or configure a local command in Sessions.</small></label>` : ''}
  <label>${agent ? 'Instructions' : 'Review instructions'}<textarea rows="7" name="prompt" ${agent ? 'required' : ''}>${esc(s.prompt)}</textarea>
  <small>${agent ? 'The previous output follows these instructions.' : 'The run pauses here until you approve or reject the output.'}</small></label>`
}
function newStep(kind) {
  const name = types[kind][0]
  return {
    name,
    kind,
    ...{
      agent: { session: 'manual', prompt: 'Summarize the input.' },
      template: { template: '{{input}}' },
      review: { prompt: 'Check the output before continuing.' },
      handoff: {
        target: state.workspace.pipelines.find((p) => p.id !== selected)?.id,
      },
    }[kind],
  }
}
function showRun(id) {
  const r = state.runs.find((r) => r.id === id)
  const n = r.outputs.length,
    current = r.plan[n],
    value = r.outputs.at(-1) ?? r.input
  const trace = `<details><summary>Run trace · ${n} of ${r.plan.length} steps</summary><pre>${esc(r.input)}</pre>${r.plan.map(({ pipeline, step: s }, i) => `<p>${i + 1}. ${esc(pipeline)} / ${esc(s.name)}</p>${i < n ? `<pre>${esc(r.outputs[i])}</pre>` : ''}`).join('')}</details>`
  let body
  if (!waiting(r)) {
    body = `${r.failure ? `<p class="alert">${esc(r.failure)}</p>` : ''}<span class="label">${r.failure || r.rejected ? 'Last input' : 'Final output'}</span><pre id="payload">${esc(value)}</pre>${btn('copy', 'copy', 'Copy text', 'secondary')}`
  } else if (current.step.kind === 'review') {
    body = `<p>${esc(current.step.prompt)}</p><label>Review and edit<textarea id="value" rows="8">${esc(value)}</textarea></label>
      <div class="row between"><button class="secondary danger" data-action="decide:${id}:reject">Reject run</button>${btn('decide:' + id + ':approve', 'check', 'Approve & continue', 'primary')}</div>`
  } else {
    body = `<p>Copy this prompt into your model session, then paste its response below.</p>
      <pre id="payload">${esc(current.step.prompt + '\n\n' + value)}</pre>${btn('copy', 'copy', 'Copy prompt', 'secondary')}
      <label>Model response<textarea id="value" rows="5" placeholder="Paste the reply here"></textarea></label>
      <button class="primary" data-action="decide:${id}:reply">Continue</button>`
  }
  modal(
    status(r),
    `<h3>${esc(current ? current.pipeline + ' / ' + current.step.name : r.plan[0].pipeline)}</h3>${body}${trace}`,
  )
}
function preferences() {
  const root = document.documentElement
  root.dataset.mode = localStorage.mode || 'light'
  root.dataset.grid = localStorage.grid || 'on'
  if (/^#[\da-f]{6}$/i.test(localStorage.accent))
    root.style.setProperty('--accent', localStorage.accent)
}
function setZoom(z) {
  zoom = Math.max(0.4, Math.min(1.6, z))
  document.documentElement.style.setProperty('--zoom', zoom)
  $('.percent').textContent = Math.round(zoom * 100) + '%'
}
async function click(action) {
  const [key, arg, extra] = action.split(':')
  const i = Number(arg),
    p = pipeline()
  const open = ({ id }) => showRun(id)
  const navigates = [
    'pipeline',
    'step',
    'deselect',
    'up',
    'down',
    'add',
    'delete-step',
    'run',
    'create',
    'rename',
    'history',
    'git',
  ].includes(key)
  if (edited && navigates) {
    if (!confirm('Discard unsaved changes to this step?')) return
    render()
  }
  if (key !== 'menu') app.classList.remove('open')
  switch (key) {
    case 'menu':
      app.classList.add('open')
      break
    case 'close':
      dialog.close()
      break
    case 'pipeline':
      selected = state.workspace.pipelines[i].id
      step = -1
      render()
      break
    case 'step':
      step = i
      render()
      break
    case 'deselect':
      step = -1
      render()
      break
    case 'plus':
      setZoom(zoom + 0.1)
      break
    case 'minus':
      setZoom(zoom - 0.1)
      break
    case 'reset':
      setZoom(1)
      break
    case 'fit':
      setZoom(
        Math.min(
          1,
          $('main').clientHeight / $('.flow').offsetHeight,
          $('main').clientWidth / $('.flow').offsetWidth,
        ),
      )
      break
    case 'create':
    case 'rename': {
      const creating = key === 'create'
      modal(
        creating ? 'New pipeline' : 'Pipeline settings',
        `<form id="${key}" class="form" style="padding:0">
        <label>Pipeline name<input autofocus required name="name" maxlength="80" value="${creating ? '' : esc(p.name)}"></label>
        <div class="row between">${creating ? '' : btn('delete-pipeline', 'trash', 'Delete pipeline', 'danger', state.workspace.pipelines.length === 1)}
        <button type="submit" class="primary">${creating ? 'Create pipeline' : 'Save name'}</button></div></form>`,
      )
      break
    }
    case 'delete-pipeline':
      modal(
        'Delete pipeline?',
        `<p>Remove ${esc(p.name)} and its steps from factory.json? Existing runs keep their original steps.</p><button class="secondary danger" data-action="remove">Delete pipeline</button>`,
      )
      break
    case 'remove':
      return save(
        (q, ps) => ps.splice(ps.indexOf(q), 1),
        -1,
        state.workspace.pipelines.find((q) => q.id !== selected).id,
      )
    case 'delete-step':
      modal(
        'Delete step?',
        `<p>Remove ${esc(p.steps[step].name)} from this pipeline?</p><button class="secondary danger" data-action="remove-step">Delete step</button>`,
      )
      break
    case 'remove-step':
      return save((q) => q.steps.splice(step, 1), Math.max(0, step - 1))
    case 'up':
    case 'down': {
      const to = step + (key === 'up' ? -1 : 1)
      return save((q) => q.steps.splice(to, 0, ...q.steps.splice(step, 1)), to)
    }
    case 'add':
      modal(
        'Insert step',
        `<div>${Object.entries(types)
          .filter(
            ([k]) =>
              k !== 'handoff' ||
              (i === p.steps.length && state.workspace.pipelines.length > 1),
          )
          .map(
            ([k, [name, desc]]) =>
              `<button class="choice" data-action="insert:${i}:${k}">${glyph(k)}<span>${name}<small>${desc}</small></span></button>`,
          )
          .join('')}</div>`,
      )
      break
    case 'insert': {
      const s = newStep(extra)
      if (extra === 'handoff') {
        modal(
          'Choose destination',
          state.workspace.pipelines
            .map((q, j) =>
              q.id === selected
                ? ''
                : `<button class="secondary" data-action="target:${j}">${esc(q.name)}</button>`,
            )
            .join(''),
        )
        break
      }
      return save((q) => q.steps.splice(i, 0, s), i)
    }
    case 'target':
      return save(
        (q) =>
          q.steps.push({
            ...newStep('handoff'),
            target: state.workspace.pipelines[i].id,
          }),
        p.steps.length,
      )
    case 'settings':
      modal(
        'Appearance',
        `<label>Theme<select id="mode">${options(
          [
            ['light', 'Light'],
            ['dark', 'Dark'],
          ],
          localStorage.mode,
        )}</select></label>
      <label>Canvas grid<select id="grid">${options(
        [
          ['on', 'Dots'],
          ['off', 'None'],
        ],
        localStorage.grid,
      )}</select></label>
      <label>Accent color<input id="accent" type="color" style="height:40px" value="${esc(localStorage.accent || '#345fe3')}"></label>`,
      )
      break
    case 'git': {
      const g = state.git
      modal(
        'Git changes',
        g
          ? `<div class="row">${icon('git')} ${esc(g.branch)} · factory.json</div>
        ${g.dirty ? `<pre>${esc(g.diff)}</pre><form id="commit"><label>Commit message<input name="message" required placeholder="Describe your changes"></label><br><button class="primary">Commit factory.json</button></form>` : '<p>No pipeline changes.</p>'}
        <div class="label">Recent commits</div><pre>${esc(g.log || 'No commits yet.')}</pre>`
          : '<p>Start Factory in a Git repository with a commit to view history.</p>',
      )
      break
    }
    case 'sessions':
      modal(
        'Sessions',
        `<h3>Manual session</h3><p>Use Claude, Grok or any other model. Factory pauses while you copy the prompt to your session and paste the reply.</p>
        <h3>Local commands</h3><p>${state.sessions.length ? state.sessions.map(esc).join(', ') : 'No commands configured.'}</p><p>Set FACTORY_SESSIONS to the path of a private JSON file before starting Factory. Each command receives instructions and input on stdin and returns text on stdout.</p><pre>{"Local echo": ["cat"]}</pre><p>Only configure commands you trust. They run with your account permissions.</p>`,
      )
      break
    case 'run':
      modal(
        'Run ' + p.name,
        `<form id="start" class="form" style="padding:0"><label>Pipeline input<textarea rows="7" name="input" placeholder="Enter the text to process…" autofocus required></textarea></label><p>This run follows the saved steps, including linked pipelines. History is stored locally.</p><button class="primary">${icon('play')}Start run</button></form>`,
      )
      break
    case 'history':
      modal(
        'Run history',
        state.runs.length
          ? `<div>${state.runs.map((r) => `<button class="choice" data-action="show:${esc(r.id)}"><span class="truncate">${esc(r.plan[0].pipeline)}<small>${new Date(r.started * 1000).toLocaleString()}</small></span><span class="spacer"></span><small>${status(r)}</small>${icon('right')}</button>`).join('')}</div>`
          : '<p>Run a pipeline to see its progress and review requests here.</p>',
      )
      break
    case 'show':
      showRun(arg)
      break
    case 'copy':
      await navigator.clipboard.writeText($('#payload').textContent)
      notice('Copied')
      break
    case 'decide':
      return change(
        {
          action: 'decide',
          id: arg,
          index: state.runs.find((r) => r.id === arg).outputs.length,
          decision: extra,
          text: $('#value').value,
        },
        open,
      )
  }
}
async function submit(form) {
  const data = Object.fromEntries(new FormData(form))
  switch (form.id) {
    case 'create': {
      const id = crypto.randomUUID()
      return save(
        (_, ps) =>
          ps.push({ id, name: data.name.trim(), steps: [newStep('agent')] }),
        0,
        id,
      )
    }
    case 'rename':
      return save((p) => (p.name = data.name.trim()))
    case 'editor':
      return save((p) => (p.steps[step] = data))
    case 'commit':
      return change({ action: 'commit', message: data.message }, () =>
        notice('Committed factory.json'),
      )
    case 'start':
      return change(
        { action: 'start', pipeline: selected, input: data.input },
        (res) => showRun(res.id),
      )
  }
}
const report = (error) => notice(error.message, true)
document.addEventListener('click', (event) => {
  const button = event.target.closest('[data-action]')
  if (button && !busy) click(button.dataset.action).catch(report)
})
document.addEventListener('submit', (event) => {
  event.preventDefault()
  if (!busy) submit(event.target).catch(report)
})
document.addEventListener('input', (event) => {
  if (event.target.closest('#editor')) edited = true
})
window.addEventListener('beforeunload', (event) => {
  if (edited) event.preventDefault()
})
document.addEventListener('change', ({ target }) => {
  if (target.id === 'kind') {
    const s = pipeline().steps[step]
    $('#fields').innerHTML = fields(
      s.kind === target.value ? s : newStep(target.value),
    )
  }
  if (['mode', 'grid', 'accent'].includes(target.id)) {
    localStorage[target.id] = target.value
    preferences()
  }
})
dialog.addEventListener('cancel', (e) => {
  if (busy) e.preventDefault()
})
preferences()
refresh().catch(report)
