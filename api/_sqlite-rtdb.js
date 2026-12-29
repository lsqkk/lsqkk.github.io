// Drop-in subset of Firebase Admin RTDB backed by Node 22 built-in SQLite (WAL mode).
// Stores each top-level key as its own JSON row for fast partial writes & atomic transactions.
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const PUSH_CHARS = '-0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ_abcdefghijklmnopqrstuvwxyz';
let lastPushTime = 0;
const lastRandChars = [];

function generatePushId() {
  let now = Date.now();
  const duplicateTime = now === lastPushTime;
  lastPushTime = now;
  const timeStampChars = new Array(8);
  for (let i = 7; i >= 0; i -= 1) {
    timeStampChars[i] = PUSH_CHARS.charAt(now % 64);
    now = Math.floor(now / 64);
  }
  let id = timeStampChars.join('');
  if (!duplicateTime) {
    for (let i = 0; i < 12; i += 1) {
      lastRandChars[i] = Math.floor(Math.random() * 64);
    }
  } else {
    for (let i = 11; i >= 0; i -= 1) {
      if (lastRandChars[i] !== 63) {
        lastRandChars[i] += 1;
        break;
      }
      lastRandChars[i] = 0;
    }
  }
  for (let i = 0; i < 12; i += 1) {
    id += PUSH_CHARS.charAt(lastRandChars[i]);
  }
  return id;
}

function splitPath(path) {
  return String(path || '').split('/').filter(Boolean);
}

function cloneValue(value) {
  if (value === undefined || value === null) return null;
  return JSON.parse(JSON.stringify(value));
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getAt(rootObj, segments) {
  let curr = rootObj;
  for (const seg of segments) {
    if (curr === null || curr === undefined || typeof curr !== 'object') return undefined;
    curr = curr[seg];
  }
  return curr;
}

function setAt(rootObj, segments, value) {
  if (segments.length === 0) return value === undefined ? null : value;
  const base = isPlainObject(rootObj) || Array.isArray(rootObj) ? rootObj : {};
  let curr = base;
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (value === null || value === undefined) {
      if (!curr[seg] || typeof curr[seg] !== 'object') return base;
    } else if (!curr[seg] || typeof curr[seg] !== 'object') {
      curr[seg] = {};
    }
    curr = curr[seg];
  }
  const leaf = segments[segments.length - 1];
  if (value === null || value === undefined) {
    if (isPlainObject(curr)) {
      delete curr[leaf];
      // Clean empty intermediate objects upwards
      pruneEmpty(base, segments.slice(0, -1));
    } else if (Array.isArray(curr)) {
      delete curr[leaf];
    }
  } else {
    curr[leaf] = value;
  }
  return isPlainObject(base) && Object.keys(base).length === 0 ? null : base;
}

function pruneEmpty(rootObj, segments) {
  for (let len = segments.length; len >= 1; len -= 1) {
    const parent = len === 1 ? rootObj : getAt(rootObj, segments.slice(0, len - 1));
    const key = segments[len - 1];
    if (parent && isPlainObject(parent[key]) && Object.keys(parent[key]).length === 0) {
      delete parent[key];
    } else {
      break;
    }
  }
}

// Firebase RTDB comparison order: null < boolean < number < string < object
function typeRank(v) {
  if (v === null || v === undefined) return 0;
  if (typeof v === 'boolean') return 1;
  if (typeof v === 'number') return 2;
  if (typeof v === 'string') return 3;
  return 4;
}

function compareValues(a, b) {
  const ra = typeRank(a);
  const rb = typeRank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 0 || ra === 4) return 0;
  if (ra === 1) return Number(a) - Number(b);
  if (ra === 2) return a < b ? -1 : a > b ? 1 : 0;
  return a < b ? -1 : a > b ? 1 : 0;
}

function compareKeys(a, b) {
  const na = /^-?\d+$/.test(a) ? Number(a) : NaN;
  const nb = /^-?\d+$/.test(b) ? Number(b) : NaN;
  if (Number.isSafeInteger(na) && Number.isSafeInteger(nb)) {
    if (na !== nb) return na - nb;
  } else if (Number.isSafeInteger(na)) {
    return -1;
  } else if (Number.isSafeInteger(nb)) {
    return 1;
  }
  return a < b ? -1 : a > b ? 1 : 0;
}

function coerceBound(bound, sampleType) {
  if (bound === undefined) return bound;
  if (sampleType === 'number' && typeof bound === 'string' && bound !== '' && !Number.isNaN(Number(bound))) {
    return Number(bound);
  }
  if (sampleType === 'boolean' && typeof bound === 'string') {
    if (bound === 'true') return true;
    if (bound === 'false') return false;
  }
  return bound;
}

class Snapshot {
  constructor(value, key = null, orderedKeys = null) {
    this._value = value === undefined ? null : value;
    this.key = key;
    this._orderedKeys = orderedKeys;
  }
  exists() {
    return this._value !== null && this._value !== undefined;
  }
  val() {
    return cloneValue(this._value);
  }
  child(subPath) {
    const segs = splitPath(subPath);
    if (!segs.length) return this;
    const val = getAt(this._value, segs);
    return new Snapshot(val === undefined ? null : val, segs[segs.length - 1]);
  }
  _keys() {
    if (!this._value || typeof this._value !== 'object') return [];
    if (this._orderedKeys) return this._orderedKeys;
    return Object.keys(this._value).sort(compareKeys);
  }
  numChildren() {
    if (!this._value || typeof this._value !== 'object') return 0;
    return this._keys().length;
  }
  forEach(cb) {
    if (!this._value || typeof this._value !== 'object') return false;
    for (const k of this._keys()) {
      if (cb(new Snapshot(this._value[k], k)) === true) return true;
    }
    return false;
  }
}

class SqliteDatabase {
  constructor(filePath) {
    mkdirSync(dirname(filePath), { recursive: true });
    this.sqlite = new DatabaseSync(filePath);
    this.sqlite.exec('PRAGMA journal_mode = WAL;');
    this.sqlite.exec('PRAGMA synchronous = NORMAL;');
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS rtdb_nodes (
        root TEXT PRIMARY KEY,
        value TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );
    `);
    this._selectAll = this.sqlite.prepare('SELECT root, value FROM rtdb_nodes');
    this._selectOne = this.sqlite.prepare('SELECT value FROM rtdb_nodes WHERE root = ?');
    this._upsert = this.sqlite.prepare(`
      INSERT INTO rtdb_nodes (root, value, updated_at)
      VALUES (?, ?, ?)
      ON CONFLICT(root) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `);
    this._delete = this.sqlite.prepare('DELETE FROM rtdb_nodes WHERE root = ?');
    this._cache = new Map();
    for (const row of this._selectAll.all()) {
      try {
        this._cache.set(row.root, JSON.parse(row.value));
      } catch {
        this._cache.set(row.root, null);
      }
    }
  }

  _persistRoot(rootKey, value) {
    if (value === null || value === undefined || (isPlainObject(value) && Object.keys(value).length === 0)) {
      this._cache.delete(rootKey);
      this._delete.run(rootKey);
    } else {
      const serialized = JSON.stringify(value);
      this._cache.set(rootKey, JSON.parse(serialized));
      this._upsert.run(rootKey, serialized, Date.now());
    }
  }

  _readPath(segments) {
    if (segments.length === 0) {
      if (this._cache.size === 0) return null;
      const all = {};
      for (const [k, v] of this._cache.entries()) all[k] = v;
      return all;
    }
    const rootVal = this._cache.get(segments[0]);
    if (rootVal === undefined) return null;
    if (segments.length === 1) return rootVal;
    const val = getAt(rootVal, segments.slice(1));
    return val === undefined ? null : val;
  }

  _writePath(segments, rawValue) {
    const value = cloneValue(rawValue);
    if (segments.length === 0) {
      this.sqlite.exec('BEGIN IMMEDIATE');
      try {
        this._cache.clear();
        this.sqlite.exec('DELETE FROM rtdb_nodes');
        if (isPlainObject(value)) {
          for (const [k, v] of Object.entries(value)) {
            this._persistRoot(k, v);
          }
        }
        this.sqlite.exec('COMMIT');
      } catch (err) {
        this.sqlite.exec('ROLLBACK');
        throw err;
      }
      return;
    }
    const rootKey = segments[0];
    if (segments.length === 1) {
      this._persistRoot(rootKey, value);
      return;
    }
    const existing = this._cache.has(rootKey) ? cloneValue(this._cache.get(rootKey)) : {};
    const next = setAt(existing, segments.slice(1), value);
    this._persistRoot(rootKey, next);
  }

  _updatePaths(baseSegments, updates) {
    if (!isPlainObject(updates)) return;
    const touched = new Map();
    for (const [relPath, rawVal] of Object.entries(updates)) {
      const fullSegs = [...baseSegments, ...splitPath(relPath)];
      if (!fullSegs.length) continue;
      const rootKey = fullSegs[0];
      if (!touched.has(rootKey)) {
        touched.set(rootKey, this._cache.has(rootKey) ? cloneValue(this._cache.get(rootKey)) : null);
      }
      const val = cloneValue(rawVal);
      if (fullSegs.length === 1) {
        touched.set(rootKey, val);
      } else {
        const curr = touched.get(rootKey);
        touched.set(rootKey, setAt(curr === null ? {} : curr, fullSegs.slice(1), val));
      }
    }
    if (!touched.size) return;
    this.sqlite.exec('BEGIN IMMEDIATE');
    try {
      for (const [rootKey, nextVal] of touched.entries()) {
        this._persistRoot(rootKey, nextVal);
      }
      this.sqlite.exec('COMMIT');
    } catch (err) {
      this.sqlite.exec('ROLLBACK');
      throw err;
    }
  }

  ref(path = '') {
    return new Reference(this, splitPath(path));
  }

  close() {
    this.sqlite.close();
  }
}

class Query {
  constructor(db, segments, opts = {}) {
    this.db = db;
    this._segments = segments;
    this._opts = opts;
  }
  get key() {
    return this._segments.length ? this._segments[this._segments.length - 1] : null;
  }
  _with(patch) {
    return new Query(this.db, this._segments, { ...this._opts, ...patch });
  }
  orderByChild(childPath) {
    return this._with({ orderBy: 'child', orderChild: splitPath(childPath) });
  }
  orderByKey() {
    return this._with({ orderBy: 'key', orderChild: null });
  }
  startAt(value) {
    return this._with({ startAt: value });
  }
  endAt(value) {
    return this._with({ endAt: value });
  }
  endBefore(value) {
    return this._with({ endBefore: value });
  }
  equalTo(value) {
    return this._with({ equalTo: value });
  }
  limitToFirst(count) {
    return this._with({ limitToFirst: Number(count) });
  }
  limitToLast(count) {
    return this._with({ limitToLast: Number(count) });
  }
  async once(_event = 'value') {
    const raw = this.db._readPath(this._segments);
    if (raw === null || raw === undefined || typeof raw !== 'object') {
      return new Snapshot(raw === undefined ? null : raw, this.key);
    }
    const opts = this._opts;
    let entries = Object.entries(raw);
    const getSortVal = ([k, v]) => {
      if (opts.orderBy === 'child' && opts.orderChild?.length) {
        return getAt(v, opts.orderChild) ?? null;
      }
      return k;
    };
    if (opts.orderBy === 'child') {
      entries.sort((a, b) => compareValues(getSortVal(a), getSortVal(b)) || compareKeys(a[0], b[0]));
    } else {
      entries.sort((a, b) => compareKeys(a[0], b[0]));
    }

    const sampleType = opts.orderBy === 'child'
      ? typeof entries.map(getSortVal).find((v) => v !== null && v !== undefined)
      : 'string';

    if (opts.equalTo !== undefined) {
      const target = coerceBound(opts.equalTo, sampleType);
      entries = entries.filter((e) => compareValues(getSortVal(e), target) === 0);
    }
    if (opts.startAt !== undefined) {
      const bound = coerceBound(opts.startAt, sampleType);
      entries = entries.filter((e) => compareValues(getSortVal(e), bound) >= 0);
    }
    if (opts.endAt !== undefined) {
      const bound = coerceBound(opts.endAt, sampleType);
      entries = entries.filter((e) => compareValues(getSortVal(e), bound) <= 0);
    }
    if (opts.endBefore !== undefined) {
      const bound = coerceBound(opts.endBefore, sampleType);
      entries = entries.filter((e) => compareValues(getSortVal(e), bound) < 0);
    }
    if (Number.isFinite(opts.limitToFirst) && opts.limitToFirst >= 0) {
      entries = entries.slice(0, opts.limitToFirst);
    }
    if (Number.isFinite(opts.limitToLast) && opts.limitToLast >= 0) {
      entries = opts.limitToLast === 0 ? [] : entries.slice(-opts.limitToLast);
    }

    if (entries.length === 0) {
      return new Snapshot(null, this.key, []);
    }
    const orderedKeys = entries.map(([k]) => k);
    const out = {};
    for (const [k, v] of entries) out[k] = v;
    return new Snapshot(out, this.key, orderedKeys);
  }
}

class Reference extends Query {
  child(subPath) {
    return new Reference(this.db, [...this._segments, ...splitPath(subPath)]);
  }
  async set(value) {
    this.db._writePath(this._segments, value);
  }
  async update(updates) {
    this.db._updatePaths(this._segments, updates);
  }
  async remove() {
    this.db._writePath(this._segments, null);
  }
  push(value) {
    const id = generatePushId();
    const childRef = this.child(id);
    if (arguments.length > 0) {
      const promise = childRef.set(value).then(() => childRef);
      childRef.then = promise.then.bind(promise);
      childRef.catch = promise.catch.bind(promise);
      if (typeof promise.finally === 'function') childRef.finally = promise.finally.bind(promise);
    }
    return childRef;
  }
  async transaction(updater) {
    const current = cloneValue(this.db._readPath(this._segments));
    const next = updater(current);
    if (next === undefined) {
      return { committed: false, snapshot: new Snapshot(current, this.key) };
    }
    this.db._writePath(this._segments, next);
    const saved = cloneValue(this.db._readPath(this._segments));
    return { committed: true, snapshot: new Snapshot(saved, this.key) };
  }
}

let singleton = null;

export function getSqliteDatabase() {
  if (!singleton) {
    const filePath = process.env.QUARK_SQLITE_PATH || '/srv/services/quark-api-proxy/data/rtdb.sqlite';
    singleton = new SqliteDatabase(filePath);
  }
  return singleton;
}

export { SqliteDatabase, Snapshot };
