/* ============================================================
   AIG Facility Management System — Service Worker (sw.js)
   Delivers background notifications when site is closed.
   Only two types:
     A) Phase switch warning — 1 day before
     B) Incomplete room warning — 1 day before
   ============================================================ */

const STORE_KEY      = 'aig_bms_v4';
const NOTIF_KEY      = 'bms_notifs';
const DISMISSED_KEY  = 'bms_notifs_dismissed';
const WARNING_MINS   = 1440; // 1 day

self.addEventListener('install',  () => self.skipWaiting());
self.addEventListener('activate', e  => e.waitUntil(self.clients.claim()));

/* ── IndexedDB helpers (SW cannot access localStorage) ── */
function idbOpen() {
    return new Promise((res, rej) => {
        const r = indexedDB.open('aig_sw_cache', 1);
        r.onupgradeneeded = e => e.target.result.createObjectStore('kv');
        r.onsuccess  = e => res(e.target.result);
        r.onerror    = e => rej(e);
    });
}

async function idbGet(key) {
    const db = await idbOpen();
    return new Promise(res => {
        const tx  = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(key);
        req.onsuccess = () => res(req.result || null);
        req.onerror   = () => res(null);
    });
}

async function idbSet(key, value) {
    const db = await idbOpen();
    return new Promise(res => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(value, key);
        tx.oncomplete = () => res();
        tx.onerror    = () => res();
    });
}

/* ── Helpers ── */
function elapsedMinutes(room) {
    if (!room.durationStart) return 0;
    return Math.floor((Date.now() - room.durationStart) / 60000);
}

function nowTime() {
    return new Date().toLocaleString('en-GB', {
        hour: '2-digit', minute: '2-digit', day: '2-digit', month: 'short'
    });
}

/* ── Main check ── */
async function runNotificationChecks() {
    const rawData      = await idbGet(STORE_KEY);
    const rawNotifs    = await idbGet(NOTIF_KEY);
    const rawDismissed = await idbGet(DISMISSED_KEY);
    if (!rawData) return;

    let data, notifs, dismissed;
    try { data      = JSON.parse(rawData);      } catch { return; }
    try { notifs    = JSON.parse(rawNotifs);    } catch { notifs = []; }
    try { dismissed = JSON.parse(rawDismissed); } catch { dismissed = []; }

    const newNotifs = [];

    Object.values(data).forEach(floorData => {
        if (!floorData || !Array.isArray(floorData.rooms)) return;
        floorData.rooms.forEach(room => {
            if (!room.autoSwitch || !room.autoPhases || !room.durationStart) return;

            const phases      = room.autoPhases;
            const totalCycle  = phases.reduce((s, p) => s + p.duration, 0);
            const elapsed     = elapsedMinutes(room);
            const posInCycle  = elapsed % totalCycle;
            const cycleNumber = Math.floor(elapsed / totalCycle);

            let sum = 0;
            for (let i = 0; i < phases.length; i++) {
                sum += phases[i].duration;
                if (posInCycle < sum) {
                    const minsLeft = sum - posInCycle;
                    if (minsLeft <= WARNING_MINS) {

                        /* A) Phase switch warning */
                        const nextIdx  = (i + 1) % phases.length;
                        const curType  = phases[i].type === 'test' ? 'TEST' : 'INSPECTION';
                        const nextType = phases[nextIdx].type === 'test' ? 'TEST' : 'INSPECTION';
                        const icon     = phases[nextIdx].type === 'test' ? '🧪' : '🔍';
                        const keyA     = `${room.id}:phase-switch:${i}:cycle${cycleNumber}`;

                        if (!dismissed.includes(keyA) && !notifs.some(n => n.key === keyA)) {
                            const msg = `${icon} Room "${room.name}" will switch tomorrow from ${curType} (Phase ${i + 1}) to ${nextType} (Phase ${nextIdx + 1})`;
                            newNotifs.push({ msg, icon, key: keyA, roomUrl: '', time: nowTime() });
                            self.registration.showNotification('AIG — Phase Switch Tomorrow', {
                                body: msg, tag: keyA
                            });
                        }

                        /* B) Incomplete room warning */
                        const tasks  = room.tasks || [];
                        const allDone = tasks.length > 0 && tasks.every(t => t.status === 'done');
                        if (!allDone && tasks.length > 0) {
                            const keyB = `${room.id}:incomplete-warn:${i}:cycle${cycleNumber}`;
                            if (!dismissed.includes(keyB) && !notifs.some(n => n.key === keyB)) {
                                const msgB = `⚠️ Room "${room.name}" is still incomplete — 1 day remaining in current phase`;
                                newNotifs.push({ msg: msgB, icon: '⚠️', key: keyB, roomUrl: '', time: nowTime() });
                                self.registration.showNotification('AIG — Incomplete Room Warning', {
                                    body: msgB, tag: keyB
                                });
                            }
                        }
                    }
                    break;
                }
            }
        });
    });

    if (newNotifs.length > 0) {
        const updated = [...newNotifs, ...notifs];
        await idbSet(NOTIF_KEY, JSON.stringify(updated));
        const clients = await self.clients.matchAll({ type: 'window' });
        clients.forEach(c => c.postMessage({ type: 'NOTIFS_UPDATED' }));
    }
}

/* ── Periodic sync (Chrome/Edge — fires in background) ── */
self.addEventListener('periodicsync', e => {
    if (e.tag === 'aig-notif-check') e.waitUntil(runNotificationChecks());
});

/* ── Message from page: sync localStorage → IndexedDB then check ── */
self.addEventListener('message', async e => {
    if (!e.data) return;
    if (e.data.type === 'SYNC_DATA') {
        if (e.data.store)     await idbSet(STORE_KEY,     e.data.store);
        if (e.data.notifs)    await idbSet(NOTIF_KEY,     e.data.notifs);
        if (e.data.dismissed) await idbSet(DISMISSED_KEY, e.data.dismissed);
    }
    if (e.data.type === 'RUN_CHECKS') {
        await runNotificationChecks();
    }
});

/* ── Notification click: open or focus the app ── */
self.addEventListener('notificationclick', e => {
    e.notification.close();
    e.waitUntil(
        self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
            if (clients.length > 0) return clients[0].focus();
            return self.clients.openWindow('./index.html');
        })
    );
});
