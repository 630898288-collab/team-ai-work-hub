import path from 'node:path';
import fs from 'node:fs';

/**
 * 路径计算独立成模块，避免循环依赖：
 * config → settings → db → config 会在 ESM 下触发 TDZ 崩溃，
 * 把两端都要用的路径抽出来后，依赖变成 config/settings → db → paths，单向无环。
 *
 * 目录创建也必须放在这一层：ESM 下 db.ts 先于 config.ts 求值，
 * 若把 mkdir 留在 config.ts，指定一个尚不存在的 DATA_DIR 时，
 * db.ts 顶层 new Database(dbPath) 会因目录不存在直接崩溃。
 */

const root = process.cwd();

/** 支持 ~/ 前缀：线上数据要放在项目目录之外 */
function expand(p: string) {
  return p.startsWith('~/') ? path.join(process.env.HOME || '/tmp', p.slice(2)) : p;
}

// 线上沙箱的工作目录。重新部署会用发布包覆盖项目目录，
// 所以运行时数据必须落在项目目录之外，否则下次部署时成果会全部丢失。
const SANDBOX_CWD = '/workspace';
const isSandbox = process.cwd() === SANDBOX_CWD;
// 未显式配置时：线上放项目外（/root/hub-data），本地仍用项目内 storage
const dataDirRaw = process.env.DATA_DIR || (isSandbox ? '/root/hub-data' : './storage');

export const dataDir = path.resolve(root, expand(dataDirRaw));

const rawDbPath = process.env.DB_PATH ?? 'hub.db';

export const dbPath = path.isAbsolute(rawDbPath) ? rawDbPath : path.join(dataDir, rawDbPath);
export const filesDir = path.join(dataDir, 'files');
export const webDist = path.resolve(root, 'web/site');

// 必须在 paths.ts 求值阶段就把目录建好：db.ts 会在自己的模块顶层 new Database(dbPath)，
// 它先于 config.ts 执行，晚一步就会因目录不存在而启动失败。
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(filesDir, { recursive: true });
