// A text over the fuzzy-ru bounds is REFUSED by the fast-intent layer, not treated as «nothing matched»: it must reach neither
// the ASR corrector, the shadow classifier, the grammar adapter nor the brain (matchFastIntent returns null / {kind:'llm'} for
// the brain). End to end through the real matchFastIntent, with a recording stub standing in for the adapter (the corrector,
// the shadow classifier and the grammar hook all post to it) and a fake Home Assistant on loopback ports: no network, no device
// action, no sound. Run: node_modules/.bin/tsx src/backend/check_bounds_refusal.mts
import { mkdtempSync, writeFileSync } from 'node:fs'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const dir = mkdtempSync(join(tmpdir(), 'bounds-refusal-'))
process.env.AISIS_HA_STORE = join(dir, 'connection.json')
process.env.AISIS_HA_AMBIGUITY_FILE = join(dir, 'ambiguity.json')
process.env.SEMANTIC_INTENTS = 'shadow'
process.env.ASR_CORRECT = 'on'
process.env.GRAMMAR_HOOK = 'on'

async function listen (server: Server): Promise<string> {
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}

// The adapter: records every request path with its body, answers «nothing» to all of them.
const adapterHits: { body: string, path: string }[] = []
const adapter = createServer((request: IncomingMessage, response: ServerResponse) => {
  let body = ''
  request.on('data', chunk => { body += String(chunk) })
  request.on('end', () => {
    const path = request.url ?? ''
    adapterHits.push({ body, path })
    response.writeHead(200, { 'Content-Type': 'application/json' })
    if (path === '/intent/decide') response.end(JSON.stringify({ intent: null, listen: false, ms: 1, route: 'none', text: null, volume: null }))
    else if (path === '/asr/correct') response.end(JSON.stringify({ changed: false, confidence: 0, intent: 'unclear', mode: 'ignore', status: 'ok', text: '' }))
    else response.end(JSON.stringify({ ok: false }))
  })
})
const adapterUrl = await listen(adapter)
process.env.AISIS_ADAPTER_INTENT_URL = `${adapterUrl}/intent/decide`
process.env.AISIS_ADAPTER_ASR_URL = `${adapterUrl}/asr/correct`
process.env.AISIS_ADAPTER_LAYA_URL = `${adapterUrl}/laya`

// A Home Assistant with one light, enough for the registry read.
const homeAssistant = createServer((request: IncomingMessage, response: ServerResponse) => {
  request.resume()
  request.on('end', () => {
    const url = request.url ?? ''
    response.writeHead(url === '/auth/providers' || url === '/api/states' || url === '/api/template' ? 200 : 404, { 'Content-Type': 'application/json' })
    if (url === '/api/states') response.end(JSON.stringify([{ attributes: { friendly_name: 'Свет' }, entity_id: 'light.gostinaya', state: 'on' }]))
    else if (url === '/api/template') response.end('light.gostinaya\tСвет\tГостиная\n')
    else response.end('[]')
  })
})
const haUrl = await listen(homeAssistant)
writeFileSync(process.env.AISIS_HA_STORE, JSON.stringify({
  auth: { kind: 'long_lived', token: 'LLAT' }, client_id: 'http://127.0.0.1/', connected_at: 1.7e9, name: 'Home', url: haUrl, uuid: 'uuid-1', version: 1
}))

const { matchFastIntent } = await import('./ha-intents.ts')
const { injectSettings, parseRegistry } = await import('./settings-voice.ts')

const registry = parseRegistry({ ok: true, settings: [{
  id: 'brain.api_key', risk: 'no-voice', secret: true, title: 'Ключ мозга', type: 'text', value: null, voice: { names: ['ключ'] }, writable: true
}], version: 1 })
if (registry === null) throw new Error('the fixture registry did not parse')
injectSettings(registry)

type Result = null | { kind: string, listen?: boolean, text?: null | string }
let pass = 0
let total = 0
const failures: string[] = []
function check (name: string, ok: boolean, detail = ''): void {
  total++
  if (ok) pass++
  else failures.push(`${name} ${detail}`.trim())
}
const show = (result: Result): string => JSON.stringify(result)
// The brain is reached through a null result (the caller sends the phrase on) or an explicit {kind: 'llm'}.
const reachesBrain = (result: Result): boolean => result === null || result.kind === 'llm'
const settle = async (): Promise<void> => await new Promise(resolve => setTimeout(resolve, 150)) // the shadow classifier is not awaited
const hitsOn = (...paths: string[]): number => adapterHits.filter(hit => paths.includes(hit.path)).length

// A fake credential: 65 letters and digits, one «word» over MAX_TOKEN_LENGTH.
const SECRET = 'k3y'.repeat(21) + 'zz'
const REFUSAL = 'Слишком длинная фраза, я её не разбираю.'

// 0. The recorder sees the corrector and the shadow classifier on an ordinary short no-match (otherwise «zero» proves nothing).
adapterHits.length = 0
let result: Result = await matchFastIntent('ключи свет')
await settle()
check('control: a short no-match reaches the corrector', hitsOn('/asr/correct') === 1, `${adapterHits.map(hit => hit.path).join(',')}`)
check('control: a short no-match reaches the shadow classifier', hitsOn('/laya') === 1, `${adapterHits.map(hit => hit.path).join(',')}`)

// 1. Over the bounds, every kind: no request of any kind, and a local answer.
const over: Record<string, string> = {
  '1M-letter word': `включи ${'с'.repeat(1_000_000)} свет`,
  '65-letter word': `ключи ${'а'.repeat(65)}`,
  '201 words': Array.from({ length: 201 }, () => 'а').join(' '),
  '17 sentences': 'Раз. '.repeat(17),
  'over 2000 characters': `${'абвг '.repeat(401)}`.trim(),
  'an over-limit no-match with a sentence the corrector would take': `ключи свет ${'а'.repeat(65)}`
}
for (const [name, text] of Object.entries(over)) {
  adapterHits.length = 0
  result = await matchFastIntent(text) as Result
  await settle()
  check(`${name}: no request to the adapter, the corrector or the shadow classifier`, adapterHits.length === 0, adapterHits.map(hit => hit.path).join(','))
  check(`${name}: not sent on to the brain`, !reachesBrain(result), show(result))
  check(`${name}: refused locally in words`, result?.kind === 'reply' && result.text === REFUSAL && result.listen !== true, show(result))
}

// 2. A credential-bearing phrase for a secret setting.
adapterHits.length = 0
result = await matchFastIntent(`смени ключ ${SECRET}`) as Result
await settle()
check('secret value over the bounds: refused locally', result?.kind === 'reply' && result.text === REFUSAL, show(result))
check('secret value over the bounds: the text reaches no outside service', adapterHits.length === 0 && !adapterHits.some(hit => hit.body.includes(SECRET)))
check('secret value over the bounds: not sent to the brain', !reachesBrain(result), show(result))

// Within the bounds the setting's own no-voice template still answers locally and the corrector is not asked.
adapterHits.length = 0
result = await matchFastIntent(`смени ключ ${SECRET.slice(0, 40)}`) as Result
await settle()
check('secret value within the bounds: answered locally by the setting (not the brain)', !reachesBrain(result) && result?.kind === 'reply', show(result))
check('secret value within the bounds: the corrector is not asked', hitsOn('/asr/correct') === 0, adapterHits.map(hit => hit.path).join(','))

// 3. The refusal does not depend on Home Assistant being up, and an over-limit text is not remembered as a turn.
adapterHits.length = 0
homeAssistant.close()
homeAssistant.closeAllConnections()
result = await matchFastIntent(`смени ключ ${SECRET}`) as Result
await settle()
check('Home Assistant down: the over-limit text is still refused, not routed', result?.kind === 'reply' && result.text === REFUSAL && adapterHits.length === 0, show(result))
const repeat = await matchFastIntent('повтори') as Result
check('the refused text is not remembered (повтори does not repeat it)', repeat === null || repeat.text !== REFUSAL, show(repeat))

// 4. Bounded text with only punctuation is «nothing to match», not a refusal.
adapterHits.length = 0
result = await matchFastIntent('?!') as Result
check('punctuation only is not the over-bounds refusal', result === null || result.text !== REFUSAL, show(result))

adapter.close()
adapter.closeAllConnections()
console.log(`ИТОГ ${pass}/${total}`)
for (const failure of failures) console.log(`FAIL ${failure}`)
process.exit(failures.length === 0 ? 0 : 1)
