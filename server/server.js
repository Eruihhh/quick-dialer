#!/usr/bin/env node
/*
 * 快捷拨号 · 局域网通话后台
 * ------------------------------------------------------------
 * 零依赖：只用 Node 自带模块（node:http / node:sqlite），需要 Node 22+。
 * 一块目录就是全部：server.js + public/index.html + config.json + data.db
 *
 * 接口分成两组：
 *   设备端（无需登录）：GET /api/ping、POST /api/report、POST /api/heartbeat
 *   后台页面（需登录）：POST /api/login / logout，GET /api/overview / records / export
 *
 * 上报地址在客户端可配置（已内置自动上报，无需令牌）；后台密码在 config.json 里改。
 */
'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const os = require('os');
const { DatabaseSync } = require('node:sqlite');

// 打包成单文件 exe（Node SEA）后没有源码目录，数据/配置/页面都取 exe 所在目录；
// 后台网页内嵌在 exe 里（public/index.html 存在时优先用外部文件，方便改样式）
let ROOT = __dirname;
let SEA = null;
try {
  const sea = require('node:sea');
  if (sea.isSea()) { SEA = sea; ROOT = path.dirname(process.execPath); }
} catch (_) {}
const CFG_FILE = path.join(ROOT, 'config.json');
const PUBLIC_FILE = path.join(ROOT, 'public', 'index.html');

// ── 日志（后台隐藏运行时看不到控制台，写到 logs/hub.log，超 2MB 轮转）─
const LOG_DIR = path.join(ROOT, 'logs');
const LOG_FILE = path.join(LOG_DIR, 'hub.log');
function logLine(tag, text) {
  try {
    fs.mkdirSync(LOG_DIR, { recursive: true });
    if (fs.existsSync(LOG_FILE) && fs.statSync(LOG_FILE).size > 2 * 1024 * 1024) {
      try { fs.renameSync(LOG_FILE, LOG_FILE + '.1'); } catch (_) {}
    }
    const t = new Date();
    const p2 = (n) => (n < 10 ? '0' + n : '' + n);
    const stamp = t.getFullYear() + '-' + p2(t.getMonth() + 1) + '-' + p2(t.getDate()) +
      ' ' + p2(t.getHours()) + ':' + p2(t.getMinutes()) + ':' + p2(t.getSeconds());
    fs.appendFileSync(LOG_FILE, '[' + stamp + '] ' + tag + ' ' + text + '\n');
  } catch (_) {}
}
function log() {
  const s = Array.prototype.map.call(arguments, (x) => (typeof x === 'string' ? x : String(x))).join(' ');
  try { console.log(s); } catch (_) {}
  logLine('INFO', s);
}
function logErr() {
  const s = Array.prototype.map.call(arguments, (x) => (x && x.stack) || String(x)).join(' ');
  try { console.error(s); } catch (_) {}
  logLine('ERR', s);
}

// ── 配置 ────────────────────────────────────────────────────
let cfg = { port: 8730, password: 'admin123', dataFile: 'data.db' };
try {
  if (fs.existsSync(CFG_FILE)) {
    cfg = Object.assign(cfg, JSON.parse(fs.readFileSync(CFG_FILE, 'utf8')));
  } else {
    fs.writeFileSync(CFG_FILE, JSON.stringify(cfg, null, 2), 'utf8');
  }
} catch (e) {
  logErr('读取 config.json 失败，改用默认配置：' + e.message);
}

// ── 数据库 ──────────────────────────────────────────────────
const db = new DatabaseSync(path.join(ROOT, cfg.dataFile || 'data.db'));
db.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE IF NOT EXISTS devices (
    id         TEXT PRIMARY KEY,
    name       TEXT NOT NULL DEFAULT '',
    last_seen  INTEGER NOT NULL DEFAULT 0,
    created_at INTEGER NOT NULL,
    deleted_at INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS records (
    rid        TEXT NOT NULL,
    device_id  TEXT NOT NULL,
    name       TEXT NOT NULL DEFAULT '',
    phone      TEXT NOT NULL DEFAULT '',
    status     TEXT NOT NULL DEFAULT '',
    dur        INTEGER NOT NULL DEFAULT 0,
    ts         INTEGER NOT NULL,
    PRIMARY KEY (device_id, rid)
  );
  CREATE INDEX IF NOT EXISTS idx_records_ts ON records(ts);
  CREATE INDEX IF NOT EXISTS idx_records_dev_ts ON records(device_id, ts);
`);
// 旧库补列：deleted_at=0 正常，>0 为已删除（软删除，保留记录，新数据上报后自动恢复）
if (!db.prepare('PRAGMA table_info(devices)').all().some((c) => c.name === 'deleted_at')) {
  db.exec('ALTER TABLE devices ADD COLUMN deleted_at INTEGER NOT NULL DEFAULT 0');
}

// ── 小工具 ──────────────────────────────────────────────────
const pad2 = (n) => (n < 10 ? '0' + n : '' + n);
const ymd = (d) => d.getFullYear() + '-' + pad2(d.getMonth() + 1) + '-' + pad2(d.getDate());
const str = (v, max) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, '').trim().slice(0, max || 64);

// ── 每日自动备份（SQLite VACUUM INTO 在线一致快照，保留最近 7 份）─────
const BACKUP_DIR = path.join(ROOT, 'backups');
const BACKUP_KEEP = 7;
function backupToday() {
  try {
    const dst = path.join(BACKUP_DIR, 'hub-' + ymd(new Date()) + '.db');
    if (fs.existsSync(dst)) return;
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const tmp = dst + '.tmp';
    try { fs.rmSync(tmp, { force: true }); } catch (_) {}
    db.exec("VACUUM INTO '" + tmp.replace(/'/g, "''") + "'");
    fs.renameSync(tmp, dst);
    const files = fs.readdirSync(BACKUP_DIR).filter((f) => /^hub-\d{8}\.db$/.test(f)).sort();
    while (files.length > BACKUP_KEEP) {
      const old = files.shift();
      try { fs.unlinkSync(path.join(BACKUP_DIR, old)); } catch (_) {}
    }
    log('自动备份完成：backups/' + path.basename(dst));
  } catch (e) {
    logErr('自动备份失败：' + e.message);
  }
}
// 会话/限流表过期清理（每小时一次）
function sweepMaps() {
  const now = Date.now();
  for (const [k, exp] of sessions) { if (exp < now) sessions.delete(k); }
  for (const [k, v] of loginFails) { if (!v || (v.until && v.until < now - 600000) || (!v.until && now - (v.at || 0) > 600000)) loginFails.delete(k); }
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Connection': 'close',
  });
  res.end(body);
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > (limit || 2 * 1024 * 1024)) {
        reject(new Error('请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (e) {
        reject(new Error('内容不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function parseCookies(req) {
  const out = {};
  String(req.headers.cookie || '').split(';').forEach((p) => {
    const i = p.indexOf('=');
    if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim());
  });
  return out;
}

function lanIPs() {
  const list = [];
  const ifs = os.networkInterfaces();
  for (const k of Object.keys(ifs)) {
    for (const a of ifs[k] || []) {
      if (a.family === 'IPv4' && !a.internal) list.push(a.address);
    }
  }
  return list;
}

// ── 登录会话（内存） ─────────────────────────────────────────
const SESSION_TTL = 12 * 3600 * 1000;
const sessions = new Map();       // token -> expireAt
const loginFails = new Map();     // ip -> { n, until }

function getSession(req) {
  const token = parseCookies(req).qd_hub || '';
  if (!token) return null;
  const exp = sessions.get(token);
  if (!exp) return null;
  if (exp < Date.now()) { sessions.delete(token); return null; }
  return token;
}

// ── 日期范围 ────────────────────────────────────────────────
function parseDay(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const d = new Date(+m[1], +m[2] - 1, +m[3], 0, 0, 0, 0);
  if (isNaN(d.getTime())) return null;
  return d;
}

function resolveRange(fromQ, toQ) {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  let to = parseDay(toQ) || today;
  let from = parseDay(fromQ) || to;
  if (from > to) { const t = from; from = to; to = t; }
  // 最多 92 天，防止一次画几千根柱子
  const minFrom = new Date(to.getTime() - 91 * 86400000);
  if (from < minFrom) from = minFrom;
  const end = new Date(to.getTime() + 86400000);
  return {
    from: ymd(from),
    to: ymd(to),
    fromTs: from.getTime(),
    toTs: end.getTime(),
  };
}

// ── 设备名展示 ──────────────────────────────────────────────
// 同名设备用设备 ID 末段 4 位区分（只影响显示，不改库里名字）；删除后剩余设备自动恢复不带后缀
function shortDevId(id) {
  const s = String(id || '');
  const tail = s.split('-').pop() || s;
  return (tail.length > 4 ? tail.slice(-4) : tail).toUpperCase();
}
function deviceLabelMap() {
  const rows = db.prepare('SELECT id, name FROM devices WHERE deleted_at = 0').all();
  const cnt = {};
  rows.forEach((r) => { const n = r.name || '未命名设备'; cnt[n] = (cnt[n] || 0) + 1; });
  const map = {};
  rows.forEach((r) => {
    const n = r.name || '未命名设备';
    map[r.id] = cnt[n] > 1 ? n + ' (' + shortDevId(r.id) + ')' : n;
  });
  return map;
}
const ACTIVE_DEV = 'r.device_id IN (SELECT id FROM devices WHERE deleted_at = 0)';

// ── 统计查询 ────────────────────────────────────────────────
function queryOverview(params) {
  const rg = resolveRange(params.get('from'), params.get('to'));
  const dev = str(params.get('device'), 64);
  const where = ['r.ts >= ?', 'r.ts < ?', ACTIVE_DEV];
  const args = [rg.fromTs, rg.toTs];
  if (dev) { where.push('r.device_id = ?'); args.push(dev); }
  const w = where.join(' AND ');

  const t = db.prepare(
    `SELECT COUNT(*) AS calls,
            COALESCE(SUM(CASE WHEN r.status='connected' THEN 1 ELSE 0 END),0) AS connected,
            COALESCE(SUM(CASE WHEN r.status<>'connected' THEN 1 ELSE 0 END),0) AS noanswer,
            COALESCE(SUM(r.dur),0) AS totalDur,
            COALESCE(SUM(CASE WHEN r.status='connected' THEN r.dur ELSE 0 END),0) AS connDur
       FROM records r WHERE ${w}`
  ).get(...args);

  const calls = Number(t.calls) || 0;
  const connected = Number(t.connected) || 0;
  const noanswer = Number(t.noanswer) || 0;
  const connDur = Number(t.connDur) || 0;

  // 各设备汇总（按日期范围，不受 device 筛选影响，方便横向对比）
  const devRows = db.prepare(
    `SELECT r.device_id AS id,
            COUNT(*) AS calls,
            COALESCE(SUM(CASE WHEN r.status='connected' THEN 1 ELSE 0 END),0) AS connected,
            COALESCE(SUM(CASE WHEN r.status<>'connected' THEN 1 ELSE 0 END),0) AS noanswer,
            COALESCE(SUM(CASE WHEN r.status='connected' THEN r.dur ELSE 0 END),0) AS connDur,
            COALESCE(SUM(r.dur),0) AS totalDur
       FROM records r WHERE r.ts >= ? AND r.ts < ? AND ${ACTIVE_DEV} GROUP BY r.device_id`
  ).all(rg.fromTs, rg.toTs);
  const devMap = {};
  devRows.forEach((d) => { devMap[d.id] = d; });

  const today = new Date(); today.setHours(0, 0, 0, 0);
  const todayEnd = new Date(today.getTime() + 86400000);
  const todayRows = db.prepare(
    `SELECT r.device_id AS id, COUNT(*) AS calls FROM records r WHERE r.ts >= ? AND r.ts < ? AND ${ACTIVE_DEV} GROUP BY r.device_id`
  ).all(today.getTime(), todayEnd.getTime());
  const todayMap = {};
  todayRows.forEach((d) => { todayMap[d.id] = Number(d.calls) || 0; });

  const allDevs = db.prepare('SELECT id, name, last_seen, created_at FROM devices WHERE deleted_at = 0 ORDER BY last_seen DESC').all();
  const devLabels = deviceLabelMap();
  const now = Date.now();
  const devices = allDevs.map((d) => {
    const s = devMap[d.id] || {};
    const dc = Number(s.calls) || 0;
    const dn = Number(s.connected) || 0;
    const dm = Number(s.noanswer) || 0;
    const dd = Number(s.connDur) || 0;
    return {
      id: d.id,
      name: d.name || '未命名设备',
      label: devLabels[d.id] || d.name || '未命名设备',
      online: now - Number(d.last_seen) < 150000,
      lastSeen: Number(d.last_seen) || 0,
      createdAt: Number(d.created_at) || 0,
      calls: dc,
      connected: dn,
      noanswer: dm,
      rate: dc ? Math.round((dn / dc) * 1000) / 10 : 0,
      totalDur: Number(s.totalDur) || 0,
      avgDur: dn ? Math.round(dd / dn) : 0,
      todayCalls: todayMap[d.id] || 0,
    };
  });

  // 设备按名称稳定排序（中文按拼音首字母，英文/数字按自然顺序），避免刷新时随心跳在线时间乱跳
  const nameCollator = new Intl.Collator('zh-Hans-CN', { numeric: true, sensitivity: 'base' });
  devices.sort((a, b) => nameCollator.compare(a.name, b.name) || String(a.id).localeCompare(String(b.id)));

  // 每日趋势
  const dailyRows = db.prepare(
    `SELECT date(r.ts/1000, 'unixepoch', 'localtime') AS day,
            COUNT(*) AS calls,
            COALESCE(SUM(CASE WHEN r.status='connected' THEN 1 ELSE 0 END),0) AS connected,
            COALESCE(SUM(CASE WHEN r.status<>'connected' THEN 1 ELSE 0 END),0) AS noanswer,
            COALESCE(SUM(CASE WHEN r.status='connected' THEN r.dur ELSE 0 END),0) AS connDur
       FROM records r WHERE ${w} GROUP BY day ORDER BY day`
  ).all(...args);
  const dailyMap = {};
  dailyRows.forEach((d) => { dailyMap[d.day] = d; });
  const daily = [];
  const fromD = parseDay(rg.from);
  const toD = parseDay(rg.to);
  for (let d = new Date(fromD); d <= toD; d.setDate(d.getDate() + 1)) {
    const key = ymd(d);
    const v = dailyMap[key] || {};
    daily.push({
      day: key,
      calls: Number(v.calls) || 0,
      connected: Number(v.connected) || 0,
      noanswer: Number(v.noanswer) || 0,
    });
  }

  // 状态分布
  const statusRows = db.prepare(`SELECT r.status AS status, COUNT(*) AS n FROM records r WHERE ${w} GROUP BY r.status`).all(...args);
  const statusCounts = {};
  statusRows.forEach((s) => { statusCounts[s.status] = Number(s.n) || 0; });

  return {
    ok: true,
    from: rg.from,
    to: rg.to,
    totals: {
      calls,
      connected,
      noanswer,
      rate: calls ? Math.round((connected / calls) * 1000) / 10 : 0,
      totalDur: Number(t.totalDur) || 0,
      avgDur: connected ? Math.round(connDur / connected) : 0,
    },
    devices,
    daily,
    statusCounts,
  };
}

function queryRecords(params) {
  const rg = resolveRange(params.get('from'), params.get('to'));
  const dev = str(params.get('device'), 64);
  const status = str(params.get('status'), 20);
  const q = str(params.get('q'), 40);
  const page = Math.max(1, parseInt(params.get('page'), 10) || 1);
  const size = Math.min(100, Math.max(1, parseInt(params.get('size'), 10) || 20));

  const where = ['r.ts >= ?', 'r.ts < ?', ACTIVE_DEV];
  const args = [rg.fromTs, rg.toTs];
  if (dev) { where.push('r.device_id = ?'); args.push(dev); }
  if (status) { where.push('r.status = ?'); args.push(status); }
  if (q) { where.push('(r.name LIKE ? OR r.phone LIKE ?)'); args.push('%' + q + '%', '%' + q + '%'); }
  const w = where.join(' AND ');

  const total = Number(db.prepare(`SELECT COUNT(*) AS n FROM records r WHERE ${w}`).get(...args).n) || 0;
  const rows = db.prepare(
    `SELECT r.rid, r.device_id AS deviceId, COALESCE(d.name,'未命名设备') AS deviceName,
            r.name, r.phone, r.status, r.dur, r.ts,
            date(r.ts/1000, 'unixepoch', 'localtime') AS day,
            strftime('%H:%M', r.ts/1000, 'unixepoch', 'localtime') AS time
       FROM records r LEFT JOIN devices d ON d.id = r.device_id
      WHERE ${w} ORDER BY r.ts DESC, r.rid DESC LIMIT ? OFFSET ?`
  ).all(...args, size, (page - 1) * size);

  const labels = deviceLabelMap();
  rows.forEach((r) => { r.deviceLabel = labels[r.deviceId] || r.deviceName; });
  return { ok: true, total, page, size, from: rg.from, to: rg.to, rows };
}

function exportCsv(params) {
  const rg = resolveRange(params.get('from'), params.get('to'));
  const dev = str(params.get('device'), 64);
  const where = ['r.ts >= ?', 'r.ts < ?', ACTIVE_DEV];
  const args = [rg.fromTs, rg.toTs];
  if (dev) { where.push('r.device_id = ?'); args.push(dev); }
  const rows = db.prepare(
    `SELECT r.device_id AS deviceId, COALESCE(d.name,'未命名设备') AS deviceName, r.name, r.phone, r.status, r.dur,
            date(r.ts/1000, 'unixepoch', 'localtime') AS day,
            strftime('%H:%M', r.ts/1000, 'unixepoch', 'localtime') AS time
       FROM records r LEFT JOIN devices d ON d.id = r.device_id
      WHERE ${where.join(' AND ')} ORDER BY r.ts DESC LIMIT 50000`
  ).all(...args);

  const label = { connected: '已接通', noanswer: '未接' };
  const esc = (v) => {
    const s = String(v == null ? '' : v);
    return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const labels = deviceLabelMap();
  const lines = [['设备', '姓名', '电话', '结果', '时长(秒)', '日期', '时间'].join(',')];
  rows.forEach((r) => {
    lines.push([
      esc(labels[r.deviceId] || r.deviceName), esc(r.name), esc(r.phone),
      esc(label[r.status] || r.status), Number(r.dur) || 0,
      esc(r.day), esc(r.time),
    ].join(','));
  });
  return '\ufeff' + lines.join('\r\n') + '\r\n';
}

// ── 路由 ────────────────────────────────────────────────────
async function handleApi(req, res, u) {
  const p = u.pathname;

  // 设备端：探活
  if (p === '/api/ping' && req.method === 'GET') {
    return sendJson(res, 200, { ok: true, app: 'quickdial-hub', time: Date.now() });
  }

  // 设备端：上报通话记录（幂等，按 device_id + rid 去重）
  if (p === '/api/report' && req.method === 'POST') {
    let b;
    try { b = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, msg: e.message }); }
    const deviceId = str(b.deviceId, 64);
    const deviceName = str(b.deviceName, 64) || '未命名设备';
    if (!deviceId) return sendJson(res, 400, { ok: false, msg: '缺少 deviceId' });
    const list = Array.isArray(b.records) ? b.records.slice(0, 500) : [];
    const now = Date.now();

    const upDev = db.prepare(
      `INSERT INTO devices(id, name, last_seen, created_at, deleted_at) VALUES(?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen`
    );
    const restoreDev = db.prepare('UPDATE devices SET deleted_at = 0, last_seen = ?, name = ? WHERE id = ?');
    const insRec = db.prepare(
      `INSERT OR IGNORE INTO records(rid, device_id, name, phone, status, dur, ts)
       VALUES(?, ?, ?, ?, ?, ?, ?)`
    );
    const accepted = [];
    let dup = 0;
    db.exec('BEGIN');
    try {
      upDev.run(deviceId, deviceName, now, now);
      for (const r of list) {
        const rid = str(r && r.rid, 100);
        if (!rid) continue;
        const ts = Number(r.ts);
        const dur = Math.max(0, Math.min(86400, parseInt(r.dur, 10) || 0));
        const info = insRec.run(
          rid, deviceId, str(r.name, 64), str(r.phone, 32),
          str(r.status, 16), dur, ts > 100000000000 ? ts : now
        );
        accepted.push(rid);
        if (info.changes === 0) dup++;
      }
      // 有真正的新记录才自动恢复此前被删除的设备（纯重复补传/心跳不恢复），历史记录按 device_id 原样接回
      if (accepted.length > dup) restoreDev.run(now, deviceName, deviceId);
      db.exec('COMMIT');
    } catch (e) {
      db.exec('ROLLBACK');
      return sendJson(res, 500, { ok: false, msg: '写入失败：' + e.message });
    }
    if (accepted.length) log('上报 ' + deviceName + '：' + accepted.length + ' 条（新增 ' + (accepted.length - dup) + '，重复 ' + dup + '）');
    return sendJson(res, 200, { ok: true, accepted, dup, serverTime: now });
  }

  // 设备端：心跳（更新在线状态）
  if (p === '/api/heartbeat' && req.method === 'POST') {
    let b;
    try { b = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, msg: e.message }); }
    const deviceId = str(b.deviceId, 64);
    if (!deviceId) return sendJson(res, 400, { ok: false, msg: '缺少 deviceId' });
    const deviceName = str(b.deviceName, 64) || '未命名设备';
    const now = Date.now();
    // 已删除设备的心跳只更新最后上报时间，不恢复显示（需有新通话记录才恢复）
    db.prepare(
      `INSERT INTO devices(id, name, last_seen, created_at, deleted_at) VALUES(?, ?, ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET name = excluded.name, last_seen = excluded.last_seen`
    ).run(deviceId, deviceName, now, now);
    return sendJson(res, 200, { ok: true, serverTime: now });
  }

  // 登录
  if (p === '/api/login' && req.method === 'POST') {
    const ip = (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
    const f = loginFails.get(ip);
    if (f && f.until > Date.now()) {
      return sendJson(res, 429, { ok: false, msg: '密码错误次数过多，请 1 分钟后再试' });
    }
    let b;
    try { b = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, msg: e.message }); }
    if (String(b.password || '') !== String(cfg.password)) {
      const n = (f && f.until <= Date.now() ? 0 : (f ? f.n : 0)) + 1;
      loginFails.set(ip, { n, at: Date.now(), until: n >= 10 ? Date.now() + 60000 : 0 });
      return sendJson(res, 401, { ok: false, msg: '密码不对' });
    }
    loginFails.delete(ip);
    const token = crypto.randomBytes(18).toString('hex');
    sessions.set(token, Date.now() + SESSION_TTL);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Set-Cookie': 'qd_hub=' + token + '; HttpOnly; SameSite=Lax; Path=/; Max-Age=43200',
      'Connection': 'close',
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  if (p === '/api/logout' && req.method === 'POST') {
    const token = parseCookies(req).qd_hub || '';
    if (token) sessions.delete(token);
    res.writeHead(200, {
      'Content-Type': 'application/json; charset=utf-8',
      'Set-Cookie': 'qd_hub=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0',
      'Connection': 'close',
    });
    return res.end(JSON.stringify({ ok: true }));
  }

  // 删除设备（软删除：隐藏设备及其记录，记录保留；该设备之后有新通话上报会自动恢复并接回原记录）
  if (p === '/api/device/delete' && req.method === 'POST') {
    if (!getSession(req)) return sendJson(res, 401, { ok: false, msg: '未登录' });
    let b;
    try { b = await readBody(req); } catch (e) { return sendJson(res, 400, { ok: false, msg: e.message }); }
    const id = str(b.id, 64);
    if (!id) return sendJson(res, 400, { ok: false, msg: '缺少设备 id' });
    const row = db.prepare('SELECT name FROM devices WHERE id = ? AND deleted_at = 0').get(id);
    if (!row) return sendJson(res, 404, { ok: false, msg: '设备不存在或已删除' });
    db.prepare('UPDATE devices SET deleted_at = ? WHERE id = ?').run(Date.now(), id);
    log('删除设备：' + (row.name || '未命名设备') + '（id=' + id + '）；记录保留，有新上报会自动恢复');
    return sendJson(res, 200, { ok: true, id });
  }

  // 以下都要登录
  const needAuth = ['/api/overview', '/api/records', '/api/export'];
  if (needAuth.includes(p)) {
    if (!getSession(req)) return sendJson(res, 401, { ok: false, msg: '未登录' });
    if (req.method !== 'GET') return sendJson(res, 405, { ok: false, msg: '不支持的请求方法' });

    if (p === '/api/overview') return sendJson(res, 200, queryOverview(u.searchParams));
    if (p === '/api/records') return sendJson(res, 200, queryRecords(u.searchParams));
    if (p === '/api/export') {
      const csv = exportCsv(u.searchParams);
      res.writeHead(200, {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': 'attachment; filename="call-records.csv"',
        'Cache-Control': 'no-store',
        'Connection': 'close',
      });
      return res.end(csv);
    }
  }

  return sendJson(res, 404, { ok: false, msg: '接口不存在' });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');

  if (u.pathname.startsWith('/api/')) {
    handleApi(req, res, u).catch((e) => {
      logErr('API 出错：' + (e && e.stack || e));
      if (!res.headersSent) sendJson(res, 500, { ok: false, msg: '服务器内部错误' });
    });
    return;
  }

  if (req.method === 'GET' && (u.pathname === '/' || u.pathname === '/index.html')) {
    const serve = (buf) => {
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'close',
      });
      res.end(buf);
    };
    fs.readFile(PUBLIC_FILE, (err, buf) => {
      if (!err) return serve(buf);
      try {
        if (SEA && typeof SEA.getAsset === 'function') {
          return serve(Buffer.from(SEA.getAsset('public/index.html')));
        }
      } catch (_) {}
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('后台页面文件缺失：public/index.html');
    });
    return;
  }

  if (u.pathname === '/favicon.ico') {
    res.writeHead(204);
    res.end();
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('not found');
});

server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') {
    logErr('端口 ' + cfg.port + ' 已被占用。关掉占用它的程序，或在 config.json 里换一个 port。');
  } else {
    logErr('启动失败：' + e.message);
  }
  process.exit(1);
});

server.listen(cfg.port, '0.0.0.0', () => {
  const ips = lanIPs();
  log('════ 快捷拨号 · 通话后台已启动 ════');
  log('本机地址：http://127.0.0.1:' + cfg.port + (ips.length ? '；局域网：' + ips.map((ip) => 'http://' + ip + ':' + cfg.port).join(' ') : ''));
  log('登录密码：见 config.json；设备上报：无需令牌');
  log('数据文件：' + path.join(ROOT, cfg.dataFile || 'data.db') + '；备份目录：' + BACKUP_DIR);
  backupToday();
  setInterval(backupToday, 60 * 60 * 1000);
  setInterval(sweepMaps, 60 * 60 * 1000);
});
