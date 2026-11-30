import { copyFile, mkdir, mkdtemp, readFile, rename, rm, stat } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { createHash } from 'node:crypto'
import { dirname, join, delimiter } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const exec = promisify(execFile)
let current

async function install(cwd) {
  const args = ['ci', '--omit=dev', '--ignore-scripts', '--workspaces=false', '--no-audit', '--no-fund']
  if (process.platform !== 'win32') return exec('npm', args, { cwd })
  for (const dir of [dirname(process.execPath), ...(process.env.PATH ?? '').split(delimiter)]) {
    const cli = join(dir, 'node_modules', 'npm', 'bin', 'npm-cli.js')
    if (await stat(cli).then(s => s.isFile(), () => false)) return exec(process.execPath, [cli, ...args], { cwd, windowsHide: true })
  }
  throw new Error('找不到 npm，请检查云崽服务的 Node.js 安装。')
}

async function load(log) {
  const lock = await readFile(join(root, 'package-lock.json'))
  const { packages } = JSON.parse(lock)
  // Honour an explicit npm ci in the plugin directory. A hoisted, older SDK
  // from an unrelated Yunzai plugin must not silently replace the locked one.
  const local = await Promise.all(Object.keys(packages[''].dependencies).map(async name => {
    const key = `node_modules/${name}`
    try { return JSON.parse(await readFile(join(root, key, 'package.json'))).version === packages[key].version }
    catch { return false }
  }))
  if (local.every(Boolean)) {
    try { return await import('./dependencies.js') } catch (err) { if (err.code !== 'ERR_MODULE_NOT_FOUND') throw err }
  }
  const cache = join(root, '.runtime')
  const entry = await readFile(join(root, 'lib', 'dependencies.js'))
  const hash = createHash('sha256').update(lock).update(entry).digest('hex').slice(0, 16)
  const dest = join(cache, hash)
  const url = pathToFileURL(join(dest, 'dependencies.js')).href
  if (await stat(dest).then(s => s.isDirectory(), () => false)) return import(url)

  log('info', '首次加载，正在安装锁文件中的 npm 依赖。')
  await mkdir(cache, { recursive: true })
  const stage = await mkdtemp(join(cache, 'install-'))
  try {
    await Promise.all(['package.json', 'package-lock.json', 'lib/dependencies.js'].map(name =>
      copyFile(join(root, name), join(stage, name.split('/').at(-1)))))
    try { await install(stage) } catch (err) { throw new Error(`安装依赖失败 (${err.code ?? 'npm'})，请检查 npm 和网络，或在插件目录运行 npm ci 后重启。`) }
    try { await rename(stage, dest) } catch (err) { if (!await stat(dest).then(s => s.isDirectory(), () => false)) throw err }
  } finally { await rm(stage, { recursive: true, force: true }) }
  return import(url)
}

export function runtime(log) {
  current ??= load(log).catch(err => { current = undefined; throw err })
  return current
}
