import {DurableObject} from 'cloudflare:workers'
import {accountHash, dayMs, usageObject, utcDay} from '../server/usage-metrics.mjs'
import {UsageStore} from '../server/usage-store.mjs'

export const usageStub = env => env.USAGE.get(env.USAGE.idFromName(usageObject))

export function usageWriter(env, account, feedback = false) {
  return async row => {
    const purpose = feedback ? 'feedback' : `usage:${row.day}`
    const hash = await accountHash(env.CLOUD_USAGE_SALT ?? env.CLOUD_SIGNING_KEY, account, purpose)
    const stub = usageStub(env)
    if (feedback) await stub.saveFeedback(row, hash)
    else await stub.recordCall({...row, pull: row.pull ?? {waited: false, outcome: '-', bucket: 0}}, hash)
  }
}

export class CloudUsage extends DurableObject {
  #store = new UsageStore(this.ctx.storage)
  #day

  async #retain() {
    const today = utcDay()
    if (this.#day === today) return
    this.#store.prune()
    await this.ctx.storage.setAlarm((today + 1) * dayMs)
    this.#day = today
  }

  async recordCall(row, hash) {
    await this.#retain()
    this.#store.record(row, hash)
  }

  async saveFeedback(row, hash) {
    await this.#retain()
    this.#store.save(row, hash)
  }

  async alarm() {
    this.#day = undefined
    await this.#retain()
  }
}
