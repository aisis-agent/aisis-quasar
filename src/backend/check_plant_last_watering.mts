// Offline check: a plant's «последний был …» names the latest watering of every source. The plant's own
// last_watered entity holds only the manual «полито» button; the care sensor (`*_poliv`, plant_care: true) also
// holds the latest automatic detection in `last_watering_at`. 2026-11-28 the speaker said «последний был 3 ноября»
// (the button) while a watering had been detected on 13 November. Exits 1 on any failure.
// Run: node_modules/.bin/tsx src/backend/check_plant_last_watering.mts
import type { EntityLike } from './entity-index.ts'
import ei from './entity-index.ts'

const { matchEntityQuery } = ei
process.env.TZ = 'Europe/Belgrade' // the station containers' zone: a day is spoken in it

let failures = 0

function check (name: string, ok: boolean, detail = ''): void {
  if (!ok) failures++
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` (${detail})`}`)
}

function entity (entityId: string, state: string, attributes: Record<string, unknown>): EntityLike {
  return { attributes, entity_id: entityId, last_changed: '2026-11-28T14:30:27+00:00', state }
}

function plant (manual: string, care: Record<string, unknown>): Map<string, EntityLike> {
  return new Map([
    entity('sensor.strelitsiia_last_watered', manual, { device_class: 'date', friendly_name: 'Стрелиция Last watered' }),
    entity('sensor.strelitsiia_next_watering', '2026-11-30', { device_class: 'date', friendly_name: 'Стрелиция Next watering' }),
    entity('sensor.strelitsiia_soil_moisture', '45.1', { device_class: 'moisture', friendly_name: 'Стрелиция Soil moisture', unit_of_measurement: '%' }),
    entity('sensor.strelitsiia_poliv', 'ok', { friendly_name: 'Стрелиция — полив', plant_care: true, plant_name: 'Стрелиция', ...care })
  ].map(item => [item.entity_id, item]))
}

const now = new Date('2026-11-28T14:19:05+01:00')
const asked = 'Полить цветы через пять минут.'

const auto = matchEntityQuery(asked, plant('2026-11-03', { last_watering_at: '2026-11-13T03:03:04.253391+00:00', last_watering_source: 'auto' }), new Map(), now)
check('a later automatic detection wins over the manual button', auto.text?.includes('последний был 13 ноября') === true, auto.text)

const manual = matchEntityQuery(asked, plant('2026-11-20', { last_watering_at: '2026-11-13T03:03:04.253391+00:00', last_watering_source: 'auto' }), new Map(), now)
check('a later manual button wins over an older detection', manual.text?.includes('последний был 20 ноября') === true, manual.text)

const reported = matchEntityQuery(asked, plant('2026-11-03', { last_watering_at: '2026-11-25', last_watering_source: 'user_report' }), new Map(), now)
check('a reported day (no time) is read as that day', reported.text?.includes('последний был 25 ноября') === true, reported.text)

const none = matchEntityQuery(asked, plant('2026-11-03', { last_watering_at: null, last_watering_source: 'unknown' }), new Map(), now)
check('no detection keeps the manual date', none.text?.includes('последний был 3 ноября') === true, none.text)

// A detection just before local midnight is that local day, not the UTC one.
const late = matchEntityQuery(asked, plant('2026-11-03', { last_watering_at: '2026-11-26T23:30:00+00:00', last_watering_source: 'auto' }), new Map(), now)
check('an automatic time is spoken as the local day', late.text?.includes('последний был 27 ноября') === true, late.text)

if (failures > 0) {
  console.log(`${failures} failure(s)`)
  process.exit(1)
}
