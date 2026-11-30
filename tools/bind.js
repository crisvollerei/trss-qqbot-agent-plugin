import { access } from 'node:fs/promises'
import { readConfig, qrFile } from '../lib/config.js'

try {
  if (await readConfig()) console.log('已保存连接信息，云崽启动时会自动登录。')
  else if (await access(qrFile).then(() => true, () => false)) console.log(`请用手机 QQ 扫描 ${qrFile}，并保持云崽运行。`)
  else console.log(`请启动云崽，看到扫码提示后打开 ${qrFile}。`)
} catch (error) { console.error(error.message); process.exitCode = 1 }
