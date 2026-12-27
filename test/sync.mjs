import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import React from 'react';
import TestRenderer from 'react-test-renderer';

const { act } = React;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

class MemoryStorage {
  constructor() { this.values = new Map(); }
  getItem(key) { return this.values.has(key) ? this.values.get(key) : null; }
  setItem(key, value) { this.values.set(String(key), String(value)); }
  removeItem(key) { this.values.delete(key); }
  clear() { this.values.clear(); }
}

let api = null;
let mod = null;
globalThis.window = {
  localStorage: new MemoryStorage(),
  __ModuleLoader__: { load: (module) => { mod = module; } },
  __PM_WORKBENCH_HOOK__: (value) => { api = value; },
};
vm.runInThisContext(fs.readFileSync(new URL('../client.js', import.meta.url), 'utf8'), { filename: 'client.js' });
mod.factory((id) => {
  if (id === 'react') return React;
  throw new Error(`unexpected client dependency: ${id}`);
});
assert.equal(typeof api.useStore, 'function', 'sync hook test seam');

const STORE_KEY = 'dsh.pm-workbench.v2';
const SYNC_KEY = 'dsh.pm-workbench.hostsync';
const PENDING_KEY = 'dsh.pm-workbench.hostpending';
const BASE_KEY = 'dsh.pm-workbench.hostbase';
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const clone = (value) => structuredClone(value);

const memo = (id, text, patch = {}) => api.normalizeMemo({
  id, text, dueDate: '2026-11-30', done: false, ...patch,
});
const emptyStore = () => ({
  v: 2, memos: [], events: [], projects: [], reports: {},
  tagOptions: ['重要', '项目'], ui: { tab: 'memos', filter: 'all' },
});
const baseStore = () => ({
  ...emptyStore(),
  memos: [memo('m1', '给客户回复', { tags: ['重要'] }), memo('m2', '整理纪要')],
  projects: [api.normalizeProject({
    id: 'p1', name: '发布', tasks: [
      { id: 't1', title: '联调', progress: 40, dueDate: '2026-12-01' },
      { id: 't2', title: '上线', progress: 20, dueDate: '2026-12-03', dependsOn: ['t1'] },
    ],
  })],
});

let server = { rev: 0, updatedAt: null, store: emptyStore() };
let networkOffline = false;
let postDelay = 0;
let inFlightPosts = 0;
let maxInFlightPosts = 0;
let postCount = 0;

function jsonResponse(status, value) {
  return new Response(JSON.stringify(value), { status, headers: { 'content-type': 'application/json' } });
}

globalThis.fetch = async (url, options = {}) => {
  assert.equal(url, '/pm-workbench/data');
  if (networkOffline) throw new TypeError('network offline');
  if (!options.method || options.method === 'GET') {
    return jsonResponse(200, { ok: true, rev: server.rev, updatedAt: server.updatedAt, store: clone(server.store) });
  }
  assert.equal(options.method, 'POST');
  const payload = JSON.parse(options.body);
  inFlightPosts += 1;
  maxInFlightPosts = Math.max(maxInFlightPosts, inFlightPosts);
  postCount += 1;
  try {
    if (postDelay) await delay(postDelay);
    if (payload.baseRev !== server.rev) {
      return jsonResponse(409, {
        ok: false, code: 'conflict', rev: server.rev, updatedAt: server.updatedAt, store: clone(server.store),
      });
    }
    server = { rev: server.rev + 1, updatedAt: new Date().toISOString(), store: clone(payload.store) };
    return jsonResponse(200, { ok: true, rev: server.rev, updatedAt: server.updatedAt });
  } finally {
    inFlightPosts -= 1;
  }
};

function hostUpdate(mutator) {
  const next = clone(server.store);
  mutator(next);
  server = { rev: server.rev + 1, updatedAt: new Date().toISOString(), store: next };
}

async function settle(ms = 20) {
  await act(async () => { await delay(ms); });
}

async function mount() {
  let current = null;
  function Probe() {
    current = api.useStore();
    return null;
  }
  let renderer = null;
  await act(async () => { renderer = TestRenderer.create(React.createElement(Probe)); });
  await settle();
  return {
    get state() { return current[0]; },
    get setStore() { return current[1]; },
    get notice() { return current[3]; },
    async unmount() { await act(async () => { renderer.unmount(); }); },
  };
}

function seed(store, synced = true) {
  window.localStorage.clear();
  window.localStorage.setItem(STORE_KEY, JSON.stringify(store));
  if (synced) window.localStorage.setItem(SYNC_KEY, '1');
}

async function reset(store, synced = true) {
  server = { rev: 0, updatedAt: null, store: clone(store) };
  networkOffline = false;
  postDelay = 0;
  inFlightPosts = 0;
  maxInFlightPosts = 0;
  postCount = 0;
  seed(store, synced);
}

// 1. A local save that loses the baseRev race merges per field and retries.
{
  const base = baseStore();
  await reset(base);
  server.rev = 1;
  const view = await mount();
  assert.equal(view.state.memos.length, 2);
  hostUpdate((store) => {
    store.memos.find((entry) => entry.id === 'm1').dueDate = '2026-12-05';
    store.projects[0].tasks.find((entry) => entry.id === 't1').progress = 70;
  });
  await act(async () => {
    view.setStore((current) => ({
      ...current,
      memos: current.memos.map((entry) => entry.id === 'm1'
        ? { ...entry, text: '给客户回复新版报价', tags: [...entry.tags, '客户'] }
        : entry),
    }));
  });
  await settle(800);
  const syncedMemo = view.state.memos.find((entry) => entry.id === 'm1');
  assert.equal(syncedMemo.text, '给客户回复新版报价');
  assert.equal(syncedMemo.dueDate, '2026-12-05');
  assert.deepEqual(syncedMemo.tags, ['重要', '客户']);
  assert.equal(view.state.projects[0].tasks.find((entry) => entry.id === 't1').progress, 70);
  assert.equal(server.store.memos.find((entry) => entry.id === 'm1').text, '给客户回复新版报价');
  assert.equal(server.store.memos.find((entry) => entry.id === 'm1').dueDate, '2026-12-05');
  assert.equal(view.notice.kind, 'conflict');
  await view.unmount();
}

// 2. Edits made while a slow save is in flight are queued, not overwritten.
{
  const base = baseStore();
  await reset(base);
  server.rev = 1;
  const view = await mount();
  postDelay = 900;
  await act(async () => {
    view.setStore((current) => ({ ...current, memos: current.memos.map((entry) => entry.id === 'm1' ? { ...entry, text: '第一次修改' } : entry) }));
  });
  await settle(420); // first POST is now in flight
  await act(async () => {
    view.setStore((current) => ({ ...current, memos: current.memos.map((entry) => entry.id === 'm1' ? { ...entry, note: '第二次修改' } : entry) }));
  });
  await settle(3000); // first slow save, then the debounced follow-up save
  assert.equal(maxInFlightPosts, 1, 'the hook serializes POSTs instead of racing the same baseRev');
  assert.ok(postCount >= 2);
  const saved = server.store.memos.find((entry) => entry.id === 'm1');
  assert.equal(saved.text, '第一次修改');
  assert.equal(saved.note, '第二次修改');
  assert.equal(view.state.memos.find((entry) => entry.id === 'm1').note, '第二次修改');
  await view.unmount();
}

// 3. An offline edit persists and reloads its base for a three-way merge.
{
  const base = baseStore();
  await reset(base);
  server.rev = 1;
  const view = await mount();
  networkOffline = true;
  await act(async () => {
    view.setStore((current) => ({
      ...current,
      memos: current.memos.map((entry) => entry.id === 'm1' ? { ...entry, note: '离线写完的说明' } : entry),
    }));
  });
  await settle(500);
  assert.equal(window.localStorage.getItem(PENDING_KEY), '1');
  assert.equal(window.localStorage.getItem(SYNC_KEY), null);
  assert.ok(JSON.parse(window.localStorage.getItem(BASE_KEY)).memos.length === 2);
  await view.unmount();

  hostUpdate((store) => {
    store.memos.find((entry) => entry.id === 'm1').dueDate = '2026-12-08';
  });
  networkOffline = false;
  postDelay = 0;
  const reloaded = await mount();
  await settle(600);
  const merged = reloaded.state.memos.find((entry) => entry.id === 'm1');
  assert.equal(merged.note, '离线写完的说明', 'offline local edit survives reload');
  assert.equal(merged.dueDate, '2026-12-08', 'remote edit made while offline also survives');
  assert.equal(server.store.memos.find((entry) => entry.id === 'm1').note, '离线写完的说明');
  assert.equal(window.localStorage.getItem(PENDING_KEY), null);
  await reloaded.unmount();
}

// 4. A project-only local cache is uploaded to an uninitialized Host.
{
  const local = emptyStore();
  local.projects = baseStore().projects;
  await reset(emptyStore(), false);
  window.localStorage.setItem(STORE_KEY, JSON.stringify(local));
  const view = await mount();
  await settle(200);
  assert.equal(server.store.projects.length, 1, 'projects are no longer ignored during first sync');
  assert.equal(server.store.projects[0].name, '发布');
  await view.unmount();
}

console.log('sync tests: ok');
