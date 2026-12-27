// =============================================================================
// Trips on this phone. A trip comes from a client LINK (…#t=<file>.<key>: the
// agency's encrypted file online, fetched and opened here) or from a FILE the
// agency emailed (JSON, as before). Several trips live side by side; one is
// shown. The travel guide PDF a client adds stays on this phone only.
//
// The link names only the file and its key, never where the file is kept: the
// app looks in every place it knows (config TRIP_STORES), so links keep
// working when the agency moves the files elsewhere.
// =============================================================================

import { TRIP_STORES } from '../config.js';
import { validateClientFile } from './schema.js';
import { db, getSetting, setSetting, loadDataset, loadItinerary } from './db.js';

const LINK_RE = /[#&]t=([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]{43})(?:&|$)/;

/** The link in the address, if any: { file, key }. */
export function linkInAddress(hash = location.hash) {
  const m = (hash || '').match(LINK_RE);
  return m ? { file: m[1], key: m[2] } : null;
}

// A pasted text is read more freely than the address: the link may sit inside a sentence,
// be wrapped by an email program (percent-encoded) or be broken over two lines.
const TEXT_LINK_RE = /[#&]t=([A-Za-z0-9_-]{16,40})\.([A-Za-z0-9_-]{43})/;

/** The link inside a text someone pasted, if any: { file, key }. */
export function linkInText(text) {
  const tries = [String(text || '')];
  for (let i = 0; i < 2; i++) {
    const last = tries[tries.length - 1];
    let decoded = last;
    try {
      decoded = decodeURIComponent(last);
    } catch {
      break; // a stray "%" in the text: keep what we have
    }
    if (decoded === last) break;
    tries.push(decoded);
  }
  for (const s of [...tries, ...tries.map((x) => x.replace(/\s+/g, ''))]) {
    const m = s.match(TEXT_LINK_RE);
    if (m) return { file: m[1], key: m[2] };
  }
  return null;
}

const fromB64 = (s) => {
  let b = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b.length % 4) b += '=';
  return Uint8Array.from(atob(b), (c) => c.charCodeAt(0));
};

/** Open a sealed file ({ v, alg, iv, data }) with the link's key. */
export async function openSealed(sealed, key) {
  const raw = fromB64(key);
  if (raw.length !== 32 || !sealed || !sealed.iv || !sealed.data) throw new Error('bad');
  const k = await crypto.subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: fromB64(sealed.iv) }, k, fromB64(sealed.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

/** A link file → the app's dataset (the same shape as an emailed file). */
export function datasetOf(payload) {
  if (!payload || payload.kind !== 'roxys-trip' || payload.v !== 1) return null;
  const r = validateClientFile({
    client: '',
    validFrom: '',
    validUntil: payload.validUntil || '',
    categories: payload.categories || [],
    points: payload.points || [],
    content: payload.content || null,
  });
  if (!r.ok) return null;
  return { ...r.data, countries: Array.isArray(payload.countries) ? payload.countries : [], language: payload.language || '', updated: payload.updated || '' };
}

/**
 * Fetch a link's file. Returns { status: 'ok', dataset } | { status: 'gone' }
 * (no store has it: the agency ended the link) | { status: 'offline' } |
 * { status: 'bad' } (the key does not open it).
 */
export async function fetchLink({ file, key }) {
  let reached = false;
  for (const base of TRIP_STORES) {
    let res;
    try {
      res = await fetch(`${base}${file}.json`, { cache: 'no-store' });
    } catch {
      continue; // this store can't be reached right now
    }
    if (res.status === 404) {
      reached = true;
      continue;
    }
    if (!res.ok) continue;
    reached = true;
    try {
      const dataset = datasetOf(await openSealed(await res.json(), key));
      return dataset ? { status: 'ok', dataset } : { status: 'bad' };
    } catch {
      return { status: 'bad' };
    }
  }
  return { status: reached ? 'gone' : 'offline' };
}

// ---- Storage -----------------------------------------------------------------
// trip: { id, source: 'link'|'file', file?, key?, dataset, itinerary, guide: { name, blob } | null,
//         savedAt, gone: bool }

export async function listTrips() {
  const all = await (await db()).getAll('trips');
  return all.sort((a, b) => (a.dataset?.validUntil || '').localeCompare(b.dataset?.validUntil || '') || a.savedAt - b.savedAt);
}
export async function getTrip(id) {
  return (await db()).get('trips', id);
}
export async function putTrip(trip) {
  return (await db()).put('trips', trip);
}
export async function deleteTrip(id) {
  await (await db()).delete('trips', id);
  if ((await getSetting('activeTrip', null)) === id) await setSetting('activeTrip', null);
}
export const activeTripId = () => getSetting('activeTrip', null);
export const setActiveTrip = (id) => setSetting('activeTrip', id);

/** The trip shown: the chosen one, else the first. */
export async function activeTrip() {
  const id = await activeTripId();
  const all = await listTrips();
  return all.find((t) => t.id === id) || all[0] || null;
}

/** A link opened: saved (a trip already here keeps the client's guide). */
export async function saveLinkTrip(link, dataset) {
  const id = `link-${link.file}`;
  const was = await getTrip(id);
  const trip = { ...(was || {}), id, source: 'link', file: link.file, key: link.key, dataset, itinerary: null, guide: was?.guide || null, savedAt: Date.now(), gone: false };
  await putTrip(trip);
  return trip;
}

/** An emailed file loaded: a trip of its own (the same file again replaces it). */
export async function saveFileTrip(dataset, itinerary) {
  const sig = `${dataset?.client || ''}|${dataset?.validFrom || ''}|${dataset?.validUntil || ''}|${itinerary?.title || ''}`;
  let h = 0;
  for (const c of sig) h = (h * 31 + c.charCodeAt(0)) | 0;
  const id = `file-${(h >>> 0).toString(36)}`;
  const was = await getTrip(id);
  const trip = { id, source: 'file', dataset: dataset || null, itinerary: itinerary || null, guide: was?.guide || null, savedAt: Date.now(), gone: false };
  await putTrip(trip);
  return trip;
}

/** Once: what an older version of the app had loaded becomes a trip. */
export async function adoptOldPlan() {
  if (await getSetting('tripsAdopted', false)) return;
  const [dataset, itinerary] = await Promise.all([loadDataset(), loadItinerary()]);
  const hasPlaces = dataset && Array.isArray(dataset.points);
  if (hasPlaces || itinerary) {
    const trip = await saveFileTrip(hasPlaces ? dataset : null, itinerary || null);
    await setActiveTrip(trip.id);
  }
  await setSetting('tripsAdopted', true);
}

/** Every link trip, fetched again when online (the client's guide stays). */
export async function refreshLinkTrips() {
  const changed = [];
  for (const t of await listTrips()) {
    if (t.source !== 'link' || !t.key) continue;
    const r = await fetchLink({ file: t.file, key: t.key });
    if (r.status === 'ok' && r.dataset.updated !== t.dataset?.updated) {
      await putTrip({ ...t, dataset: r.dataset, savedAt: Date.now(), gone: false });
      changed.push(t.id);
    } else if (r.status === 'gone' && !t.gone) {
      await putTrip({ ...t, gone: true });
      changed.push(t.id);
    }
  }
  return changed;
}

/** The trip's name on screen: the client's name in a file, else its countries. */
export function tripTitle(trip, countryName) {
  const d = trip?.dataset;
  if (d?.client) return d.client;
  const countries = d?.countries?.length ? d.countries : [...new Set((d?.points || []).map((p) => p.country).filter(Boolean))];
  return countries.map(countryName).join(' · ') || trip?.itinerary?.title || '—';
}
