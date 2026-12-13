import {appendFile, link, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {randomBytes} from 'node:crypto'
import {accountHash, background, usageDays, utcDay} from './usage-metrics.mjs'
import {feedbackLimit} from './feedback.mjs'

export function localUsage(dir) {
  const ready = () => mkdir(dir, {recursive: true, mode: 0o700})
  const saltPath = join(dir, '.usage-salt')
  let salt
  let cleanedDay
  let metricHash

  async function readSalt() {
    await ready()
    try { return await readFile(saltPath, 'utf8') }
    catch (error) { if (error.code !== 'ENOENT') throw error }
    const scratch = await mkdtemp(join(dir, '.usage-'))
    try {
      const file = join(scratch, 'salt')
      await writeFile(file, randomBytes(32).toString('hex'), {mode: 0o600})
      try { await link(file, saltPath) }
      catch (error) { if (error.code !== 'EEXIST') throw error }
      return await readFile(saltPath, 'utf8')
    } finally { await rm(scratch, {recursive: true, force: true}) }
  }
  const getSalt = () => salt ??= readSalt().catch(error => { salt = undefined; throw error })
  const append = (file, row) => appendFile(join(dir, file), JSON.stringify(row) + '\n', {mode: 0o600})

  async function prune(day) {
    if (cleanedDay === day) return
    const names = await readdir(dir)
    await Promise.all(names.filter(name => {
      const metric = /^usage-(\d+)\.jsonl$/.exec(name)
      const slot = /^\.feedback-(\d+)-\d+$/.exec(name)
      return (metric && Number(metric[1]) <= day - usageDays) || (slot && Number(slot[1]) < day)
    }).map(name => rm(join(dir, name), {force: true})))
    cleanedDay = day
  }

  return {
    async record(row) {
      const secret = await getSalt()
      if (metricHash?.day !== row.day) metricHash = {day: row.day, value: accountHash(secret, 'owner', `usage:${row.day}`)}
      await append(`usage-${row.day}.jsonl`, {...row, accountHash: await metricHash.value})
      await prune(row.day)
    },
    async feedback(row) {
      await ready()
      const day = utcDay(Date.parse(row.timestamp))
      // Exclusive slots keep all stdio processes using this state directory on one quota.
      for (let slot = 0; slot < feedbackLimit; slot++) {
        try { await writeFile(join(dir, `.feedback-${day}-${slot}`), '', {flag: 'wx', mode: 0o600}) }
        catch (error) { if (error.code === 'EEXIST') continue; throw error }
        background(undefined, async () => {
          await append('feedback.jsonl', {...row, accountHash: await accountHash(await getSalt(), 'owner', 'feedback')})
          await prune(day)
        })
        return true
      }
      return false
    },
  }
}
