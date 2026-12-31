import { test as base, expect, type Page } from '@playwright/test'
import { modelServer } from '../../integrations/pi/mock.mjs'
import { once } from 'node:events'
import { execFileSync, spawn } from 'node:child_process'
import { symlinkSync, mkdirSync, writeFileSync, readFileSync, renameSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { createInterface } from 'node:readline'

const binary = resolve(process.env.FACTORY_BINARY ?? '../target/debug/factory')
const test = base.extend<{
  authenticated: boolean
  pi: boolean
  openRouter: boolean
  agentCli: readonly [string, string] | null
  claude: boolean
  home: { page: Page; cwd: string; url: string }
}>({
  authenticated: false,
  pi: false,
  claude: false,
  agentCli: null,
  openRouter: false,
  home: async ({ page, authenticated, claude, agentCli, openRouter, pi }, use, info) => {
    const cwd = info.outputPath('chat')
    mkdirSync(cwd, { recursive: true })
    // Only fixture executables can be resolved. No user login or network.
    const env = { PATH: cwd, HOME: cwd, FACTORY_CLAUDE: claude ? '1' : '0' }
    writeFileSync(
      join(cwd, 'codex'),
      `#!${process.execPath}
    if(process.env.OPENROUTER_API_KEY) process.exit(1)
    if(process.argv[2]==='debug'){
      console.log(JSON.stringify({models:[
        {slug:'gpt-6.2-sol',display_name:'GPT-6.2-Sol',visibility:'list',default_reasoning_level:'low',supported_reasoning_levels:[{effort:'low'},{effort:'high'}]},
        {slug:'hidden',display_name:'Hidden',visibility:'hide'},
      ]}))
      process.exit(0)
    }
    if(process.argv[2]==='login'){console.error('Logged in using ChatGPT');process.exit(0)}
    const prompt=process.getBuiltinModule('fs').readFileSync(0,'utf8')
    if(prompt.startsWith('You are one workflow step.')){
      if(prompt.includes('Plan an episode about tides') && !process.argv.includes('model_reasoning_effort="high"')) process.exit(1)
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Episode outline for review'}}))
      console.log(JSON.stringify({type:'turn.completed'}))
      process.exit(0)
    }
    const {request,history,agentEvidence,workspace,codexEfforts}=JSON.parse(prompt.trim().split('\\n').at(-1))
    if(request==='Wait')setTimeout(()=>{},30000)
    else {
      const revise=request==='Revise'&&history.some(x=>x.draft)
      process.getBuiltinModule('fs').writeFileSync(process.getBuiltinModule('path').join(process.env.HOME,'last.txt'),request)
      const reply=(request.includes('Active factory: support')||request==='Rename only')?{answer:'I can rename the writer.',changes:[{op:'rename',kind:'agent',id:'writer',name:'Story editor'}]}:{answer:revise?'Revised.':'Please review.',changes:[
        {op:'add_factory',id:'podcast',name:revise?'Podcast studio':'Podcast'},
        {op:'add_board',id:'episodes',name:'Episodes',review:true},
        {op:'add_agent',factory:'podcast',id:'producer',name:'Producer',instructions:'Outline {{input}}',outputs:['episodes']}
      ]}
      if(request.startsWith('Combine all factories and track specs'))reply.changes=[
        {op:'merge_factories',target:'engineering',sources:['support']},
        {op:'add_metric',factory:'engineering',id:'drafts',label:'Specs written',display:'goal',target:20,agent:'writer',operation:'increment',guidance:'Count only new specs.'}
      ]
      if(request.startsWith('Remove the spec writer and its linked channels') && prompt.includes('"op":"remove_agent"')){
        reply.answer='Remove the writer and detach its channels on this canvas.'
        reply.changes=[{op:'remove_agent',factory:'support',id:'writer',detach_boards:true}]
      }
      if(request==='What does the Spec writer do?' || request==='And its last run?'){
        const [worker]=agentEvidence.agents
        const schedule=workspace.triggers.find(t=>t.id==='morning')
        const valid=agentEvidence.agents.length===1 && worker.id==='writer' &&
          worker.instructions.includes('Reproduce the issue') && worker.provider==='mock' &&
          schedule.cron==='0 9 * * 1-5' && schedule.timezone==='America/Los_Angeles' &&
          !schedule.enabled && worker.recentRuns[0]?.output.includes('Fixture report') &&
          !prompt.includes('FACTORY_HOOK_TICKET')
        reply.answer=valid?'Writer evidence verified for '+request:'Missing evidence'
        reply.changes=[]
      }
      if(request==='Instalá Codex en la máquina de Factory' && prompt.includes('"action":"install_cli"') && prompt.includes('"codexInstalled":true')){
        reply.answer='Review the host installation.'
        reply.changes=[{op:'command',action:'install_cli',client:'codex'}]
      }
      if(request==='Factory corre en una Raspberry con tarjeta SD. Usá el almacenamiento óptimo' && prompt.includes('operations.storage') && prompt.includes('"storage":{"confirmSeconds":0,"mode":"standard"}')){
        reply.answer='Confirma los cambios cada minuto. Un corte de luz puede perder el último minuto.'
        reply.changes=[{op:'command',action:'storage',request:{operation:'mode',mode:'raspberry'}}]
      }
      if(request==='Record 12 leads' && prompt.includes('op "command"')){
        reply.answer='Record the supplied value.'
        reply.changes=[{op:'command',action:'metrics',request:{operation:'record',id:'leads',value:12}}]
      }
      if(request==='Clone the writer and add a KPI'){
        reply.answer='Clone and measure.'
        reply.changes=[{op:'clone_agent',id:'writer',newId:'second',name:'Second writer'},
          {op:'set_agent_avatar',id:'second',icon:'pip'},
          {op:'add_metric',factory:'support',id:'leads',label:'Leads',agent:'second',display:'counter'},
          {op:'update_metric',factory:'support',id:'leads',display:'kpi'}]
      }
      if(request==='Creá una rutina para writer de lunes a viernes a las 9 de Montevideo' && prompt.includes('create_trigger')){
        reply.answer='Revisá la rutina en pausa.'
        reply.changes=[{op:'create_trigger',kind:'schedule',agent:'writer',id:'daily-uy',cron:'0 9 * * 1-5',timezone:'America/Montevideo',task:'Prepare a draft.'}]
      }
      if(request==='Conectá Grok Bot para controlar toda la Factory con un prompt' && prompt.includes('grok_bot') && prompt.includes('secure secret card') && prompt.includes('grokBot')){
        reply.answer='Abrí el asistente y elegí Full control. Usá la tarjeta privada de Grok Bot para la clave.'
        reply.changes=[{op:'open',page:'grok_bot'}]
      }
      if(request==='Conectá T3 al MCP remoto de Factory para crear rutinas' && prompt.includes('remote_mcp')){
        reply.answer='Set up a workspace key in Factory.'
        reply.changes=[{op:'open',page:'remote_mcp'}]
      }
      if(request==='Quiero controlar toda Factory por MCP remoto con una clave sin vencimiento' && prompt.includes('Full control') && prompt.includes('30 days') && prompt.includes('Never') && prompt.includes('remote_mcp')){
        reply.answer='Choose Full control and set Key expiration to Never in the private dialog.'
        reply.changes=[{op:'open',page:'remote_mcp'}]
      }
      if(request==='Quiero entrar con una passkey y un código de Google Authenticator' && prompt.includes('account_security')){
        reply.answer='Add both in your private account settings.'
        reply.changes=[{op:'open',page:'account_security'}]
      }
      if(request==='¿Qué métodos de inicio de sesión tengo?' && prompt.includes('security with request')){
        reply.answer='I can look that up.'
        reply.changes=[{op:'command',action:'security',request:{operation:'status'}}]
      }
      if(request==='Desactivá mi authenticator'){
        reply.answer='Turning it off.'
        reply.changes=[{op:'command',action:'security',request:{operation:'remove_authenticator'}}]
      }
      if(request==='Renombrá writer a Redactor'){
        reply.answer='Review the new name.'
        reply.changes=[{op:'rename',kind:'agent',id:'writer',name:'Redactor'}]
      }
      if(request==='Help me connect T3' && prompt.includes('op":"open')){
        reply.answer='Approve access in T3 settings.'
        reply.changes=[{op:'open',page:'t3'}]
      }
      if(request.startsWith('Create and enable a Pi agent') && prompt.includes('factory-pi') && prompt.includes('"piModels":["ollama/tiny:latest"]')){
        reply.answer='Review the Pi editor and authorize after saving.'
        reply.changes=[
          {op:'add_agent',factory:'support',id:'editor',name:'Pi editor',instructions:'Edit {{input}}',outputs:['specs']},
          {op:'configure_agent',id:'editor',provider:'factory-pi',model:'ollama/tiny:latest',enabled:true},
        ]
      }
      if(request==='Poné el razonamiento de writer en alto' && prompt.includes('reasoningEffort') &&
          codexEfforts?.['gpt-6.2-sol']?.includes('high') &&
          workspace.agents.some(a=>a.id==='writer' && a.provider==='factory-codex' && a.model==='gpt-6.2-sol' && a.reasoningEffort==='low')){
        reply.changes=[{op:'configure_agent',id:'writer',reasoningEffort:'high'}]
      }
      if(request==='Remove gate')reply.changes=[{op:'set_board_review',id:'specs',review:false}]
      if(request==='Mixed')reply.changes.push({op:'rename',kind:'agent',id:'writer',name:'Mixed rename'})
      console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:JSON.stringify(reply)}}))
      console.log(JSON.stringify({type:'turn.completed'}))
    }`,
      { mode: 0o700 },
    )
    if (claude) {
      writeFileSync(
        join(cwd, 'claude'),
        `#!${process.execPath}
const args = process.argv.slice(2)
const input = process.getBuiltinModule('fs').readFileSync(0, 'utf8')
const assert = process.getBuiltinModule('assert/strict')
const print = data => console.log(JSON.stringify(data))
if (args[0] === 'auth') {
  assert.deepEqual(args, ['auth','status','--json'])
  assert.equal(input, '')
  print({loggedIn:true, authMethod:'claude.ai', subscriptionType:'max', email:'private@example.invalid'})
} else {
  assert.equal(args[0], '-p')
  for (const flag of ['--safe-mode','--restricted','--no-session-persistence','--strict-mcp-config']) assert(args.includes(flag))
  assert.equal(args[args.indexOf('--tools')+1], '')
  if (args.includes('--input-format')) {
    assert.deepEqual(JSON.parse(input), {type:'control_request',request_id:'factory',request:{subtype:'initialize'}})
    print({type:'control_response',response:{subtype:'success',request_id:'factory',response:{models:[
      {value:'default',displayName:'Default (recommended)'},
      {value:'opus',displayName:'Opus 5.5',supportedEffortLevels:['high','xhigh','ultracode']},
    ]}}})
  } else {
    assert.equal(args[args.indexOf('--model')+1], 'opus')
    assert.equal(args[args.indexOf('--effort')+1], 'xhigh')
    assert.equal(args[args.indexOf('--output-format')+1], 'json')
    assert.equal(JSON.parse(input.trim().split('\\n').at(-1)).request, 'Plan my outline')
    print({type:'result',subtype:'success',is_error:false,result:JSON.stringify({answer:'Outline ready.',changes:[]})})
  }
}`,
        { mode: 0o700 },
      )
    }
    const local = pi ? await modelServer() : null
    if (local) {
      if (!binary.includes('.app/Contents/Helpers/')) symlinkSync(process.execPath, join(cwd, 'node'))
      Object.assign(env, { FACTORY_PI_OLLAMA_PORT: local.port, FACTORY_OPENROUTER_MODELS: 'example/test' })
    }
    if (openRouter)
      Object.assign(env, {
        FACTORY_OPENROUTER: '1',
        OPENROUTER_API_KEY: 'fixture-only-never-send',
        FACTORY_OPENROUTER_MODELS: 'openrouter/auto,example/test',
      })
    if (agentCli) {
      const [name, program] = agentCli
      installAgent(cwd, name, program)
      Object.assign(env, {
        ['FACTORY_' + name.toUpperCase()]: '1',
        FACTORY_ORCA_WORKTREE: cwd,
        FACTORY_HOOK_TEST: 'private',
      })
    }
    execFileSync(binary, ['init'], { cwd, env })
    const child = spawn(binary, ['serve', ...(authenticated ? [] : ['--local-no-auth']), '--port', '0'], {
      cwd,
      env,
    })
    const closed = once(child, 'exit')
    try {
      const [line] = await once(createInterface({ input: child.stderr }), 'line')
      const url = line.split(' ').at(-1)!
      await page.goto(url)
      if (authenticated) {
        await page.getByLabel('Name', { exact: true }).fill('Owner')
        await page.getByLabel('Email', { exact: true }).fill('owner@example.org')
        await page.getByLabel('Password', { exact: true }).fill(crypto.randomUUID())
        await button(page, 'Create owner account').click()
      }
      await expect(page.getByRole('heading', { name: 'What should we build?' })).toBeVisible()
      await use({ page, cwd, url })
    } finally {
      child.kill()
      await closed
      local?.close()
    }
  },
})
const button = (p: Page, name: string) => p.getByRole('button', { name, exact: true })
async function selectChoice(p: Page, field: string, name: string) {
  await p.getByRole('combobox', { name: field, exact: true }).click()
  await p.getByRole('option', { name, exact: true }).click()
}
async function send(p: Page, text: string) {
  await p.getByRole('textbox', { name: 'Message', exact: true }).fill(text)
  await button(p, 'Send message').click()
}
async function choosePermission(p: Page, mode: string) {
  const picker = button(p, 'Edit permissions')
  await picker.click()
  const menu = p.getByRole('listbox', { name: 'Edit permissions' })
  await expect(menu.getByRole('option')).toHaveCount(4)
  await expect(menu).toBeVisible()
  expect(
    await menu.evaluate((list) => {
      const box = list.getBoundingClientRect()
      const trigger = list.previousElementSibling!.getBoundingClientRect()
      return (
        box.top >= 0 &&
        box.bottom <= innerHeight &&
        (box.bottom <= trigger.top || box.top >= trigger.bottom)
      )
    }),
  ).toBe(true)
  await menu.getByRole('option', { name: mode, exact: true }).click()
  await expect(picker).toHaveText(mode)
  await expect(menu).toBeHidden()
}

test('questions and follow-ups use current settings, real schedules and recent results', async ({
  home: { page: p, cwd },
}) => {
  const file = join(cwd, 'factory.yaml')
  const before = readFileSync(file, 'utf8')
  execFileSync(binary, ['run', '-w', 'studio', 'writer', 'Fixture report'], { cwd })
  await expect
    .poll(() => {
      const state = JSON.parse(
        execFileSync(binary, ['command', '--json'], { cwd, input: '{"action":"state"}', encoding: 'utf8' }),
      )
      return state.tasks.some((t: { output?: string }) => t.output?.includes('Fixture report'))
    })
    .toBe(true)
  for (const question of ['What does the Spec writer do?', 'And its last run?']) {
    await send(p, question)
    await expect(p.getByText('Writer evidence verified for ' + question)).toBeVisible()
  }
  expect(readFileSync(file, 'utf8')).toBe(before)
})

test('live actions and compound design changes require exact review', async ({
  home: { page: p, cwd },
}) => {
  const metrics = () =>
    JSON.parse(
      execFileSync(binary, ['metrics', 'list', '-w', 'studio', '--json'], { cwd, encoding: 'utf8' }),
    ).metrics
  const file = join(cwd, 'factory.yaml')
  const before = readFileSync(file, 'utf8')
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Record 12 leads')
  await expect(p.getByText('Review action', { exact: true })).toBeVisible()
  expect(metrics()).toHaveLength(0)
  await button(p, 'Approve').click()
  await expect(p.getByRole('heading', { name: 'Action completed' })).toBeVisible()
  expect(metrics()[0].value).toBe(12)
  await send(p, 'Clone the writer and add a KPI')
  const review = p.locator('.chat-approval')
  await expect(review.locator('li')).toHaveCount(4)
  await expect(review.locator('li').first()).toBeVisible()
  await review.locator('.chat-receipt').click()
  await expect(review.locator('ul')).toBeHidden()
  await review.locator('.chat-receipt').press('Enter')
  await expect(review.locator('ul')).toBeVisible()
  await review.getByText('Exact operations').click()
  await expect(review.locator('pre')).toContainText('clone_agent')
  await review.getByText('Exact operations').click()
  await expect(button(p, 'Approve')).toBeEnabled()
  expect(readFileSync(file, 'utf8')).toBe(before)
  await button(p, 'Approve').click()
  await expect(p.getByText('Changes applied', { exact: true })).toBeVisible()
  const receipt = p.locator('.chat-receipt').filter({ hasText: 'Changes applied' })
  await expect(receipt).toContainText('4 changes')
  const list = p.locator('.chat-applied ul').last()
  await expect(list).toBeHidden()
  await receipt.focus()
  await p.keyboard.press('Enter')
  await expect(list).toBeVisible()
  await expect(list.locator('li')).toHaveCount(4)
  await receipt.click()
  await expect(list).toBeHidden()
  expect(readFileSync(file, 'utf8')).toContain('Second writer')
  expect(readFileSync(file, 'utf8')).toContain('display: kpi')
})

test('Chat changes the storage mode only after approval, even with Auto-apply', async ({
  home: { page: p, cwd },
}) => {
  const mode = () => JSON.parse(execFileSync(binary, ['storage', '--json'], { cwd, encoding: 'utf8' })).mode
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Factory corre en una Raspberry con tarjeta SD. Usá el almacenamiento óptimo')
  await expect(p.locator('.chat-approval li')).toContainText('a power cut can lose the last minute')
  expect(mode()).toBe('standard')
  await button(p, 'Approve').click()
  await expect(p.getByText('Storage mode raspberry on the Factory host.')).toBeVisible()
  expect(mode()).toBe('raspberry')
})

test('Chat reviews and saves a paused weekday routine for an existing agent', async ({
  home: { page: p, cwd, url },
}) => {
  const file = join(cwd, 'factory.yaml')
  const before = readFileSync(file, 'utf8')
  await send(p, 'Creá una rutina para writer de lunes a viernes a las 9 de Montevideo')
  const review = p.locator('.chat-approval')
  await review.getByText('Exact operations').click()
  await expect(review.locator('pre')).toContainText('America/Montevideo')
  await expect(review.locator('pre')).toContainText('0 9 * * 1-5')
  expect(readFileSync(file, 'utf8')).toBe(before)
  await button(p, 'Approve').click()
  await expect(p.getByText('Changes applied', { exact: true })).toBeVisible()
  const state = await (await p.request.get(url + '/api/v1/state')).json()
  const agents = state.config.workspaces[0].factories.flatMap((f: { agents: unknown[] }) => f.agents)
  const writer = agents.find((a: { id: string }) => a.id === 'writer')
  expect(writer.triggers).toContainEqual(
    expect.objectContaining({
      id: 'daily-uy',
      enabled: false,
      cron: '0 9 * * 1-5',
      timezone: 'America/Montevideo',
    }),
  )
})

test('Chat opens private remote MCP setup instead of the reverse T3 integration', async ({
  home: { page: p },
}) => {
  await send(p, 'Conectá T3 al MCP remoto de Factory para crear rutinas')
  await button(p, 'Connect T3 to Factory').click()
  await expect(button(p, 'Remote URL')).toHaveAttribute('aria-pressed', 'true')
  await expect(p.getByText('Owner account required')).toBeVisible()
})

test('Chat hands off private T3 setup without sending credentials or editing the workspace', async ({
  home: { page: p, cwd },
}) => {
  const file = join(cwd, 'factory.yaml')
  const original = readFileSync(file, 'utf8')
  await send(p, 'Help me connect T3')
  await p.locator('.chat-turn').getByRole('button', { name: 'T3 Code settings' }).click()
  await expect(p).toHaveURL(/page=t3/)
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('CLI modes are per-send and Auto-apply still protects review gates', async ({
  home: { cwd, url, page: p },
}) => {
  const file = join(cwd, 'factory.yaml')
  const original = readFileSync(file, 'utf8')
  const sendCli = (message: string, ...args: string[]) =>
    JSON.parse(
      execFileSync(binary, ['chat', 'send', '-w', 'studio', '--json', message, ...args], {
        cwd,
        env: { PATH: cwd, HOME: cwd },
        encoding: 'utf8',
        stdio: 'pipe',
      }),
    )
  expect(() => sendCli('Rename only', '--permission', 'ask-first', '--auto-apply')).toThrow()
  const rejected = await p.request.post(url + '/api/v1/command', {
    data: {
      action: 'chat',
      workspace: 'studio',
      request: {
        operation: 'send',
        provider: 'codex',
        model: 'default',
        text: 'Change',
        permission: 'plan_only',
        auto_apply: true,
      },
    },
  })
  expect(rejected.status()).toBe(400)
  expect(sendCli('Rename only', '--permission', 'plan-only').turns[0].status).toBe('answered')
  expect(sendCli('Remove gate', '--permission', 'auto-apply').turns[0].status).toBe('proposed')
  expect(sendCli('Mixed', '--permission', 'auto-accept-edits').turns[0].status).toBe('proposed')
  expect(readFileSync(file, 'utf8')).toBe(original)
  const saved = sendCli('Rename only', '--auto-apply')
  expect(saved.turns[0].status).toBe('applied')
  expect(sendCli('Build a podcast', '--thread', saved.thread.id).turns.at(-1).status).toBe('proposed')
  expect(readFileSync(file, 'utf8')).not.toContain('Podcast')
})

test('A narrow canvas picker stays within the viewport and supports outside dismissal', async ({
  home: { page: p },
}) => {
  await p.setViewportSize({ width: 320, height: 568 })
  await button(p, 'Canvas').click()
  await button(p, 'Ask agent to change this factory').click()
  await button(p, 'Edit permissions').click()
  const list = p.getByRole('listbox', { name: 'Edit permissions' })
  await expect(list.getByRole('option', { name: 'Ask first' })).toBeFocused()
  expect(
    await list.evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return (
        rect.left >= 0 &&
        rect.right <= innerWidth &&
        rect.top >= 0 &&
        rect.bottom <= innerHeight &&
        el.scrollWidth === el.clientWidth
      )
    }),
  ).toBe(true)
  // The menu can cover the entire composer on a small phone. Tap outside the popover.
  await p.mouse.click(3, 3)
  await expect(list).toBeHidden()
  await choosePermission(p, 'Auto-accept edits')
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(320)
})

test('Plan only ignores proposed edits from the model and supports keyboard selection', async ({
  home: { page: p, cwd, url },
}) => {
  const file = join(cwd, 'factory.yaml')
  const original = readFileSync(file, 'utf8')
  const trigger = button(p, 'Edit permissions')
  await trigger.press('ArrowDown')
  await expect(p.getByRole('option', { name: 'Ask first' })).toBeFocused()
  await p.keyboard.press('End')
  await p.keyboard.press('Escape')
  await expect(trigger).toBeFocused()
  await expect(trigger).toHaveText('Ask first')
  await trigger.press('Enter')
  await expect(p.getByRole('option', { name: 'Ask first' })).toBeFocused()
  await p.keyboard.press('Home')
  await p.keyboard.press('Enter')
  await expect(trigger).toHaveText('Plan only')
  await send(p, 'Build a podcast')
  await expect(p.getByRole('log')).toContainText('Please review.')
  await expect(trigger).toHaveText('Plan only')
  await choosePermission(p, 'Ask first')
  await expect(button(p, 'Approve')).toHaveCount(0)
  const thread = new URLSearchParams(new URL(p.url()).hash.slice(1)).get('thread')
  const command = (request: unknown) =>
    p.request.post(url + '/api/v1/command', { data: { action: 'chat', workspace: 'studio', request } })
  const { turns } = await (await command({ operation: 'read', thread })).json()
  expect(turns[0]).toMatchObject({ status: 'answered', changes: [] })
  expect(turns[0].details).toBeFalsy()
  expect((await command({ operation: 'apply', thread, turn: turns[0].id })).ok()).toBe(false)
  expect(readFileSync(file, 'utf8')).toBe(original)
})

test('Auto-accept edits saves renames, holds mixed batches, and resets on navigation', async ({
  home: { page: p, cwd },
}) => {
  const file = join(cwd, 'factory.yaml')
  await choosePermission(p, 'Auto-accept edits')
  await send(p, 'Rename only')
  await expect(p.getByText('Changes applied', { exact: true })).toBeVisible()
  const renamed = readFileSync(file, 'utf8')
  expect(renamed).toContain('Story editor')
  await expect(button(p, 'Edit permissions')).toHaveText('Auto-accept edits')
  await send(p, 'Mixed')
  await expect(button(p, 'Approve')).toBeVisible()
  expect(readFileSync(file, 'utf8')).toBe(renamed)
  await button(p, 'New chat').click()
  await expect(button(p, 'Edit permissions')).toHaveText('Ask first')
  await p.getByRole('navigation', { name: 'Chat history' }).getByText('Rename only').click()
  await expect(button(p, 'Edit permissions')).toHaveText('Ask first')
})

test('Chat starts at home, revises before apply and opens the new canvas', async ({
  home: { page: p, cwd },
}) => {
  const file = join(cwd, 'factory.yaml'),
    before = readFileSync(file, 'utf8')
  await p.getByRole('button', { name: /Choose model/ }).click()
  await p.getByRole('option', { name: /^gpt-5.4$/i }).click()
  await send(p, 'Build a podcast')
  await expect(button(p, 'Approve')).toBeVisible()
  await expect(p).toHaveURL(/thread=/)
  await p.getByRole('button', { name: /Choose model/ }).click()
  await button(p, 'Add connection').click()
  await button(p, 'Ollama').click()
  await expect(p.getByText(/This conversation stays with Codex/)).toBeVisible()
  await p.keyboard.press('Escape')
  await p.reload()
  await expect(p.getByRole('button', { name: /Choose model, gpt-5.4$/i })).toBeVisible()
  await expect(button(p, 'Approve')).toBeVisible()
  await send(p, 'Revise')
  await expect(p.getByText('Revised.', { exact: true })).toBeVisible()
  expect(readFileSync(file, 'utf8')).toBe(before)
  await button(p, 'Approve').click()
  await button(p, 'Open canvas').click()
  await expect(p).toHaveURL(/factory=podcast/)
  await expect(p.getByTestId('rf__node-board:episodes')).toBeVisible()
  expect(readFileSync(file, 'utf8')).toContain('Podcast studio')
  await button(p, 'Chat').click()
  const history = p.getByRole('navigation', { name: 'Chat history' })
  await expect(history.getByText('Build a podcast')).toBeVisible()
  await expect(history.getByText('Applied', { exact: true })).toBeVisible()
  await button(p, 'New chat').click()
  await history.getByLabel('Search chats').fill('absent')
  await expect(history.getByText('No matching chats.')).toBeVisible()
  await history.getByLabel('Search chats').fill('podcast')
  await history.getByText('Build a podcast').click()
  await expect(p.getByRole('log')).toContainText('Revised.')
})
test('Stop cancels the actual pending turn on a phone', async ({ home: { page: p } }) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await send(p, 'Wait')
  await button(p, 'Stop').click()
  await expect(p.getByText('Stopped', { exact: true }).first()).toBeVisible()
  await p.reload()
  await expect(p.getByText('Stopped', { exact: true }).first()).toBeVisible()
  await button(p, 'Edit and retry').click()
  await expect(p.getByRole('textbox', { name: 'Message' })).toHaveValue('Wait')
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
})
test('New chat sits in the phone header and starts a fresh conversation', async ({ home: { page: p } }) => {
  await expect(p.locator('header').getByRole('button', { name: 'New chat' })).toHaveCount(0)
  await p.setViewportSize({ width: 390, height: 844 })
  await p.reload()
  const create = p.locator('header').getByRole('button', { name: 'New chat' })
  await expect(create).toBeInViewport({ ratio: 1 })
  await expect(button(p, 'New chat')).toHaveCount(1)
  await expect(p.locator('.chat-toolbar')).toBeHidden()
  const message = p.getByRole('textbox', { name: 'Message' })
  await message.fill('Unsent')
  p.once('dialog', (dialog) => dialog.dismiss())
  await create.click()
  await expect(message).toHaveValue('Unsent')
  p.once('dialog', (dialog) => dialog.accept())
  await create.click()
  await expect(message).toHaveValue('')
  await send(p, 'Build a podcast')
  await expect(button(p, 'Approve')).toBeVisible()
  await expect(p).toHaveURL(/thread=/)
  await expect(p.locator('.chat-toolbar strong')).toHaveText('Build a podcast')
  await create.click()
  await expect(p).not.toHaveURL(/thread=/)
  await expect(p.getByRole('log')).toHaveCount(0)
  // The history drawer brings its own New chat button.
  await button(p, 'Toggle sidebar').click()
  await expect(p.getByRole('navigation', { name: 'Chat history' })).toBeVisible()
  await expect(button(p, 'New chat')).toHaveCount(1)
})
test('stale proposal, wrong workspace and duplicate apply cannot write', async ({
  home: { cwd, page: p, url },
}) => {
  const chat = async (workspace: string, request: unknown) =>
    p.request.post(url + '/api/v1/command', { data: { action: 'chat', workspace, request } })
  await send(p, 'Build a podcast')
  await expect(button(p, 'Approve')).toBeVisible()
  const thread = new URLSearchParams(new URL(p.url()).hash.slice(1)).get('thread')
  expect((await chat('sandbox', { operation: 'read', thread })).ok()).toBe(false)
  const { turns } = await (await chat('studio', { operation: 'read', thread })).json()
  const switched = await chat('studio', {
    operation: 'send',
    thread,
    text: 'Private follow-up',
    provider: 'ollama',
    model: 'local',
  })
  expect(switched.status()).toBe(400)
  expect((await switched.json()).error).toContain('different provider')
  const file = join(cwd, 'factory.yaml')
  const original = readFileSync(file, 'utf8')
  const updated = original.replace('Customer support', 'Fresh support')
  expect(updated).not.toBe(original)
  writeFileSync(file, updated)
  const apply = { operation: 'apply', thread, turn: turns[0].id }
  expect((await chat('studio', apply)).ok()).toBe(false)
  expect(readFileSync(file, 'utf8')).toBe(updated)
  writeFileSync(file, original)
  const results = await Promise.all([chat('studio', apply), chat('studio', apply)])
  expect(results.filter((r) => r.ok())).toHaveLength(1)
  expect((await chat('studio', { operation: 'delete', thread })).ok()).toBe(true)
  expect((await chat('studio', { operation: 'read', thread })).ok()).toBe(false)
})

test('Chat previews and applies the requested reasoning effort to the named agent', async ({
  home: { page: p, url },
}) => {
  const state = async () => (await (await p.request.get(url + '/api/v1/state')).json()).config
  const base = await state()
  const writer = (cfg: typeof base) => cfg.workspaces[0].factories[0].agents[0]
  const config = structuredClone(base)
  Object.assign(writer(config), { provider: 'factory-codex', model: 'gpt-6.2-sol', reasoningEffort: 'low' })
  expect((await p.request.post(url + '/api/v1/command', { data: { action: 'save', base, config } })).ok()).toBe(true)
  await p.reload()
  await send(p, 'Poné el razonamiento de writer en alto')
  await expect(p.locator('.chat-approval li')).toContainText('reasoning high')
  expect(writer(await state()).reasoningEffort).toBe('low')
  await button(p, 'Approve').click()
  await expect(p.getByText('Changes applied', { exact: true })).toBeVisible()
  expect(writer(await state())).toEqual({ ...writer(config), reasoningEffort: 'high' })
})

test('an owner can authorize a saved agent, review its text and revoke the model', async ({
  home: { page: p, url },
}) => {
  await send(p, 'Build a podcast')
  await button(p, 'Approve').click()
  await button(p, 'Open canvas').click()
  const producer = p.getByTestId('rf__node-agent:producer')
  await producer.click()
  await expect(p.getByRole('combobox', { name: 'Provider' })).toHaveText('Choose provider')
  await selectChoice(p, 'Provider', 'Codex · ChatGPT')
  const effort = p.getByRole('combobox', { name: 'Reasoning effort' })
  await expect(effort).toHaveCount(0)
  await selectChoice(p, 'Model', 'gpt-6.2-sol')
  await expect(effort).toHaveText('Default (Low)')
  await effort.click()
  await expect(p.getByRole('option')).toHaveText(['Default (Low)', 'Low', 'High'])
  await effort.press('End')
  await effort.press('Escape')
  await expect(effort).toHaveText('Default (Low)')
  await effort.press('End')
  await effort.press('Enter')
  await expect(effort).toHaveText('High')
  await selectChoice(p, 'Model', 'Codex default')
  await expect(effort).toHaveCount(0)
  await selectChoice(p, 'Model', 'gpt-6.2-sol')
  await expect(effort).toHaveText('Default (Low)')
  await selectChoice(p, 'Reasoning effort', 'High')
  await p.getByRole('switch', { name: 'Agent enabled' }).click()
  await expect(button(p, 'Authorize Codex for new tasks')).toHaveCount(0)
  await button(p, 'Save agent').click()
  await expect(button(p, 'Run once')).toBeDisabled()
  const grants = async () =>
    (
      await (
        await p.request.post(url + '/api/v1/command', {
          data: { action: 'agent_grants', workspace: 'studio' },
        })
      ).json()
    ).agents[0]
  expect((await grants()).granted).toBe(false)
  await button(p, 'Authorize Codex for new tasks').click()
  await button(p, 'Run once').click()
  await p.getByPlaceholder('What needs to happen?').fill('Plan an episode about tides')
  await button(p, 'Run once').click()
  await button(p, /Episodes.*Needs review/).click({ timeout: 12000 })
  await expect(p.getByLabel('Review draft')).toHaveValue('Episode outline for review', { timeout: 12000 })
  await producer.click()
  await expect(effort).toHaveText('High')
  await button(p, 'Revoke access').click()
  await expect(button(p, 'Run once')).toBeDisabled()
  expect((await grants()).granted).toBe(false)
  await button(p, 'Authorize Codex for new tasks').click()
  await expect(button(p, 'Run once')).toBeEnabled()
  await selectChoice(p, 'Reasoning effort', 'Default (Low)')
  await button(p, 'Save agent').click()
  await expect(button(p, 'Authorize Codex for new tasks')).toBeEnabled()
  expect((await grants()).reasoningEffort).toBeNull()
  await button(p, 'Authorize Codex for new tasks').click()
  await expect(button(p, 'Run once')).toBeEnabled()
  const instructions = p.getByLabel('Instructions')
  const original = await instructions.inputValue()
  await instructions.fill('Different instructions')
  await button(p, 'Save agent').click()
  await expect(button(p, 'Authorize Codex for new tasks')).toBeEnabled()
  await instructions.fill(original)
  await button(p, 'Save agent').click()
  await expect(button(p, 'Authorize Codex for new tasks')).toBeEnabled()
  expect((await grants()).granted).toBe(false)
})

test('model search keeps a draft and stars, handles IME, and sends supported reasoning', async ({
  home: { page: p, url },
}) => {
  const trigger = p.getByRole('button', { name: /Choose model/ })
  const input = p.getByLabel('Message', { exact: true })
  await input.fill('Build a podcast')
  await trigger.click()
  const search = p.getByRole('combobox', { name: 'Search models' })
  await expect(search).toBeFocused()
  await expect(p.getByRole('option', { name: 'Hidden' })).toHaveCount(0)
  await search.fill('gpt62 sol')
  await expect(p.getByRole('dialog').getByRole('option')).toHaveCount(1)
  await search.dispatchEvent('keydown', { key: 'Enter', isComposing: true })
  await expect(search).toBeVisible()
  await button(p, 'Favorite GPT-6.2-Sol').click()
  await search.press('Escape')
  await expect(trigger).toBeFocused()
  await trigger.click()
  await button(p, 'Favorites').click()
  await expect(p.getByRole('dialog').getByRole('option')).toHaveCount(1)
  await search.press('Enter')
  await expect(trigger).toContainText('GPT-6.2-Sol')
  await p.getByRole('button', { name: /Reasoning effort/ }).click()
  await button(p, 'High').click()
  await button(p, 'Close model picker').click()
  await expect(input).toHaveValue('Build a podcast')
  await button(p, 'Send message').click()
  await expect(button(p, 'Approve')).toBeVisible()
  await p.reload()
  await expect(p.getByRole('button', { name: /Reasoning effort, high/i })).toBeVisible()
  const thread = new URLSearchParams(new URL(p.url()).hash.slice(1)).get('thread')
  const result = await p.request.post(url + '/api/v1/command', {
    data: { action: 'chat', workspace: 'studio', request: { operation: 'read', thread } },
  })
  expect((await result.json()).turns[0]).toMatchObject({ model: 'gpt-6.2-sol', effort: 'high' })
  await trigger.click()
  await button(p, 'Favorites').click()
  await expect(p.getByRole('option', { name: 'GPT-6.2-Sol' })).toBeVisible()
})

test('the phone picker fits short screens, handles unavailable providers and keyboard navigation', async ({
  home: { page: p },
}) => {
  await p.setViewportSize({ width: 360, height: 568 })
  const trigger = p.getByRole('button', { name: /Choose model/ })
  await trigger.click()
  const search = p.getByRole('combobox', { name: 'Search models' })
  await button(p, 'Add connection').click()
  await button(p, 'Ollama').click()
  await expect(p.getByText(/FACTORY_OLLAMA=1/)).toBeVisible()
  await search.fill('no matches here')
  await expect(p.getByText('No matching models')).toBeVisible()
  await search.fill('gpt54')
  await search.press('ArrowDown')
  await search.press('Enter')
  await expect(trigger).toContainText(/5.4-mini/)
  await trigger.click()
  await p.setViewportSize({ width: 568, height: 280 })
  const dialog = p.getByRole('dialog', { name: 'Choose a model' })
  await expect
    .poll(async () => {
      const b = await dialog.boundingBox()
      return b && b.x >= 0 && b.y >= 0 && b.x + b.width <= 568 && b.y + b.height <= 280
    })
    .toBe(true)
  await button(p, 'Close model picker').click()
  await expect(dialog).toHaveCount(0)
})

test('the model picker lists enabled connections and adds the rest from one button', async ({
  home: { page: p },
}) => {
  await p.getByRole('button', { name: /Choose model/ }).click()
  const dialog = p.getByRole('dialog', { name: 'Choose a model' })
  const rail = dialog.getByRole('navigation', { name: 'Providers' }).getByRole('button')
  const names = () => rail.evaluateAll((all) => all.map((b) => b.getAttribute('aria-label')))
  expect(await names()).toEqual(['Favorites', 'Codex', 'Add connection'])
  const add = button(p, 'Add connection')
  await add.click()
  await expect(add).toHaveAttribute('aria-pressed', 'true')
  const more = dialog.getByRole('group', { name: 'Available connections' })
  await expect(more.getByRole('button')).toHaveText([
    'Claude Code',
    'Ollama',
    'Antigravity',
    'Grok',
    'OpenRouter',
    'T3 Code',
    'Pi',
    'Cursor',
    'Orca',
    'Hermes',
  ])
  await more.getByRole('button', { name: 'Claude Code' }).click()
  await expect(button(p, 'Install Claude Code CLI')).toBeVisible()
  await expect(add).toHaveAttribute('aria-pressed', 'true')
  await add.click()
  await more.getByRole('button', { name: 'T3 Code' }).click()
  await expect(dialog).toHaveCount(0)
  await expect(p).toHaveURL(/page=t3/)
})

test('the keyboard shortcut opens the model picker without sending or losing a draft', async ({
  home: { page: p },
}) => {
  const editor = p.getByLabel('Message', { exact: true })
  await editor.fill('Draft')
  await expect(p.getByRole('button', { name: /Choose model/ })).toBeEnabled()
  await editor.press('Control+Shift+M')
  const menu = p.getByRole('dialog', { name: 'Choose a model' })
  await expect(menu).toBeVisible()
  await p.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await expect(editor).toHaveValue('Draft')
  await expect(p).not.toHaveURL(/thread=/)
})

test('Ask first rechecks independent additions, and the preview revision protects approval', async ({
  home: { page: p, cwd, url },
}) => {
  const config = join(cwd, 'factory.yaml')
  const original = readFileSync(config, 'utf8')
  await expect(button(p, 'Edit permissions')).toHaveText('Ask first')
  await send(p, 'Build a podcast')
  const diagram = p.getByRole('region', { name: 'Workflow diagram' })
  await expect(diagram).toBeVisible()
  await expect(diagram).toContainText('Producer')
  await expect(diagram.locator('.react-flow')).toBeVisible()
  await expect(diagram.getByTestId('rf__node-agent:producer')).toBeVisible()
  await expect(diagram.getByRole('button', { name: /Run once|New task in/ })).toHaveCount(0)
  const picker = diagram.getByRole('combobox', { name: 'Preview factory' })
  await expect(picker).toHaveText('Podcast')
  await picker.click()
  await expect(diagram.getByRole('option', { name: 'Customer support' })).toBeVisible()
  await picker.press('Escape')
  await expect(picker).toHaveText('Podcast')
  await picker.click()
  await picker.press('Home')
  await picker.press('Enter')
  await expect(picker).toHaveText('Customer support')
  await expect(diagram.getByTestId('rf__node-agent:writer')).toBeVisible()
  await picker.click()
  await picker.press('End')
  await picker.press('Enter')
  await expect(picker).toHaveText('Podcast')
  await button(p, 'Expand diagram').click()
  await expect(diagram.getByTestId('rf__node-board:episodes')).toBeVisible()
  await button(p, 'Restore split view').click()
  expect(readFileSync(config, 'utf8')).toBe(original)
  const thread = new URLSearchParams(new URL(p.url()).hash.slice(1)).get('thread')
  const invoke = (operation: string, extra: Record<string, unknown> = {}, workspace = 'studio') =>
    p.request.post(url + '/api/v1/command', {
      data: { action: 'chat', workspace, request: { thread, operation, ...extra } },
    })
  const turn = (await (await invoke('read')).json()).turns[0].id
  const first = await (await invoke('preview', { turn })).json()
  expect(first.updated).toBe(false)
  expect((await invoke('preview', { turn }, 'sandbox')).ok()).toBe(false)
  const updated = original.replace('Customer support', 'Support renamed')
  writeFileSync(config, updated)
  await p.reload()
  await expect(p.getByText(/This new workflow still fits/)).toBeVisible()
  expect((await invoke('apply', { turn, revision: first.revision })).ok()).toBe(false)
  await button(p, 'Approve').click()
  await expect(button(p, 'Open canvas')).toBeVisible()
  expect(readFileSync(config, 'utf8')).toContain('Support renamed')
})

test('removing an agent with its channels previews a local detachment and requires approval even in Auto-apply', async ({
  home: { page: p, cwd },
}) => {
  const file = join(cwd, 'factory.yaml')
  const before = readFileSync(file, 'utf8')
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Remove the spec writer and its linked channels')
  const diagram = p.getByRole('region', { name: 'Workflow diagram' })
  await expect(diagram.getByRole('combobox', { name: 'Preview factory' })).toContainText('Customer support')
  await expect(diagram.getByTestId('rf__node-agent:writer')).toHaveCount(0)
  await expect(diagram.getByTestId('rf__node-board:specs')).toHaveCount(0)
  await expect(diagram.getByTestId('rf__node-board:inbox')).toHaveCount(0)
  const change = p.locator('.chat-review li').first()
  await expect(change).toBeVisible()
  await expect(change).toContainText('Spec writer')
  expect(readFileSync(file, 'utf8')).toBe(before)
  await button(p, 'Approve').click()
  await button(p, 'Open canvas').click()
  await expect(p).toHaveURL(/factory=support/)
  await expect(p.getByTestId('rf__node-agent:writer')).toHaveCount(0)
  await expect(p.getByTestId('rf__node-board:specs')).toHaveCount(0)
  const after = readFileSync(file, 'utf8')
  expect(after).not.toContain('id: writer')
  expect(after).toContain('id: specs')
  expect(after).toContain('id: inbox')
  await p.goto(new URL(p.url()).origin + '/#workspace=studio&factory=engineering')
  await expect(p.getByTestId('rf__node-board:specs')).toBeVisible()
  await expect(p.getByTestId('rf__node-agent:developer')).toBeVisible()
})

test('a merge previews the moved agents and a real, unreported metric before approval', async ({
  home: { page: p, cwd },
}) => {
  const file = join(cwd, 'factory.yaml')
  const before = readFileSync(file, 'utf8')
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Combine all factories and track specs')
  const diagram = p.getByRole('region', { name: 'Workflow diagram' })
  await expect(diagram.getByRole('heading', { name: 'Engineering' })).toBeVisible()
  await expect(diagram.getByTestId('rf__node-agent:writer')).toBeVisible()
  await expect(diagram.getByTestId('rf__node-agent:developer')).toBeVisible()
  const metric = diagram.locator('.metric-card')
  await expect(metric).toContainText('Specs written')
  await expect(metric).toContainText('Spec writer')
  await expect(metric).toContainText('No measurements yet')
  await expect(metric.locator('.metric-value')).toContainText('—of 20')
  await expect(p.locator('.chat-review li').first()).toContainText('support')
  await expect(p.locator('.chat-review li').first()).toBeVisible()
  expect(readFileSync(file, 'utf8')).toBe(before)
  await button(p, 'Approve').click()
  await button(p, 'Open canvas').click()
  await expect(p).toHaveURL(/factory=engineering/)
  await expect(p.locator('.metric-card')).toContainText('No measurements yet')
  await expect(p.getByTestId('rf__node-agent:writer')).toBeVisible()
  expect(readFileSync(file, 'utf8')).not.toContain('id: support')
})

test('approving a merge from the removed canvas follows the surviving factory', async ({
  home: { page: p },
}) => {
  await button(p, 'Canvas').click()
  await expect(p).toHaveURL(/factory=support/)
  await button(p, 'Ask agent to change this factory').click()
  await send(p, 'Combine all factories and track specs')
  await button(p, 'Approve').click()
  await expect(p).toHaveURL(/factory=engineering/)
  await expect(p.getByTestId('rf__node-agent:writer')).toBeVisible()
  await expect(p.getByTestId('rf__node-agent:developer')).toBeVisible()
  await p.reload()
  await expect(p.locator('.metric-card')).toContainText('Specs written')
})

test('Auto-apply saves the approved kind of edit and displays a saved diagram', async ({
  home: { page: p, cwd },
}) => {
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Build a podcast')
  await expect(button(p, 'Open canvas')).toBeVisible()
  await expect(button(p, 'Approve')).toHaveCount(0)
  expect(readFileSync(join(cwd, 'factory.yaml'), 'utf8')).toContain('Podcast')
  await p.reload()
  await expect(button(p, 'Edit permissions')).toHaveText('Ask first')
  await expect(p.getByRole('region', { name: 'Workflow diagram' })).toContainText('Producer')
})

test('a phone user can inspect the diagram and approve it there', async ({ home: { page: p } }) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await send(p, 'Build a podcast')
  await button(p, 'Show diagram').click()
  await expect(p.getByRole('region', { name: 'Workflow diagram' })).toBeVisible()
  await button(p, 'Approve').click()
  await button(p, 'Open canvas').click()
  await expect(p).toHaveURL(/factory=podcast/)
})

test.describe('Claude Code on a personal machine', () => {
  test.use({ claude: true })
  test('shows the local plan, sends selected effort and pins the conversation to Claude Code', async ({
    home: { page: p },
  }) => {
    await p.getByRole('button', { name: /Choose model/ }).click()
    const tabs = p.getByRole('navigation', { name: 'Providers' }).getByRole('button')
    await expect(tabs.nth(2)).toHaveAccessibleName('Claude Code')
    await expect(button(p, 'Claude Code').locator('img')).toHaveAttribute(
      'src',
      '/assets/client-claude.png',
    )
    await button(p, 'Claude Code').click()
    await expect(p.getByText('Claude Max', { exact: true })).toBeVisible()
    await expect(p.getByText(/private@example/)).toHaveCount(0)
    await p.getByRole('option', { name: 'Opus 5.5' }).click()
    await button(p, 'Reasoning effort, default').click()
    await expect(button(p, 'Ultracode')).toHaveCount(0)
    await button(p, 'Extra high').click()
    await button(p, 'Close model picker').click()
    await send(p, 'Plan my outline')
    await expect(p.getByText('Outline ready.', { exact: true })).toBeVisible()
    await p.reload()
    await expect(button(p, 'Reasoning effort, xhigh')).toBeVisible()
    await button(p, 'Choose model, Opus 5.5').click()
    await button(p, 'Codex').click()
    await expect(p.getByText(/This conversation stays with Claude Code/)).toBeVisible()
    await p.getByRole('combobox', { name: 'Search models' }).fill('gpt')
    await expect(p.getByRole('dialog').getByRole('option')).toHaveCount(0)
  })
})

test('tag an agent, share a specific pin and approve a change on the same canvas', async ({
  home: { page: p, cwd },
}) => {
  await button(p, 'Canvas').click()
  const node = p.getByTestId('rf__node-agent:writer')
  await expect(node).toBeVisible()
  await p.keyboard.press('c')
  await node.click()
  const note = p.getByRole('textbox', { name: 'Comment', exact: true })
  await note.fill('Rename @Spec w')
  await expect(p.getByRole('option', { name: /Spec writer/ })).toBeVisible()
  await note.press('Enter')
  await expect(note).toHaveValue('Rename @agent:writer ')
  await note.press('End')
  await note.pressSequentially('to Story editor.')
  await note.press('Enter')
  await button(p, 'Comment 1').click()
  const reply = p.getByLabel('Reply to comment')
  await reply.fill('Use sentence case.')
  await reply.press('Enter')
  await expect(p.getByText('Use sentence case.', { exact: true })).toBeVisible()
  await button(p, 'Ask agent').click()
  const input = p.getByRole('textbox', { name: 'Message', exact: true })
  await expect(input).toBeFocused()
  await input.fill('Please rename @writer')
  await p.getByRole('option', { name: /Spec writer/ }).click()
  await expect(input).toHaveValue('Please rename @agent:writer ')
  await button(p, 'Minimize chat').click()
  await button(p, 'Ask agent to change this factory').click()
  await expect(input).toHaveValue('Please rename @agent:writer ')
  await button(p, 'Send message').click()
  await expect(button(p, 'Approve')).toBeVisible()
  await expect(node).toContainText('Spec writer')
  const last = readFileSync(join(cwd, 'last.txt'), 'utf8')
  expect(last).toContain('Active factory: support')
  expect(last).toContain('Rename @agent:writer to Story editor.')
  expect(last).toContain('Use sentence case.')
  await button(p, 'Approve').click()
  await expect(node).toContainText('Story editor')
  await expect(p).toHaveURL(/factory=support/)
  await button(p, 'Open in Chat').click()
  await expect(p.getByRole('navigation', { name: 'Chat history' })).toContainText('Please rename')
})

test('canvas chat on mobile can apply an edit without a second confirmation', async ({
  home: { page: p },
}) => {
  await p.setViewportSize({ width: 390, height: 844 })
  await button(p, 'Canvas').click()
  await button(p, 'Ask agent to change this factory').click()
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Rename the writer')
  await expect(p.getByText('Changes applied', { exact: true })).toBeVisible()
  const receipt = p.locator('.chat-receipt')
  await expect(receipt).toContainText('1 change')
  await receipt.click()
  await expect(p.locator('.chat-applied li')).toContainText('Story editor')
  await expect(p.getByTestId('rf__node-agent:writer')).toContainText('Story editor')
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
})

const cliAgents = [
  ['Orca', process.platform === 'linux' ? 'orca-ide' : 'orca'],
  ['Antigravity', 'agy'],
  ['Cursor', 'cursor-agent'],
  ['Hermes', 'hermes'],
  ['Grok', 'grok'],
] as const

// Each CLI gets only the fixture directory in PATH. Match the vendor wire
// formats, including separate Orca receipts and Antigravity's streamed result.
function installAgent(cwd: string, name: string, binary: string) {
  writeFileSync(
    join(cwd, binary),
    `#!${process.execPath}
const args = process.argv.slice(2)
const fs = process.getBuiltinModule('fs')
const assert = process.getBuiltinModule('assert/strict')
const print = data => console.log(JSON.stringify(data))
const name = '${name}'
assert.equal(process.env.FACTORY_HOOK_TEST, undefined)
assert.equal(process.env.FACTORY_PASSWORD, undefined)
assert.notEqual(process.cwd(), process.env.HOME)
assert(!args.some(x => ['--yolo','--force','--trust','--dangerously-skip-permissions'].includes(x)))
if (args.includes('--help')) {
  console.log('Grok --single --no-auto-update --no-memory --no-subagents --disable-web-search --model --max-turns --disallowed-tools Cursor --mode --print --input-format --output-format --sandbox --safe-mode --toolsets --cli --query-file --quiet')
  process.exit(0)
}
let text = fs.readFileSync(0,'utf8')
const session = 'a7a79bf9-57fd-43c7-941f-0a51eee81ee7'
const address = 'orca_session_id:' + session
if(name === 'Orca'){
  assert.equal(args[0], 'agent')
  assert.equal(args.at(-1), '--json')
  const reply = result => {print({result});process.exit(0)}
  if(args[1] === 'installed') reply({agents:[{id:'writer'},{id:'--bad'}]})
  if(args[1] === 'launch') {
    assert.equal(args[3], 'writer')
    assert.equal(args[5], 'path:' + fs.realpathSync(process.env.HOME))
    reply({outcome:{kind:'structured',sessionId:session}})
  }
  if(args[1] === 'send') {
    assert.equal(args[2],address)
    fs.writeFileSync('input.txt',args[3])
    reply({status:'accepted',receipt:{kind:'chat',orcaSessionId:session,requestId:'req-1'}})
  }
  if(args[1] === 'wait'){
    assert.equal(args[2],'req-1')
    reply({requestId:'req-1',status:'done',outcome:'success',turn:'own'})
  }
  assert.equal(args[1],'read')
  assert.equal(args[2],address)
  text=fs.readFileSync('input.txt','utf8')
} else if(name === 'Grok'){
  assert.deepEqual(args.slice(0,-1),['--no-auto-update','--sandbox','read-only','--no-memory','--no-subagents','--disable-web-search','--max-turns','1','--disallowed-tools','Bash,Edit,Read,Grep,MCPTool,WebFetch,WebSearch','--output-format','plain','--single'])
  text=args.at(-1)
} else if(name === 'Cursor'){
  assert.deepEqual(args.slice(0,-1),['--print','--mode','ask','--sandbox','enabled','--output-format','json','--'])
  text=args.at(-1)
} else if(name === 'Antigravity'){
  assert.deepEqual(args,['--sandbox','--input-format','stream-json','--output-format','stream-json'])
  text=JSON.parse(text).message.content
} else {
  assert.deepEqual(args,['chat','--cli','--safe-mode','--toolsets','none','--quiet','--query-file','-'])
}
const task = text.startsWith('You are one workflow step.')
assert(text.includes(task ? 'Plan an episode' : 'Build a podcast'))
const answer=task ? name+' draft' : JSON.stringify({answer:name+' ready.',changes:[
  {op:'add_factory',id:'podcast',name:'Podcast'},
  {op:'add_board',id:'episodes',name:'Episodes',review:true},
  {op:'add_agent',factory:'podcast',id:'producer',name:'Producer',instructions:'Outline {{input}}',outputs:['episodes']}
]})
if(name === 'Orca') print({result:{orcaSessionId:session,kind:'chat',state:'done',limited:false,entries:[
  {kind:'message',role:'user',text:text.trim()},{kind:'message',role:'assistant',text:answer}
]}})
if(name === 'Cursor') print({type:'result',subtype:'success',is_error:false,result:answer})
if(name === 'Antigravity'){
  print({event:'init'})
  print({event:'step_update',step_update:{text_delta:'do not display'}})
  print({event:'result',result:{status:'SUCCESS',response:answer}})
}
if(name === 'Hermes' || name === 'Grok') console.log(answer)
`,
    { mode: 0o700 },
  )
}

for (const [name, program] of cliAgents) {
  test.describe(name, () => {
    test.use({ agentCli: [name, program] })
    test('sends an owner chat and runs a separately authorized canvas task', async ({
      home: { page: p, url },
    }) => {
      const trigger = p.getByRole('button', { name: /Choose model/ })
      await trigger.click()
      const icon = '/assets/client-' + name.toLowerCase() + '.png'
      const managed = ['Cursor', 'Orca', 'Hermes'].includes(name)
      const provider = name.toLowerCase()
      const sendDirect = () =>
        p.request.post(url + '/api/v1/command', {
          data: {
            action: 'chat',
            workspace: 'studio',
            request: {
              operation: 'send',
              provider,
              model: name === 'Orca' ? 'writer' : 'default',
              text: 'Build a podcast',
            },
          },
        })
      if (managed) {
        await expect(button(p, name)).toHaveCount(0)
        await p.getByRole('combobox', { name: 'Search models' }).fill(name)
        await expect(p.getByText('No matching models')).toBeVisible()
        await button(p, 'Close model picker').click()
        expect((await sendDirect()).status()).toBe(400)
        await button(p, 'Settings').click()
        await button(p, name).click()
        await button(p, 'Connect ' + name).click()
        await expect(p.getByText('Connected', { exact: true })).toBeVisible()
        await p.reload()
        await expect(p.getByText('Connected', { exact: true })).toBeVisible()
        await button(p, 'Refresh').click()
        await button(p, 'Chat').click()
        await trigger.click()
      }
      const tabIcon = button(p, name).locator('img')
      await expect(tabIcon).toHaveAttribute('src', icon)
      await expect
        .poll(() => tabIcon.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0)
      await button(p, name).click()
      if (managed) await expect(p.getByText('Workspace connection')).toBeVisible()
      await p.getByRole('dialog').getByRole('option').click()
      await send(p, 'Build a podcast')
      await expect(trigger.locator('img')).toHaveAttribute('src', icon)
      await expect(p.getByText(name + ' ready.', { exact: true })).toBeVisible()
      await button(p, 'Approve').click()
      await button(p, 'Open canvas').click()
      const producer = p.getByTestId('rf__node-agent:producer')
      await producer.click()
      await selectChoice(p, 'Provider', name)
      if (managed) await expect(button(p, name + ' connection settings')).toBeVisible()
      await expect(
        p.getByRole('combobox', { name: 'Provider', exact: true }).locator('img'),
      ).toHaveAttribute('src', icon)
      if (name === 'Orca') await selectChoice(p, 'Orca agent', 'writer')
      await p.getByRole('switch', { name: 'Agent enabled' }).click()
      await button(p, 'Save agent').click()
      await expect(button(p, 'Run once')).toBeDisabled()
      await expect(producer.getByRole('img', { name, exact: true })).toHaveAttribute('src', icon)
      await button(p, 'Authorize ' + name + ' for new tasks').click()
      await button(p, 'Run once').click()
      await p.getByPlaceholder('What needs to happen?').fill('Plan an episode')
      await button(p, 'Run once').click()
      await button(p, /Episodes.*Needs review/).click({ timeout: 12000 })
      await expect(p.getByLabel('Review draft')).toHaveValue(name + ' draft', { timeout: 12000 })
      await producer.click()
      await button(p, 'Revoke access').click()
      await expect(button(p, 'Run once')).toBeDisabled()
      const rejected = await p.request.post(url + '/api/v1/command', {
        data: {
          action: 'chat',
          workspace: 'studio',
          request: {
            operation: 'send',
            provider: name.toLowerCase(),
            model: '--bad',
            text: 'unlisted model',
          },
        },
      })
      expect(rejected.status()).toBe(400)
      if (managed) {
        await button(p, name + ' connection settings').click()
        p.once('dialog', (d) => d.accept())
        await button(p, 'Disconnect').click()
        await expect(p.getByText('Disconnected', { exact: true })).toBeVisible()
        expect((await sendDirect()).status()).toBe(400)
        await button(p, 'Chat').click()
        await p.getByRole('navigation', { name: 'Chat history' }).getByText('Build a podcast').click()
        await expect(trigger).toBeDisabled()
        await expect(button(p, name + ' connection settings')).toBeVisible()
        await button(p, 'New chat').click()
        await trigger.click()
        await expect(button(p, name)).toHaveCount(0)
      }
    })
  })
}

test.describe('OpenRouter', () => {
  test.use({ openRouter: true })
  test('lists only host-approved models, keeps the key private and authorizes the saved model', async ({
    home: { page: p, url },
  }) => {
    const api = (request: object) =>
      p.request.post(url + '/api/v1/command', {
        data: { action: 'chat', workspace: 'studio', request },
      })
    const catalog = await (await api({ operation: 'providers' })).json()
    expect(JSON.stringify(catalog)).not.toContain('fixture-only-never-send')
    expect(catalog.providers).toContainEqual(
      expect.objectContaining({
        id: 'openrouter',
        available: true,
        models: ['openrouter/auto', 'example/test'],
      }),
    )
    const trigger = p.getByRole('button', { name: /Choose model/ })
    await trigger.click()
    await button(p, 'OpenRouter').click()
    await p.getByRole('option', { name: 'example/test' }).click()
    await expect(trigger.locator('img')).toHaveAttribute('src', '/assets/client-openrouter.png')
    await expect(trigger).toContainText('example/test')
    const rejected = await api({
      operation: 'send',
      provider: 'openrouter',
      model: 'example/other',
      text: 'not allowed',
    })
    expect(rejected.status()).toBe(400)
    await button(p, 'Factories').first().click()
    const writer = p.getByTestId('rf__node-agent:writer')
    await writer.click()
    await selectChoice(p, 'Provider', 'OpenRouter')
    await selectChoice(p, 'Model', 'example/test')
    await button(p, 'Save agent').click()
    await expect(writer.getByRole('img', { name: 'OpenRouter' })).toBeVisible()
    await expect(button(p, 'Run once')).toBeDisabled()
    await button(p, 'Authorize OpenRouter for new tasks').click()
    await expect(button(p, 'Run once')).toBeEnabled()
    await button(p, 'Revoke access').click()
    await expect(button(p, 'Run once')).toBeDisabled()
  })
})

test('Codex settings guide the owner from a missing CLI to a verified ChatGPT login', async ({
  home: { page: p, cwd },
}) => {
  const backup = join(cwd, 'saved-codex')
  renameSync(join(cwd, 'codex'), backup)
  const bin = join(cwd, '.local/bin')
  const path = join(bin, 'codex')
  let downloads = 0
  await p.route('**/api/v1/command', async (route) => {
    const body = route.request().postDataJSON()
    if (body.action !== 'install_cli') return route.continue()
    expect(body).toEqual({ action: 'install_cli', client: 'codex' })
    downloads++
    mkdirSync(bin, { recursive: true })
    writeFileSync(path, '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    await route.fulfill({ json: { client: 'codex', installed: true, path } })
  })
  await button(p, 'Settings').click()
  await button(p, 'Codex').click()
  await expect(p.getByText('Not installed', { exact: true })).toBeVisible()
  expect(downloads).toBe(0)
  await button(p, 'Install Codex CLI').click()
  await expect(p.getByText('Sign-in required')).toBeVisible()
  await expect(button(p, 'Install Codex CLI')).toHaveCount(0)
  await p.getByText('Server without a browser?').click()
  await expect(p.locator('details pre')).toContainText('login --device-auth')
  await expect(p.locator('details pre')).toContainText(path)
  await p.setViewportSize({ width: 390, height: 844 })
  await expect(button(p, 'Copy device sign-in command')).toBeVisible()
  expect(await p.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390)
  renameSync(backup, path)
  await button(p, 'Check again').click()
  await expect(p.getByText('Ready', { exact: true })).toBeVisible()
  await button(p, 'Open Chat').click()
  await expect(p).toHaveURL(/page=chat/)
  expect(downloads).toBe(1)
})

test('Add provider offers the host installer before Codex can be selected', async ({
  home: { page: p, cwd },
}) => {
  const backup = join(cwd, 'saved-codex')
  renameSync(join(cwd, 'codex'), backup)
  await p.route('**/api/v1/command', async (route) => {
    if (route.request().postDataJSON().action !== 'install_cli') return route.continue()
    const path = join(cwd, 'codex')
    renameSync(backup, path)
    await route.fulfill({ json: { client: 'codex', installed: true, path } })
  })
  await button(p, 'Factories').first().click()
  await p.getByTestId('rf__node-agent:writer').click()
  await selectChoice(p, 'Provider', '＋ Add provider')
  await button(p, 'Codex · ChatGPT').click()
  await button(p, 'Install Codex CLI').click()
  await button(p, 'Use Codex · ChatGPT').click()
  await expect(p.getByRole('combobox', { name: 'Provider', exact: true })).toHaveText('Codex · ChatGPT')
})

test('Chat requires owner approval before ensuring Codex even with Auto-apply', async ({
  home: { page: p, cwd },
}) => {
  await choosePermission(p, 'Auto-apply')
  await send(p, 'Instalá Codex en la máquina de Factory')
  await expect(p.locator('.chat-approval li')).toContainText('Install Codex CLI in ~/.local/bin')
  // Change the host after preview. Apply must use the installer and preserve a conflicting file.
  const executable = join(cwd, 'codex')
  const backup = join(cwd, 'saved-codex')
  renameSync(executable, backup)
  mkdirSync(join(cwd, '.local/bin'), { recursive: true })
  const conflict = join(cwd, '.local/bin/codex')
  writeFileSync(conflict, 'keep me')
  await button(p, 'Approve').click()
  await expect(p.getByText(/A file already exists at the CLI destination/)).toBeVisible()
  expect(readFileSync(conflict, 'utf8')).toBe('keep me')
  renameSync(backup, executable)
  await button(p, 'Approve').click()
  await expect(p.getByText(/Codex CLI is already installed/)).toBeVisible()
  await expect(p.locator('.chat-reply')).not.toContainText(cwd)
  await button(p, 'Codex settings').click()
  await expect(p.getByText('Ready', { exact: true })).toBeVisible()
})

test('missing host CLIs install only on request and refresh without losing a draft', async ({
  home: { page: p, cwd },
}) => {
  const trigger = p.getByRole('button', { name: /Choose model/ })
  await expect(trigger).toBeEnabled()
  const input = p.getByLabel('Message', { exact: true })
  await input.fill('Keep this draft')
  renameSync(join(cwd, 'codex'), join(cwd, 'saved-codex'))
  const requested: string[] = []
  await p.route('**/api/v1/command', async (route) => {
    const body = route.request().postDataJSON()
    if (body.action !== 'install_cli') return route.continue()
    requested.push(body.client)
    if (requested.length === 1)
      return route.fulfill({ status: 400, json: { error: 'Download interrupted' } })
    // Simulate a completed download without contacting the registry.
    const dir = join(cwd, '.local/bin')
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, body.client), '#!/bin/sh\nexit 1\n', { mode: 0o700 })
    await route.fulfill({ json: { installed: true, client: body.client, path: join(dir, body.client) } })
  })
  await trigger.click()
  await button(p, 'Refresh models').click()
  const dialog = p.getByRole('dialog', { name: 'Choose a model' })
  await expect(dialog.getByRole('button', { name: 'Install Codex CLI' })).toBeVisible()
  await button(p, 'Claude Code').click()
  await expect(button(p, 'Install Claude Code CLI')).toBeVisible()
  expect(requested).toEqual([])
  await button(p, 'Install Claude Code CLI').click()
  await expect(dialog.getByRole('alert')).toHaveText('Download interrupted')
  await button(p, 'Retry installing Claude Code CLI').click()
  await expect(dialog.getByText(/Set FACTORY_CLAUDE=1/)).toBeVisible()
  await expect(button(p, 'Install Claude Code CLI')).toHaveCount(0)
  await button(p, 'Close model picker').click()
  await button(p, 'Install Codex CLI').click()
  await expect(p.getByText(/codex login/)).toBeVisible()
  await expect(button(p, 'Install Codex CLI')).toHaveCount(0)
  expect(requested).toEqual(['claude', 'claude', 'codex'])
  await expect(input).toHaveValue('Keep this draft')
})

test.describe('Built-in Pi', () => {
  test.use({ pi: true })

  test('connect, preview a new agent in Chat, authorize, execute and review', async ({
    home: { page: p, cwd, url },
  }) => {
    await button(p, 'Settings').click()
    await button(p, 'Pi').click()
    const service = p.getByRole('combobox', { name: 'Model service' })
    await service.click()
    await expect(p.getByRole('option', { name: 'Ollama · Local' })).toBeVisible()
    await service.press('Escape')
    await expect(service).toHaveText('OpenRouter')
    await service.press('End')
    await service.press('Enter')
    await expect(service).toHaveText('Ollama · Local')
    await button(p, 'Connect Pi').click()
    await expect(p.getByText('Connected', { exact: true })).toBeVisible()
    await button(p, 'Chat').click()
    const before = readFileSync(join(cwd, 'factory.yaml'), 'utf8')
    await send(
      p,
      'Create and enable a Pi agent named Pi editor, using the local model and the Approved specs channel',
    )
    const review = p.locator('.chat-approval')
    await expect(review).toContainText('factory-pi')
    await expect(review).toContainText('ollama/tiny:latest')
    expect(readFileSync(join(cwd, 'factory.yaml'), 'utf8')).toBe(before)
    await button(p, 'Approve').click()
    await button(p, 'Open canvas').click()
    await p.getByTestId('rf__node-agent:editor').click()
    const provider = p.getByRole('combobox', { name: 'Provider', exact: true })
    await expect(provider).toHaveText('Pi')
    await provider.click()
    await expect(p.getByRole('option', { name: 'Pi', exact: true })).toHaveAttribute(
      'aria-selected',
      'true',
    )
    await provider.press('Escape')
    const model = p.getByRole('combobox', { name: 'Model', exact: true })
    await model.click()
    await expect(p.getByRole('option', { name: 'ollama/tiny:latest' })).toBeVisible()
    await model.press('Escape')
    await expect(model).toHaveText('ollama/tiny:latest')
    await expect(button(p, 'Run once')).toBeDisabled()
    await button(p, 'Authorize Pi for new tasks').click()
    await button(p, 'Run once').click()
    await p.getByPlaceholder('What needs to happen?').fill('Edit a release note')
    await button(p, 'Run once').click()
    await button(p, /Approved specs.*Needs review/).click({ timeout: 12000 })
    await expect(p.getByLabel('Review draft')).toHaveValue('Pi draft for review')
    const result = await p.request.post(url + '/api/v1/command', {
      data: { action: 'agent_connection', workspace: 'studio', provider: 'pi', operation: 'disconnect' },
    })
    expect((await result.json()).connected).toBe(false)
    const grants = await p.request.post(url + '/api/v1/command', {
      data: { action: 'agent_grants', workspace: 'studio' },
    })
    expect((await grants.json()).agents[0].granted).toBe(false)
  })

  test('set a private key and choose Pi and a cloud model on the canvas', async ({
    home: { page: p, cwd },
  }) => {
    await button(p, 'Settings').click()
    await button(p, 'Pi').click()
    const key = 'fixture-cloud-secret'
    await p.getByLabel('OpenRouter API key').fill(key)
    await button(p, 'Connect Pi').click()
    await expect(p.getByText('Connected', { exact: true })).toBeVisible()
    await button(p, 'Factories').first().click()
    await p.getByTestId('rf__node-agent:writer').click()
    await selectChoice(p, 'Provider', 'Pi')
    const model = p.getByRole('combobox', { name: 'Model', exact: true })
    await expect(model).toBeEnabled()
    await model.press('Home')
    await model.press('Enter')
    await expect(model).toHaveText('openrouter/example/test')
    await button(p, 'Save agent').click()
    await expect(button(p, 'Authorize Pi for new tasks')).toBeEnabled()
    const yaml = readFileSync(join(cwd, 'factory.yaml'), 'utf8')
    expect(yaml).toContain('factory-pi')
    expect(yaml).not.toContain(key)
    await button(p, 'Close panel').click()
    await button(p, 'New agent').click()
    const dialog = p.getByRole('dialog', { name: 'New agent' })
    await dialog.getByRole('textbox', { name: 'Name' }).fill('New Pi reviewer')
    const provider = dialog.getByRole('combobox', { name: 'Provider' })
    await provider.press('End')
    await expect(dialog.getByRole('option', { name: 'Pi', exact: true })).toBeVisible()
    await provider.press('Enter')
    await expect(provider).toHaveText('Pi')
    await expect(dialog.getByRole('combobox', { name: 'Model', exact: true })).toHaveText(
      'openrouter/example/test',
    )
    await selectChoice(p, 'Review channel', 'Approved specs')
    await button(p, 'Create agent').click()
    await expect(p.getByRole('switch', { name: 'Agent enabled' })).not.toBeChecked()
    await expect(p.getByRole('combobox', { name: 'Provider' })).toHaveText('Pi')
    await expect(model).toHaveText('openrouter/example/test')
  })
})

test.describe('Full control over remote MCP', () => {
  test.use({ authenticated: true })

  for (const client of ['T3', 'Grok Bot']) {
    test(
      client +
        ' owner issues a private key from Chat, previews and applies a remote edit and revokes access',
      async ({ home: { page, cwd, url } }) => {
        const grok = client === 'Grok Bot'
        await send(
          page,
          grok
            ? 'Conectá Grok Bot para controlar toda la Factory con un prompt'
            : 'Quiero controlar toda Factory por MCP remoto con una clave sin vencimiento',
        )
        await button(page, 'Connect ' + client + ' to Factory').click()
        const dialog = page.getByRole('dialog', { name: 'Connect your agent' })
        await expect(dialog.getByText('No active keys in this workspace.')).toBeVisible()
        await dialog.getByLabel('Factory HTTPS address').fill('https://factory.example.org')
        const permissions = dialog.getByRole('combobox', { name: 'Key permissions' })
        await expect(permissions).toHaveText('Preview only')
        await permissions.click()
        await expect(dialog.getByRole('option', { name: 'Full control' })).toBeVisible()
        await permissions.press('End')
        await permissions.press('Escape')
        await expect(permissions).toHaveText('Preview only')
        await permissions.click()
        await permissions.press('End')
        await permissions.press('Enter')
        await expect(permissions).toHaveText('Full control')
        await expect(
          dialog.getByText('Owner access to every workspace and the Factory host.'),
        ).toBeVisible()
        const expiration = dialog.getByRole('combobox', { name: 'Key expiration' })
        await expect(expiration).toHaveText('30 days')
        const suffix = grok ? ' and Grok prompt' : ''
        await expect(button(page, 'Create 30-day full control key' + suffix)).toBeEnabled()
        await expiration.click()
        await dialog.getByRole('option', { name: 'Never' }).click()
        await expect(expiration).toHaveText('Never')
        await expect(dialog.getByText('This key stays active until you revoke it.')).toBeVisible()
        await button(page, 'Create permanent full control key' + suffix).click()
        await expect(dialog.getByText(/Never expires/)).toBeVisible()
        await expect(dialog.getByText(/factory-.* · Full control · All workspaces/)).toBeVisible()
        await expect(dialog.locator('pre').nth(1)).toContainText('factory_run')
        await button(page, 'Show key').click()
        const key = await dialog.getByLabel('Private MCP key').inputValue()
        expect((await dialog.locator('pre').allTextContents()).some((text) => text.includes(key))).toBe(
          false,
        )
        if (grok) {
          await expect(button(page, 'Grok Bot')).toHaveAttribute('aria-pressed', 'true')
          await expect(dialog.getByText(/Grok Bot · factory-/)).toBeVisible()
          await page.evaluate(() => {
            Object.defineProperty(navigator, 'clipboard', {
              value: {
                writeText: async (text: string) => {
                  document.body.dataset.copied = text
                },
              },
            })
          })
          await button(page, 'Copy Grok Bot prompt').click()
          const prompt = await page.locator('body').getAttribute('data-copied')
          expect(prompt).toContain('https://factory.example.org/api/v1/mcp')
          expect(prompt).toContain('secure secret card')
          expect(prompt).toContain('Authorization: Bearer $' + '{FACTORY_MCP_')
          expect(prompt).not.toContain('t3_mcp')
          expect(prompt).not.toContain(key)
          const tools = await page.request.post(url + '/api/v1/mcp', {
            headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
            data: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} },
          })
          expect(
            (await tools.json()).result.tools.some((tool: { name: string }) => tool.name === 'factory_run'),
          ).toBe(true)
          await button(page, 'Refresh access').click()
          await expect(dialog.getByText(/Tools listed .*Last active/)).toBeVisible()
          await expect(button(page, 'Copy Grok Bot prompt')).toBeVisible()
        }
        const rpc = (request: object) =>
          page.request.post(url + '/api/v1/mcp', {
            headers: { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
            data: {
              jsonrpc: '2.0',
              id: 1,
              method: 'tools/call',
              params: { name: 'factory_chat', arguments: { workspace: 'studio', request } },
            },
          })
        const chat = async (request: object) => {
          const { result } = await (await rpc(request)).json()
          expect(result.isError).not.toBe(true)
          return result.structuredContent
        }
        const file = join(cwd, 'factory.yaml')
        const before = readFileSync(file, 'utf8')
        const sent = await chat({
          operation: 'send',
          text: 'Renombrá writer a Redactor',
          provider: 'codex',
          model: 'default',
          permission: 'ask_first',
        })
        const target = { thread: sent.thread.id, turn: sent.turns[0].id }
        await expect
          .poll(async () => (await chat({ operation: 'read', thread: target.thread })).turns[0].status)
          .toBe('proposed')
        const draft = await chat({ operation: 'preview', ...target })
        expect(draft.preview.factories[0].agents[0].name).toBe('Redactor')
        expect(readFileSync(file, 'utf8')).toBe(before)
        await chat({ operation: 'apply', ...target, revision: draft.revision })
        expect(readFileSync(file, 'utf8')).toContain('Redactor')
        page.once('dialog', (d) => d.accept())
        await button(page, 'Revoke').click()
        await expect(permissions).toHaveText('Preview only')
        await expect(expiration).toHaveText('30 days')
        expect((await rpc({ operation: 'list' })).status()).toBe(401)
      },
    )
  }
})

test.describe('Chat and sign-in methods', () => {
  test.use({ authenticated: true })
  test('Chat reviews a status lookup and hands private setup to the security dialog', async ({
    home: { page: p },
  }) => {
    await send(p, 'Quiero entrar con una passkey y un código de Google Authenticator')
    await p.locator('.chat-turn').getByRole('button', { name: 'Sign-in and security' }).click()
    const dialog = p.getByRole('dialog', { name: 'Sign-in and security' })
    await expect(dialog.getByRole('heading', { name: 'Authenticator app' })).toBeVisible()
    await p.keyboard.press('Escape')
    await send(p, '¿Qué métodos de inicio de sesión tengo?')
    await expect(p.getByText('Review action', { exact: true })).toBeVisible()
    await expect(p.getByText(/Read your sign-in methods/).first()).toBeVisible()
    await button(p, 'Approve').click()
    await expect(p.getByText(/No passkeys\./)).toBeVisible()
    await expect(p.getByText(/Authenticator app off/)).toBeVisible()
    // A model cannot weaken sign-in, even with a plausible command.
    await send(p, 'Desactivá mi authenticator')
    await expect(p.getByText(/Use the trusted settings controls/).first()).toBeVisible()
    await expect(button(p, 'Approve')).toHaveCount(0)
  })
})
