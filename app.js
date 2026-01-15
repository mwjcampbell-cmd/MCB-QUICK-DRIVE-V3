import { openDB, tx, reqToPromise } from './idb.js';

const DB_NAME = 'mcb-quick-drive';
const DB_VER = 2;

const el = (id) => document.getElementById(id);
const statusText = el('statusText');

const tabs = Array.from(document.querySelectorAll('.tab'));
const tabPages = {
  addresses: el('tab-addresses'),
  history: el('tab-history'),
};

const groupPills = el('groupPills');
const addressesList = el('addressesList');
const historyList = el('historyList');

const addressForm = el('addressForm');
const inpName = el('inpName');
const inpAddress = el('inpAddress');

const dlgEdit = el('dlgEdit');
const editForm = el('editForm');
const editId = el('editId');
const editName = el('editName');
const editAddress = el('editAddress');

const dlgSettings = el('dlgSettings');
const groupsList = el('groupsList');

const dlgAddGroup = el('dlgAddGroup');
const groupForm = el('groupForm');
const newGroupName = el('newGroupName');

const sortAlphaBtn = el('sortAlpha');
const sortLastBtn = el('sortLast');

let db;
let state = {
  activeTab: 'addresses',
  activeGroupId: 'default',
  sortMode: 'alpha', // 'alpha' | 'last'
};

function setStatus(msg) { statusText.textContent = msg; }

// ---------- DB SETUP ----------
async function initDB() {
  db = await openDB(DB_NAME, DB_VER, {
    upgrade(db, oldVersion) {
      if (oldVersion < 1) {
      const groups = db.createObjectStore('groups', { keyPath: 'id' });
      groups.createIndex('byName', 'nameLower', { unique: true });

      const addresses = db.createObjectStore('addresses', { keyPath: 'id' });
      addresses.createIndex('byGroup', 'groupId', { unique: false });
      addresses.createIndex('byName', 'nameLower', { unique: false });
      addresses.createIndex('byLastUsed', 'lastUsed', { unique: false });

      const history = db.createObjectStore('history', { keyPath: 'id' });
      history.createIndex('byTime', 'ts', { unique: false });
          }
    }
  });

  // Ensure default group exists
  const { stores, done } = tx(db, ['groups'], 'readwrite');
  const g = await reqToPromise(stores[0].get('default'));
  if (!g) {
    await reqToPromise(stores[0].put({ id: 'default', name: 'All', nameLower: 'all', createdAt: Date.now(), order: 0 }));
  }
  await done;
}

// ---------- UTIL ----------
function uid(prefix='id') {
  return `${prefix}_${Math.random().toString(16).slice(2)}_${Date.now().toString(16)}`;
}
function fmtDateTime(ts) {
  const d = new Date(ts);
  return d.toLocaleString(undefined, { year:'numeric', month:'short', day:'2-digit', hour:'2-digit', minute:'2-digit' });
}
function esc(s='') {
  return s.replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
}
function setSeg(active) {
  if (active === 'alpha') {
    sortAlphaBtn.classList.add('active'); sortLastBtn.classList.remove('active');
  } else {
    sortLastBtn.classList.add('active'); sortAlphaBtn.classList.remove('active');
  }
}
function setTab(tab) {
  state.activeTab = tab;
  tabs.forEach(t => t.classList.toggle('active', t.dataset.tab === tab));
  tabs.forEach(t => t.setAttribute('aria-selected', (t.dataset.tab === tab) ? 'true' : 'false'));
  Object.entries(tabPages).forEach(([k, page]) => page.classList.toggle('active', k === tab));
}
function isProbablyURL(str) { return /^https?:\/\//i.test(str.trim()); }

// ---------- GEOCODING ----------
async function geocodeAddress(q) {
  // Nominatim usage policy: add "format=jsonv2" + limit=1 + addressdetails=1
  // Note: Some browsers/hosts may block due to CORS or rate limiting.
  const url = new URL('https://nominatim.openstreetmap.org/search');
  url.searchParams.set('q', q);
  url.searchParams.set('format', 'jsonv2');
  url.searchParams.set('addressdetails', '1');
  url.searchParams.set('limit', '1');

  const res = await fetch(url.toString(), {
    headers: {
      // Nominatim asks for a valid UA; browsers manage UA, but we can still provide a referrer-friendly header
      'Accept': 'application/json'
    }
  });

  if (!res.ok) throw new Error(`Geocode failed (${res.status})`);
  const data = await res.json();
  if (!Array.isArray(data) || !data.length) throw new Error('No results');
  const r = data[0];
  return {
    lat: Number(r.lat),
    lon: Number(r.lon),
    display: r.display_name || q,
  };
}

function buildWazeUrl({ lat, lon, addressText }) {
  // Universal link (opens app when the browser allows it)
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return `https://waze.com/ul?ll=${lat},${lon}&navigate=yes&zoom=17`;
  }
  return `https://waze.com/ul?q=${encodeURIComponent(addressText)}&navigate=yes`;
}

function buildWazeDeepLink({ lat, lon, addressText }) {
  // Custom scheme (often opens the native app more reliably from PWAs)
  // - waze://?ll=<lat>,<lon>&navigate=yes
  // - waze://?q=<query>&navigate=yes
  if (Number.isFinite(lat) && Number.isFinite(lon)) {
    return `waze://?ll=${lat},${lon}&navigate=yes&zoom=17`;
  }
  return `waze://?q=${encodeURIComponent(addressText)}&navigate=yes`;
}

async function openWaze({ lat, lon, addressText }) {
  const deep = buildWazeDeepLink({ lat, lon, addressText });
  const universal = buildWazeUrl({ lat, lon, addressText });

  // Try deep link first; if it doesn't open the app, fall back to universal link.
  // We detect "app opened" by the page becoming hidden/pagehide firing.
  let didHide = false;

  const onHide = () => { didHide = true; };
  window.addEventListener('pagehide', onHide, { once: true });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') didHide = true;
  }, { once: true });

  window.location.href = deep;

  setTimeout(() => {
    if (!didHide) window.location.href = universal;
  }, 900);
}

// ---------- CRUD ----------

async function getGroups() {
  const { stores, done } = tx(db, ['groups']);
  const all = await reqToPromise(stores[0].getAll());
  await done;

  let changed = false;

  for (const g of all) {
    if (g.id === 'default') {
      if (typeof g.order !== 'number' || g.order !== 0) { g.order = 0; changed = true; }
      continue;
    }
    if (typeof g.order !== 'number') {
      g.order = (typeof g.createdAt === 'number') ? g.createdAt : Date.now();
      changed = true;
    }
  }

  if (changed) {
    const { stores: s2, done: d2 } = tx(db, ['groups'], 'readwrite');
    for (const g of all) await reqToPromise(s2[0].put(g));
    await d2;
  }

  return all.sort((a, b) => {
    if (a.id === 'default' && b.id !== 'default') return -1;
    if (b.id === 'default' && a.id !== 'default') return 1;
    const ao = (typeof a.order === 'number') ? a.order : 0;
    const bo = (typeof b.order === 'number') ? b.order : 0;
    if (ao !== bo) return ao - bo;
    return (a.nameLower || '').localeCompare(b.nameLower || '');
  });
}

async function getAddressesByGroup(groupId) {
  const { stores, done } = tx(db, ['addresses']);
  const store = stores[0];
  let items;
  if (groupId === 'default') {
    items = await reqToPromise(store.getAll());
  } else {
    const idx = store.index('byGroup');
    items = await reqToPromise(idx.getAll(groupId));
  }
  await done;
  return items;
}

async function putAddress(addr) {
  const { stores, done } = tx(db, ['addresses'], 'readwrite');
  await reqToPromise(stores[0].put(addr));
  await done;
}

async function deleteAddress(id) {
  const { stores, done } = tx(db, ['addresses'], 'readwrite');
  await reqToPromise(stores[0].delete(id));
  await done;
}

async function addHistory(entry) {
  const { stores, done } = tx(db, ['history'], 'readwrite');
  await reqToPromise(stores[0].put(entry));
  await done;
}

async function getHistory(limit=200) {
  const { stores, done } = tx(db, ['history']);
  const idx = stores[0].index('byTime');
  // Get all then slice; for small app it's fine.
  const all = await reqToPromise(idx.getAll());
  await done;
  all.sort((a,b)=>b.ts-a.ts);
  return all.slice(0, limit);
}

async function clearHistory() {
  const { stores, done } = tx(db, ['history'], 'readwrite');
  await reqToPromise(stores[0].clear());
  await done;
}

async function addGroup(name) {
  const n = name.trim();
  if (!n) throw new Error('Group name required');

  const groups = await getGroups();
  const maxOrder = groups.reduce((m, g) => Math.max(m, (typeof g.order === 'number') ? g.order : 0), 0);

  const id = uid('grp');
  const obj = { id, name: n, nameLower: n.toLowerCase(), createdAt: Date.now(), order: maxOrder + 1 };

  const { stores, done } = tx(db, ['groups'], 'readwrite');
  await reqToPromise(stores[0].put(obj));
  await done;
  return obj;
}

async function renameGroup(id, name) {
  const n = name.trim();
  if (!n) throw new Error('Group name required');
  const { stores, done } = tx(db, ['groups'], 'readwrite');
  const store = stores[0];
  const g = await reqToPromise(store.get(id));
  if (!g) throw new Error('Group not found');
  g.name = n; g.nameLower = n.toLowerCase();
  await reqToPromise(store.put(g));
  await done;
}

async function deleteGroup(id) {
  if (id === 'default') return;
  // delete group and its addresses
  const t = db.transaction(['groups','addresses'], 'readwrite');
  const gStore = t.objectStore('groups');
  const aStore = t.objectStore('addresses');
  const idx = aStore.index('byGroup');

  await reqToPromise(gStore.delete(id));
  const addrs = await reqToPromise(idx.getAll(id));
  for (const a of addrs) await reqToPromise(aStore.delete(a.id));
  await new Promise((res, rej)=>{ t.oncomplete=res; t.onerror=()=>rej(t.error); t.onabort=()=>rej(t.error); });
}

async function reorderGroup(gid, direction) {
  if (gid === 'default') return;

  const groups = await getGroups();
  const movable = groups.filter(g => g.id !== 'default');
  const i = movable.findIndex(g => g.id === gid);
  if (i === -1) return;

  const j = direction === 'up' ? i - 1 : i + 1;
  if (j < 0 || j >= movable.length) return;

  const a = movable[i];
  const b = movable[j];
  const tmp = a.order;
  a.order = b.order;
  b.order = tmp;

  const { stores, done } = tx(db, ['groups'], 'readwrite');
  await reqToPromise(stores[0].put(a));
  await reqToPromise(stores[0].put(b));
  await done;
}

// ---------- RENDER ----------
async function renderGroups() {
  const groups = await getGroups();

  // pills
  groupPills.innerHTML = groups.map(g => `
    <button class="pill ${g.id===state.activeGroupId?'active':''}" data-group="${esc(g.id)}">
      ${esc(g.name)}
    </button>
  `).join('');

  // settings list
  const movable = groups.filter(g => g.id !== 'default');
  groupsList.innerHTML = groups.map((g) => {
    const isDefault = g.id === 'default';
    const mi = movable.findIndex(x => x.id === g.id);
    const canUp = !isDefault && mi > 0;
    const canDown = !isDefault && mi >= 0 && mi < movable.length - 1;

    return `
      <div class="card">
        <div class="card-top">
          <div>
            <div class="card-title">${esc(g.name)} ${isDefault ? '<span class="badge ok">Default</span>' : ''}</div>
            <div class="card-sub">Group ID: <code>${esc(g.id)}</code></div>
          </div>
          <div class="card-actions">
            ${isDefault ? '' : `
              <button class="btn small" data-act="up" data-group="${esc(g.id)}" ${canUp ? '' : 'disabled'}>↑</button>
              <button class="btn small" data-act="down" data-group="${esc(g.id)}" ${canDown ? '' : 'disabled'}>↓</button>
              <button class="btn small" data-act="rename" data-group="${esc(g.id)}">Rename</button>
              <button class="btn small danger" data-act="delete" data-group="${esc(g.id)}">Delete</button>
            `}
          </div>
        </div>
      </div>
    `;
  }).join('');

  // Wire pill clicks
  groupPills.querySelectorAll('.pill').forEach(btn => {
    btn.addEventListener('click', async () => {
      state.activeGroupId = btn.dataset.group;
      await renderGroups();
      await renderAddresses();
    });
  });

  // Wire group settings actions
  groupsList.querySelectorAll('button[data-act]').forEach(btn => {
    btn.addEventListener('click', async (e) => {
      e.preventDefault();
      const act = btn.dataset.act;
      const gid = btn.dataset.group;

      if (act === 'up' || act === 'down') {
        await reorderGroup(gid, act === 'up' ? 'up' : 'down');
        await renderGroups();
        await renderAddresses();
        return;
      }

      if (act === 'rename') {
        const newName = prompt('Rename group to:', '');
        if (newName && newName.trim()) {
          try {
            await renameGroup(gid, newName);
            await renderGroups();
            await renderAddresses();
          } catch (err) { alert(err.message || String(err)); }
        }
      } else if (act === 'delete') {
        if (confirm('Delete this group AND all addresses inside it?')) {
          await deleteGroup(gid);
          if (state.activeGroupId === gid) state.activeGroupId = 'default';
          await renderGroups();
          await renderAddresses();
        }
      }
    });
  });
}

function sortAddresses(items) {
  if (state.sortMode === 'alpha') {
    return items.sort((a,b) => (a.nameLower||'').localeCompare(b.nameLower||'') || (a.addressLower||'').localeCompare(b.addressLower||''));
  }
  // last used desc (nulls last), then alpha
  return items.sort((a,b) => (b.lastUsed||0) - (a.lastUsed||0) || (a.nameLower||'').localeCompare(b.nameLower||''));
}

async function renderAddresses() {
  let items = await getAddressesByGroup(state.activeGroupId);
  items = sortAddresses(items);

  if (!items.length) {
    addressesList.innerHTML = `<div class="card"><div class="card-title">No addresses yet</div><div class="card-sub">Add one above, or switch group.</div></div>`;
    return;
  }

  addressesList.innerHTML = items.map(a => {
    const hasCoords = Number.isFinite(a.lat) && Number.isFinite(a.lon);
    const badge = hasCoords
      ? `<span class="badge ok">Geocoded: ${a.lat.toFixed(5)}, ${a.lon.toFixed(5)}</span>`
      : `<span class="badge warn">Not geocoded (Waze may guess)</span>`;
    const last = a.lastUsed ? `Last used: ${esc(fmtDateTime(a.lastUsed))}` : 'Not used yet';
    return `
      <div class="card" data-id="${esc(a.id)}">
        <div class="card-top">
          <div>
            <div class="card-title">${esc(a.name)}</div>
            <div class="card-sub">${esc(a.address)}</div>
            <div class="card-sub">${esc(last)}</div>
            ${badge}
          </div>
          <div class="card-actions">
            <button class="btn small primary" data-act="drive">Drive</button>
            <button class="btn small" data-act="edit">Edit</button>
            <button class="btn small danger" data-act="delete">Delete</button>
          </div>
        </div>
      </div>
    `;
  }).join('');

  addressesList.querySelectorAll('button[data-act]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const card = btn.closest('.card');
      const id = card.dataset.id;
      const act = btn.dataset.act;

      if (act === 'delete') {
        if (confirm('Delete this address?')) {
          await deleteAddress(id);
          await renderAddresses();
        }
        return;
      }

      // fetch current record
      const { stores, done } = tx(db, ['addresses']);
      const a = await reqToPromise(stores[0].get(id));
      await done;
      if (!a) return;

      if (act === 'edit') {
        editId.value = a.id;
        editName.value = a.name;
        editAddress.value = a.address;
        dlgEdit.showModal();
        return;
      }

      if (act === 'drive') {
        await startDrive(a);
      }
    });
  });
}

async function renderHistory() {
  const items = await getHistory(250);
  if (!items.length) {
    historyList.innerHTML = `<div class="card"><div class="card-title">No history yet</div><div class="card-sub">Tap “Drive” on any address to log a start.</div></div>`;
    return;
  }
  historyList.innerHTML = items.map(h => `
    <div class="card">
      <div class="card-top">
        <div>
          <div class="card-title">${esc(h.name)}</div>
          <div class="card-sub">${esc(h.address)}</div>
          <div class="card-sub">${esc(fmtDateTime(h.ts))}</div>
        </div>
        <div class="card-actions">
          <button class="btn small primary" data-act="drive" data-id="${esc(h.addressId)}">Drive again</button>
        </div>
      </div>
    </div>
  `).join('');

  historyList.querySelectorAll('button[data-act="drive"]').forEach(btn => {
    btn.addEventListener('click', async () => {
      const id = btn.dataset.id;
      const { stores, done } = tx(db, ['addresses']);
      const a = await reqToPromise(stores[0].get(id));
      await done;
      if (a) await startDrive(a);
      else alert('That address no longer exists.');
    });
  });
}

// ---------- DRIVE ----------
async function startDrive(a) {
  setStatus('Opening Waze…');

  // Update lastUsed
  a.lastUsed = Date.now();
  await putAddress(a);

  // Add history record
  await addHistory({
    id: uid('hst'),
    ts: a.lastUsed,
    addressId: a.id,
    name: a.name,
    address: a.address,
    lat: a.lat ?? null,
    lon: a.lon ?? null,
    groupId: a.groupId ?? 'default',
  });

  // Refresh views
  await renderAddresses();
  await renderHistory();

  await openWaze({ lat: a.lat, lon: a.lon, addressText: a.address });

  setTimeout(() => setStatus('Ready'), 900);
}

// ---------- EVENTS ----------
tabs.forEach(btn => btn.addEventListener('click', async () => {
  setTab(btn.dataset.tab);
  if (btn.dataset.tab === 'history') await renderHistory();
}));

el('btnSettings').addEventListener('click', () => dlgSettings.showModal());

el('btnAddGroup').addEventListener('click', () => {
  newGroupName.value = '';
  dlgAddGroup.showModal();
});

groupForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  try {
    const g = await addGroup(newGroupName.value);
    state.activeGroupId = g.id;
    dlgAddGroup.close();
    await renderGroups();
    await renderAddresses();
  } catch (err) {
    alert(err.message || String(err));
  }
});

addressForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = inpName.value.trim();
  const address = inpAddress.value.trim();
  if (!name || !address) return;

  setStatus('Geocoding…');
  let geo = null;
  try {
    geo = await geocodeAddress(address);
  } catch (err) {
    console.warn(err);
  }

  const id = uid('adr');
  const obj = {
    id,
    groupId: state.activeGroupId === 'default' ? 'default' : state.activeGroupId,
    name,
    nameLower: name.toLowerCase(),
    address,
    addressLower: address.toLowerCase(),
    lat: geo?.lat ?? null,
    lon: geo?.lon ?? null,
    geoDisplay: geo?.display ?? null,
    createdAt: Date.now(),
    lastUsed: null,
  };

  await putAddress(obj);
  inpName.value = '';
  inpAddress.value = '';
  setStatus(geo ? 'Saved (geocoded)' : 'Saved (no geocode)');
  await renderAddresses();
  await renderHistory();
  setTimeout(() => setStatus('Ready'), 900);
});

el('btnClear').addEventListener('click', () => {
  inpName.value=''; inpAddress.value='';
});

editForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const id = editId.value;
  const name = editName.value.trim();
  const address = editAddress.value.trim();
  if (!id || !name || !address) return;

  setStatus('Re-geocoding…');

  const { stores, done } = tx(db, ['addresses']);
  const a = await reqToPromise(stores[0].get(id));
  await done;
  if (!a) return;

  let geo = null;
  try { geo = await geocodeAddress(address); } catch (err) { console.warn(err); }

  a.name = name;
  a.nameLower = name.toLowerCase();
  a.address = address;
  a.addressLower = address.toLowerCase();
  a.lat = geo?.lat ?? null;
  a.lon = geo?.lon ?? null;
  a.geoDisplay = geo?.display ?? null;
  a.updatedAt = Date.now();

  await putAddress(a);
  dlgEdit.close();
  await renderAddresses();
  setStatus(geo ? 'Updated (geocoded)' : 'Updated (no geocode)');
  setTimeout(() => setStatus('Ready'), 900);
});

sortAlphaBtn.addEventListener('click', async () => {
  state.sortMode = 'alpha';
  setSeg('alpha');
  await renderAddresses();
});
sortLastBtn.addEventListener('click', async () => {
  state.sortMode = 'last';
  setSeg('last');
  await renderAddresses();
});

el('btnClearHistory').addEventListener('click', async () => {
  if (confirm('Clear all drive history?')) {
    await clearHistory();
    await renderHistory();
  }
});

// Export / Import
el('btnExport').addEventListener('click', async () => {
  const t = db.transaction(['groups','addresses','history'], 'readonly');
  const g = t.objectStore('groups');
  const a = t.objectStore('addresses');
  const h = t.objectStore('history');

  const payload = {
    app: 'MCB Quick Drive',
    exportedAt: new Date().toISOString(),
    groups: await reqToPromise(g.getAll()),
    addresses: await reqToPromise(a.getAll()),
    history: await reqToPromise(h.getAll()),
  };
  await new Promise((res, rej)=>{ t.oncomplete=res; t.onerror=()=>rej(t.error); t.onabort=()=>rej(t.error); });

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type:'application/json' });
  const url = URL.createObjectURL(blob);
  const aEl = document.createElement('a');
  aEl.href = url;
  aEl.download = `mcb-quick-drive-backup-${Date.now()}.json`;
  document.body.appendChild(aEl);
  aEl.click();
  aEl.remove();
  URL.revokeObjectURL(url);
});

el('fileImport').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  try {
    const text = await file.text();
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.addresses)) throw new Error('Invalid backup file');

    if (!confirm('Import will MERGE data (it will overwrite items with the same IDs). Continue?')) return;

    const t = db.transaction(['groups','addresses','history'], 'readwrite');
    const g = t.objectStore('groups');
    const a = t.objectStore('addresses');
    const h = t.objectStore('history');

    for (const item of (data.groups||[])) await reqToPromise(g.put(item));
    for (const item of (data.addresses||[])) await reqToPromise(a.put(item));
    for (const item of (data.history||[])) await reqToPromise(h.put(item));

    await new Promise((res, rej)=>{ t.oncomplete=res; t.onerror=()=>rej(t.error); t.onabort=()=>rej(t.error); });

    await renderGroups();
    await renderAddresses();
    await renderHistory();
    setStatus('Imported');
    setTimeout(() => setStatus('Ready'), 900);
  } catch (err) {
    alert(err.message || String(err));
  } finally {
    e.target.value = '';
  }
});

// ---------- INIT ----------
(async function main() {
  setStatus('Loading…');
  await initDB();
  setSeg(state.sortMode);
  setTab('addresses');
  await renderGroups();
  await renderAddresses();
  await renderHistory();
  setStatus('Ready');
})();
