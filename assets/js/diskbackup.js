// When the site is started by the offline launcher (server.py), mirror the complete
// backup to a JSON file in the offline package and restore it if browser storage is empty.

import { attempts, exportAll, importAll, wordbook, wordbookTouched } from './store.js';
import { IS_DEMO } from './demo.js';

let available = false;
let timer = null;
let syncing = false;
let pending = false;
let unloading = false;
let obsidianTimer = null;

function isLocalHost() {
  return location.hostname === '127.0.0.1' || location.hostname === 'localhost';
}

/** Do not overwrite a non-empty disk backup with an empty browser state. */
function backupPayload() {
  const data = exportAll();
  return Array.isArray(data.attempts) && data.attempts.length ? data : null;
}

async function checkAvailability() {
  if (!isLocalHost()) return false;
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    return res.ok;
  } catch {
    return false;
  }
}

async function restoreFromDisk() {
  if (attempts.list().length) return false;
  try {
    const res = await fetch('/api/backup', { cache: 'no-store' });
    if (!res.ok) return false;
    const data = await res.json();
    if (!data || !Array.isArray(data.attempts)) return false;
    importAll(data);
    return true;
  } catch {
    return false;
  }
}

/** 这台浏览器从没碰过生词本时，从磁盘备份里补回来。 */
async function restoreWordbook() {
  if (wordbook.list().length || wordbookTouched()) return;
  try {
    const res = await fetch('/api/backup', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && Array.isArray(data.wordbook) && data.wordbook.length) {
      importAll({ attempts: [], wordbook: data.wordbook });
    }
  } catch {
    /* 生词本仍可用，只是这次没恢复出来 */
  }
}

async function postOnce() {
  if (!available) return;
  if (syncing) {
    pending = true;
    return;
  }
  const data = backupPayload();
  if (!data) return;
  syncing = true;
  try {
    const res = await fetch('/api/backup', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data),
    });
    if (!res.ok) throw new Error(`backup HTTP ${res.status}`);
    scheduleObsidian();
  } catch {
    // Keep the page working if the local API is temporarily unavailable.
  } finally {
    syncing = false;
    if (pending) {
      pending = false;
      schedule(250);
    }
  }
}

async function syncObsidian() {
  if (!available) return;
  try {
    const res = await fetch('/api/obsidian-sync', { method: 'POST' });
    window.dispatchEvent(new CustomEvent(res.ok ? 'kyen:synced' : 'kyen:sync-failed'));
  } catch {
    window.dispatchEvent(new CustomEvent('kyen:sync-failed'));
  }
}

function scheduleObsidian(delay = 2500) {
  if (!available) return;
  clearTimeout(obsidianTimer);
  obsidianTimer = setTimeout(() => {
    void syncObsidian();
  }, delay);
}

function schedule(delay = 900) {
  if (!available) return;
  clearTimeout(timer);
  timer = setTimeout(() => {
    void postOnce();
  }, delay);
}

function beacon() {
  if (!available || !navigator.sendBeacon) return;
  const data = backupPayload();
  if (!data) return;
  try {
    navigator.sendBeacon('/api/backup', new Blob([JSON.stringify(data)], { type: 'application/json' }));
  } catch {
    /* the next save will retry */
  }
}

function onChange() {
  if (unloading) beacon();
  else schedule();
}

export async function initDiskBackup() {
  if (IS_DEMO) return false; // 试用版只读：既不恢复也不写回本机备份
  available = await checkAvailability();
  if (!available) return false;
  const restored = await restoreFromDisk();
  if (available) await restoreWordbook();
  window.addEventListener('kyen:change', onChange);
  window.addEventListener('pagehide', () => {
    unloading = true;
    beacon();
  });
  window.addEventListener('beforeunload', () => {
    unloading = true;
    beacon();
  });
  window.addEventListener('pageshow', () => {
    unloading = false;
  });
  if (restored || attempts.list().length) {
    schedule(0);
    scheduleObsidian(1500);
  }
  return restored;
}
