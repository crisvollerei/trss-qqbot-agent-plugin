import { writeFile, rename, rm } from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { qrFile } from './config.js'
import { runtime } from './runtime.js'

export async function scanAccount({ signal, log, file = qrFile, dependencies = runtime }) {
  const { startQrConnect, QRCode } = await dependencies(log)
  signal.throwIfAborted()
  let writes = Promise.resolve()
  const session = new AbortController()
  let cancel
  let active = true
  try {
    return await new Promise((resolve, reject) => {
      cancel = () => reject(signal.reason)
      signal.addEventListener('abort', cancel, { once: true })
      function enqueue(fn) {
        if (!active || signal.aborted) return
        writes = writes.then(fn).catch(reject)
      }
      startQrConnect({
        onQrDisplayed(url) {
          enqueue(async () => {
            const png = await QRCode.toBuffer(url, { type: 'png', width: 512, margin: 4, errorCorrectionLevel: 'M' })
            const temp = `${file}.${randomUUID()}.tmp`
            try {
              await writeFile(temp, png, { flag: 'wx', mode: 0o600 })
              await rename(temp, file)
            } finally { await rm(temp, { force: true }) }
            log('info', `请用手机 QQ 扫描 ${file}，二维码过期会在同一位置更新。`)
          })
        },
        onQrExpired() { enqueue(() => rm(file, { force: true })) },
        onSuccess(accounts) {
          if (!accounts?.[0]) { reject(new Error('扫码未返回机器人账号。')); return }
          writes.then(() => resolve(accounts[0]), reject)
        },
        onFailure: reject,
      }, { signal: session.signal, displayQrCodeToConsole: false, source: 'trss-yunzai' })
    })
  } finally {
    active = false
    signal.removeEventListener('abort', cancel)
    session.abort()
    await writes
    await rm(file, { force: true })
  }
}
