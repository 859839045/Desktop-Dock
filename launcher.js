// 启动器：清除 ELECTRON_RUN_AS_NODE 环境变量，然后 spawn Electron 进程
// CMD 的 set VAR= 不一定能真正删除环境变量，用 Node.js 更可靠

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

// 关键：删除 ELECTRON_RUN_AS_NODE，否则 Electron 会以纯 Node 模式运行，不显示 GUI
delete process.env.ELECTRON_RUN_AS_NODE;

const projectDir = __dirname;
const electronExe = path.join(projectDir, 'node_modules', 'electron', 'dist', 'electron.exe');
const logFile = path.join(projectDir, 'startup.log');

function writeLog(message) {
  const timestamp = new Date().toISOString();
  fs.appendFileSync(logFile, `[${timestamp}] ${message}\n`, 'utf8');
}

// 检查 electron.exe 是否存在
if (!fs.existsSync(electronExe)) {
  console.error('[错误] electron.exe 不存在，请先运行 npm install');
  writeLog('electron.exe 不存在，请先运行 npm install');
  process.exit(1);
}

// spawn Electron，脱离当前进程独立运行
const env = { ...process.env };
// 再次确保没有 ELECTRON_RUN_AS_NODE
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronExe, ['.'], {
  cwd: projectDir,
  stdio: 'ignore',
  detached: true,
  env: env
});

child.on('error', error => {
  writeLog(`Electron 启动失败: ${error.message}`);
});

child.on('exit', (code, signal) => {
  if (code && code !== 0) {
    writeLog(`Electron 异常退出，code=${code}, signal=${signal || ''}`);
  }
});

child.unref(); // 让子进程独立，父进程可以退出

writeLog('Electron 启动命令已执行');

console.log('桌面导航栏已启动！');
console.log('位置：屏幕底部居中');
console.log('系统托盘右键：打开设置 / 退出');
process.exit(0);
