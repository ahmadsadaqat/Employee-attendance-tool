// Prepare the runtime for both manual Windows builds and release builds.
const { execFileSync, spawnSync } = require('node:child_process')
const { GH_TOKEN, GITHUB_TOKEN, ...env } = process.env
const options = { env, stdio: 'inherit' }
const run = (program, ...args) => execFileSync(program, args, options)
if (process.platform !== 'win32') {
  throw new Error('Use a native Windows machine to package the Windows reader.')
}
const python = spawnSync('py', ['-3.12', '--version'], { env }).status === 0
  ? ['py', '-3.12']
  : ['python']
run(...python, '-m', 'venv', 'runtime/venv')
const interpreter = 'runtime/venv/Scripts/python.exe'
run(interpreter, '-m', 'pip', 'install', 'pyinstaller', 'cryptography')
run(interpreter, '-m', 'PyInstaller', '--clean', '--noconfirm', '--onefile',
  '--distpath', 'runtime', '--workpath', 'runtime/work', '--specpath', 'runtime',
  'scripts/zk-read.py')
run('runtime/zk-read.exe', '--self-test')
run('runtime/zk-read.exe', '--test-install')
