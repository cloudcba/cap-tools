import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
export const nodeVersion = '24.22.3';
const release = 'node-v' + nodeVersion;
const dist = 'https://nodejs.org/dist/v' + nodeVersion + '/';
const runtimeLimit = 128 * 1024 * 1024;
// Pinned from nodejs.org/dist/v24.22.3/SHASUMS256.txt. Never use an unverified mirror or PATH binary.
const distributions = {
  'darwin-x64': '977614af0504c81045e7fd85596dbca0e5f951b96681516dadafedcca8c447f7',
  'darwin-arm64': 'ff6e17d4874b76d272212b908cc020d6e815fba5a6c7eaaa06add725840307fd',
  'win32-x64': '86fc4785327db5f5c7558dc6156c543b433c313e813a222e088086222ab4afa6',
  'linux-x64': '061ec3e3062115705b56b51fa9cc330ab50d34b6969387d4e4b1a50c6809acc2',
  'linux-arm64': '261af2af250dfd7e9f25cf151d1b2713a0adf8f10a9ad116c4947f68627affe8'
};
const license = {
  name: release + '-LICENSE',
  url: 'https://raw.githubusercontent.com/nodejs/node/v' + nodeVersion + '/LICENSE',
  sha: '5888dbb9a1d2b18f2c3e6c5f6af1b39de658372b402a0577b002777f14c62ace',
  limit: 1024 * 1024
};

// electron-builder's Arch enum: x64=1, arm64=3. Use the target, never process.arch.
export function runtimeAsset(platform, arch) {
  const target = ({1: 'x64', 3: 'arm64'})[arch], key = platform + '-' + target;
  if (!Object.hasOwn(distributions, key)) throw Error('不支持打包此目标的 Cap Tools CLI：' + key);
  if (platform === 'win32') return {
    name: release + '-win-x64-node.exe', url: dist + 'win-x64/node.exe',
    sha: distributions[key], executable: 'node.exe'
  };
  const folder = release + '-' + key;
  return {name: folder + '.tar.gz', url: dist + folder + '.tar.gz',
    sha: distributions[key], entry: folder + '/bin/node', executable: 'node'};
}

export function verifyAsset(data, {sha, name, limit = runtimeLimit}) {
  if (!Buffer.isBuffer(data) || data.length === 0 || data.length > limit ||
      createHash('sha256').update(data).digest('hex') !== sha)
    throw Error('Cap Tools CLI 运行时校验失败：' + name);
  return data;
}

async function acquire(asset, cache, fetchImpl) {
  const limit = asset.limit ?? runtimeLimit;
  if (cache) {
    // A supplied cache is deliberately offline and still subject to the same pinned digest.
    const file = join(resolve(cache), asset.name);
    const info = await lstat(file);
    if (!info.isFile() || info.size === 0 || info.size > limit) throw Error('CLI 运行时预下载文件无效：' + asset.name);
    return verifyAsset(await readFile(file), asset);
  }
  const response = await fetchImpl(asset.url, {redirect: 'error', signal: AbortSignal.timeout(120_000)});
  if (!response.ok || !response.body) throw Error('无法下载 CLI 运行时：' + asset.name + ' (' + response.status + ')');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > limit) throw Error('CLI 运行时超过大小上限：' + asset.name);
    chunks.push(chunk);
  }
  return verifyAsset(Buffer.concat(chunks, bytes), asset);
}

export async function stageCliRuntime(context, {cache = process.env.CAP_TOOLS_CLI_RUNTIME_CACHE, fetchImpl = globalThis.fetch} = {}) {
  const asset = runtimeAsset(context.electronPlatformName, context.arch);
  const cli = join(context.packager.getResourcesDir(context.appOutDir), 'cli');
  // This hook runs after extraResources; refuse an incorrectly staged build.
  await Promise.all(['cap-tools.mjs','wire.mjs','README.md'].map(async name=>{
    if (!(await stat(join(cli, name))).isFile()) throw Error('安装版缺少 CLI 资源：' + name);
  }));
  const [archive, notices] = await Promise.all([acquire(asset, cache, fetchImpl), acquire(license, cache, fetchImpl)]);
  const temp = await mkdtemp(join(tmpdir(), 'cap-cli-runtime-'));
  try {
    let executable = archive;
    if (asset.entry) {
      const source = join(temp, asset.name);
      await writeFile(source, archive, {flag:'wx', mode:0o600});
      // Extract only the exact executable to stdout; never expand archive paths onto disk.
      ({stdout: executable} = await exec('tar', ['-xzOf', source, asset.entry], {
        encoding:'buffer', maxBuffer:runtimeLimit, timeout:30_000, windowsHide:true
      }));
      if (!executable.length) throw Error('CLI 运行时压缩包缺少可执行文件');
    }
    const dest = join(cli, 'runtime');
    await mkdir(dest, {recursive: true});
    const path = join(dest, asset.executable);
    await writeFile(path, executable, {flag:'wx', mode:0o755});
    if (context.electronPlatformName !== 'win32') await chmod(path, 0o755);
    await writeFile(join(dest, 'LICENSE'), notices, {flag:'wx', mode:0o644});
  } finally { await rm(temp, {recursive:true, force:true}); }
}

export default function afterPack(context) {
  return stageCliRuntime(context);
}
