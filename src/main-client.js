// =============================================================================
// Client app bootstrap: welcome → import → map (filters, search, settings,
// offline maps, GPS) with date-based expiry locking.
// =============================================================================

import './styles/tokens.css';
import './styles/app.css';
import './styles/map.css';

import L from 'leaflet';
import { BASE_URL, BRAND, LANGUAGES } from './config.js';
import { initTheme, getTheme, setTheme, logoForTheme } from './ui/theme.js';
import { initI18n, chooseLang, suggestLang, getLang, t, applyTranslations, onLangChange } from './ui/i18n.js';
import { el, clear, toast, openDrawer, pickFile, confirmDialog } from './ui/components.js';
import { loadDataset, loadItinerary, getSetting, setSetting } from './data/db.js';
import {
  linkInAddress, linkInText, fetchLink, saveLinkTrip, saveFileTrip, adoptOldPlan, refreshLinkTrips, listTrips, getTrip, putTrip, deleteTrip,
  activeTrip, setActiveTrip, tripTitle,
} from './data/trips.js';
import { isExpired, noteText, countryName, validateClientFile } from './data/schema.js';
import { loadContent, getContent, pickLang, resolveText, resolveEmail } from './data/content.js';
import { importTravelFile } from './data/clientFile.js';
import { itineraryPoints, validateItinerary } from './data/itinerary.js';
import { createMap, createLocator, fitToPoints } from './map/mapCore.js';
import { BaseLayers } from './map/baseLayers.js';
import { createClusterGroup } from './map/clusters.js';
import { poiToMarker, popupContent, popupOptions } from './map/markers.js';
import { createItineraryLayer } from './map/itineraryLayer.js';
import { createFilters } from './filters/filters.js';
import { buildOfflineSection, hydratePacks } from './offline/packs.js';

const root = document.getElementById('app');

/** The day this version was built (vite.config.js); shown small, to tell an old copy from a new one. */
const APP_BUILD = typeof __APP_BUILD__ === 'string' ? __APP_BUILD__ : 'dev';
const versionLine = () => el('p', { class: 'app-version', 'data-app-version': APP_BUILD, text: `Version ${APP_BUILD}` });

/** Welcome intro text — agency-edited (content.json) with the i18n default as fallback. */
function welcomeIntroEl() {
  const p = el('p', { class: 'welcome__intro' });
  const c = getContent();
  const txt = c && pickLang(c.welcome, getLang());
  if (txt) p.innerHTML = escapeHtml(txt).replace(/\n/g, '<br>');
  else p.innerHTML = t('welcome.intro');
  return p;
}

// ---- Welcome screen ----------------------------------------------------------
function renderWelcome() {
  const logo = el('img', { class: 'welcome__logo', src: logoForTheme(), alt: BRAND.name, 'data-logo': true });
  const langRow = el(
    'div',
    { class: 'lang-row' },
    LANGUAGES.map((l) =>
      el('button', {
        class: 'chip',
        text: l.label,
        'aria-pressed': getLang() === l.code ? 'true' : 'false',
        onclick: async () => {
          await chooseLang(l.code);
          renderWelcome(); // re-render so the intro text follows the new language
        },
      })
    )
  );

  const view = el('div', { class: 'welcome' }, [
    logo,
    el('p', { class: 'welcome__tagline', text: BRAND.tagline }),
    el('div', { class: 'section' }, [
      el('div', { class: 'muted', 'data-i18n': 'welcome.langPrompt', style: { marginBottom: '.5rem' } }),
      langRow,
    ]),
    welcomeIntroEl(),
    el('div', { class: 'welcome__actions' }, [...pasteLinkParts(), importButton()]),
    versionLine(),
  ]);
  clear(root).append(view);
  applyTranslations(view);
}

/** Open the trip of a link: the address takes it and the app starts again with it. */
function goToLink(link) {
  history.replaceState(null, '', `${location.pathname}${location.search}#t=${link.file}.${link.key}`);
  location.reload();
}

/**
 * "Paste my link": the way in when the app was opened without the link from the email,
 * above all from a Home Screen icon that knows no trip (on an iPhone such an icon has its
 * own storage, so what the browser knows is not there). The button reads the clipboard;
 * where the phone does not allow that, a box to paste into appears instead.
 */
function pasteLinkParts() {
  const use = (text, complain) => {
    const link = linkInText(text);
    if (link) goToLink(link);
    else if (complain) toast(t('welcome.pasteBad'), 'error');
    return !!link;
  };
  const field = el('input', {
    type: 'text',
    inputmode: 'url',
    autocomplete: 'off',
    autocapitalize: 'off',
    autocorrect: 'off',
    spellcheck: 'false',
    'data-paste-field': true,
    'data-i18n-placeholder': 'welcome.pasteField',
    'data-i18n-aria-label': 'welcome.pasteField',
    onpaste: (e) => {
      const text = e.clipboardData?.getData('text') || '';
      if (linkInText(text)) {
        e.preventDefault();
        use(text, false);
      }
    },
    onkeydown: (e) => {
      if (e.key === 'Enter') use(field.value, true);
    },
  });
  const manual = el('div', { class: 'welcome__manual hidden', 'data-paste-manual': true }, [
    el('p', { class: 'muted', 'data-i18n': 'welcome.pasteHelp' }),
    el('div', { class: 'welcome__manual-row' }, [
      field,
      el('button', { class: 'btn', 'data-i18n': 'welcome.open', 'data-paste-open': true, onclick: () => use(field.value, true) }),
    ]),
  ]);
  const btn = el('button', {
    class: 'btn btn--primary',
    'data-i18n': 'welcome.paste',
    'data-paste-link': true,
    onclick: async () => {
      let text = '';
      try {
        text = (await navigator.clipboard?.readText?.()) || '';
      } catch {
        // Not allowed here (or the person closed the phone's "Paste" bubble): the box takes it.
      }
      if (use(text, false)) return;
      manual.classList.remove('hidden');
      field.focus();
      if (text.trim()) toast(t('welcome.pasteBad'), 'error');
    },
  });
  return [btn, manual];
}

/**
 * "I received a file instead": the emailed file, for a client who got no link. It
 * auto-detects a recommendation list, a trip itinerary, or the combined file.
 */
function importButton() {
  const btn = el('button', {
    class: 'welcome__file',
    'data-import-file': true,
    'data-i18n': 'welcome.fileInstead',
    onclick: async () => {
      const file = await pickFile('.json,application/json');
      if (!file) return;
      btn.disabled = true;
      btn.textContent = t('welcome.importing');
      const { ok, errors } = await importTravelFile(file);
      if (ok) {
        await adoptLoadedFile();
      } else {
        toast(errors[0] || t('welcome.badFile'), 'error');
        btn.disabled = false;
        btn.textContent = t('welcome.fileInstead');
      }
    },
  });
  return btn;
}

// ---- Expiry lock -------------------------------------------------------------
function renderLock(dataset, trip, others = []) {
  const lang = getLang();
  const msg = resolveText('expiry', lang, dataset) || t('expiry.body');
  const email = resolveEmail(dataset) || t('expiry.contactLine');

  const msgEl = el('p', {});
  msgEl.innerHTML = escapeHtml(msg).replace(/\n/g, '<br>');
  const dates =
    dataset.validFrom || dataset.validUntil
      ? el('p', { class: 'muted', text: t('expiry.dates', { from: dataset.validFrom || '—', until: dataset.validUntil || '—' }) })
      : null;

  const view = el('div', { class: 'lock' }, [
    el('img', { class: 'lock__logo', src: logoForTheme(), alt: BRAND.name, 'data-logo': true }),
    el('h1', { 'data-i18n': 'expiry.title' }),
    msgEl,
    dates,
    el('p', { 'data-i18n': 'expiry.contact' }),
    el('p', { class: 'muted' }, [el('a', { class: 'popup__link', href: `mailto:${email}`, text: email })]),
    ...otherTripButtons(trip, others),
    el('button', { class: 'btn btn--ghost', 'data-i18n': 'trips.load', onclick: () => replaceFile() }),
  ].filter(Boolean));
  clear(root).append(view);
  applyTranslations(view);
}

/** Buttons to open the other trips on this phone (lock and "ended" screens). */
function otherTripButtons(trip, others) {
  return others
    .filter((o) => o.id !== trip?.id)
    .map((o) => el('button', { class: 'btn', text: `🗺 ${tripTitle(o, (c) => countryName(c, getLang()))}`, onclick: () => switchTrip(o.id) }));
}

// ---- A link that can't be shown -----------------------------------------------
function renderLinkProblem(status, retry, trip = null, others = []) {
  const email = resolveEmail(trip?.dataset) || t('expiry.contactLine');
  const view = el('div', { class: 'lock', 'data-link-problem': status }, [
    el('img', { class: 'lock__logo', src: logoForTheme(), alt: BRAND.name, 'data-logo': true }),
    el('h1', { text: t(status === 'gone' ? 'link.gone' : status === 'offline' ? 'link.offline' : 'link.bad') }),
    status === 'gone' ? el('p', { text: t('link.goneHint') }) : null,
    status === 'gone' ? el('p', { class: 'muted' }, [el('a', { class: 'popup__link', href: `mailto:${email}`, text: email })]) : null,
    status === 'offline' ? el('button', { class: 'btn btn--primary', text: t('link.retry'), onclick: retry }) : null,
    ...otherTripButtons(trip, others),
    // Not stuck here: the welcome page takes another link (pasted from the email).
    status !== 'offline'
      ? el('button', {
          class: 'btn btn--ghost',
          'data-other-link': true,
          text: t('link.other'),
          onclick: () => {
            history.replaceState(null, '', location.pathname + location.search);
            renderWelcome();
          },
        })
      : null,
  ].filter(Boolean));
  clear(root).append(view);
}

function renderLoading() {
  clear(root).append(
    el('div', { class: 'lock', 'data-link-loading': true }, [
      el('img', { class: 'lock__logo', src: logoForTheme(), alt: BRAND.name, 'data-logo': true }),
      el('p', { text: t('link.loading') }),
    ])
  );
}

// iPhone / Android: the tip to put the map on the Home Screen (once dismissed, gone).
const isIOS = () => /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
const isAndroid = () => /Android/i.test(navigator.userAgent);
// Apple's browsers: every browser on an iPhone or iPad, and Safari on a Mac.
const isApple = () => isIOS() || /^Apple/.test(navigator.vendor || '');

/**
 * The app manifest is linked from here, not from index.html, and only where it helps.
 *
 * On an iPhone (seen on iOS 26) a page that has a manifest gets the MANIFEST's start
 * address in its Home Screen icon: the app's plain address, without the client's link.
 * The icon opens an app with its own, empty storage, so it knew no trip and showed the
 * welcome page. Taking the manifest out once the page had loaded (as this file did
 * before) did not prevent that. With no manifest at all, the icon keeps the address of
 * the page, link included, and opens the client's places. So Apple's browsers never get
 * one (the "apple-…" tags in index.html give the icon its name and the app look), and
 * no page opened with a link gets one.
 */
function linkManifest() {
  if (isApple() || linkInAddress() || document.querySelector('link[rel="manifest"]')) return;
  document.head.append(el('link', { rel: 'manifest', href: `${BASE_URL}manifest.webmanifest` }));
}

/** The address carries the shown trip's link, so an icon saved from this page opens this trip. */
function keepLinkInAddress(trip) {
  if (trip?.source !== 'link' || !trip.file || !trip.key) return;
  const hash = `#t=${trip.file}.${trip.key}`;
  if (location.hash === hash) return;
  history.replaceState(null, '', location.pathname + location.search + hash);
  document.querySelector('link[rel="manifest"]')?.remove();
}
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || navigator.standalone === true;
async function installTip(trip) {
  if (!trip || trip.source !== 'link' || standalone() || !(isIOS() || isAndroid())) return null;
  if (await getSetting('installTipDismissed', false)) return null;
  const tip = el('div', { class: 'install-tip', role: 'note', 'data-install-tip': true }, [
    el('span', { 'data-i18n': isIOS() ? 'install.ios' : 'install.android', text: t(isIOS() ? 'install.ios' : 'install.android') }),
    el('button', {
      class: 'btn btn--sm',
      'data-i18n': 'common.dismiss',
      text: t('common.dismiss'),
      onclick: async () => {
        await setSetting('installTipDismissed', true);
        tip.remove();
      },
    }),
  ]);
  return tip;
}

// ---- Map view ----------------------------------------------------------------
// Either layer is optional: a traveler may import places, an itinerary, or both.
function renderMap(dataset, itinerary, trip = null) {
  const hasPlaces = !!(dataset && Array.isArray(dataset.points));
  const points = hasPlaces ? dataset.points : [];

  const logo = el('img', { class: 'appbar__logo', src: logoForTheme(), alt: BRAND.name, 'data-logo': true });

  // search box (places only)
  const results = el('div', { class: 'search__results hidden' });
  const searchInput = el('input', {
    type: 'search',
    'data-i18n-placeholder': 'map.search.placeholder',
    'aria-label': t('common.search'),
    autocomplete: 'off',
  });
  const search = el('div', { class: 'search' }, [searchInput, results]);

  // ☰ hamburger → filters (countries/categories) · ⚙ gear → settings
  const filtersBtn = el('button', { class: 'fab', title: t('map.filters'), 'aria-label': t('map.filters'), text: '☰' });
  const settingsBtn = el('button', { class: 'fab', title: t('map.settings'), 'aria-label': t('map.settings'), text: '⚙' });

  const appbar = el('div', { class: 'appbar' }, [
    logo,
    // The search (flex:1) fills the room up to the buttons; with no search,
    // a spacer pushes the gear to the right instead.
    hasPlaces ? search : el('div', { class: 'appbar__spacer' }),
    hasPlaces ? filtersBtn : null,
    settingsBtn,
  ].filter(Boolean));
  const mapEl = el('div', { class: 'map', id: 'map' });
  const locateBtn = el('button', { class: 'fab', title: t('map.locate'), 'aria-label': t('map.locate'), text: '📍' });
  const fabStack = el('div', { class: 'fab-stack' }, [locateBtn]);

  clear(root).append(appbar, mapEl, fabStack);

  // map + base layers
  const map = createMap(mapEl);
  const baseLayers = new BaseLayers(map);
  baseLayers.start();
  const locator = createLocator(map);
  locateBtn.addEventListener('click', () => locator.locate());

  // ---- Itinerary layer (route + numbered stops + annotation pins) ----
  if (itinerary) {
    const itinLayer = createItineraryLayer(itinerary);
    map.addLayer(itinLayer);
    let shown = true;
    const routeBtn = el('button', { class: 'fab', title: t('map.toggleRoute'), 'aria-label': t('map.toggleRoute'), text: '🧭' });
    routeBtn.addEventListener('click', () => {
      shown = !shown;
      if (shown) map.addLayer(itinLayer);
      else map.removeLayer(itinLayer);
      routeBtn.classList.toggle('fab--off', !shown);
    });
    fabStack.append(routeBtn);
  }

  // ---- Travel Guide PDF button ----
  // The guide rides on the dataset (embedded base64 PDF or a hosted link); show a
  // FAB that opens it in the device's PDF viewer / a new tab.
  const guide = guideOf(dataset, trip);
  if (guide) {
    const guideBtn = el('button', { class: 'fab', title: t('guide.open'), 'aria-label': t('guide.open'), text: '📕', 'data-guide-fab': true });
    guideBtn.addEventListener('click', () => openGuide(guide));
    fabStack.append(guideBtn);
  }
  installTip(trip).then((tip) => tip && root.append(tip));

  // ---- Places layer (clusters + filters + pills + search) ----
  if (hasPlaces) {
    const clusterGroup = createClusterGroup();
    map.addLayer(clusterGroup);
    const filters = createFilters(dataset);

    const renderMarkers = () => {
      clusterGroup.clearLayers();
      clusterGroup.addLayers(filters.filtered().map((p) => poiToMarker(p, filters.getCategory)));
    };
    filters.onChange(renderMarkers);
    renderMarkers();

    let pillBar = filters.buildCategoryBar();
    root.append(pillBar);
    onLangChange(() => {
      const fresh = filters.buildCategoryBar();
      pillBar.replaceWith(fresh);
      pillBar = fresh;
      // An open place follows the language too.
      map.eachLayer((l) => l instanceof L.Popup && l.update());
    });

    const goToPoint = (p) => {
      results.classList.add('hidden');
      searchInput.value = '';
      const cat = filters.getCategory(p.categoryId);
      map.closePopup();
      map.stop(); // a movement still under way would count as "arrived"
      // Opened when the map has arrived: only then does it make room below the top bar.
      map.once('moveend', () => map.openPopup(() => popupContent(p, cat), [p.lat, p.lng], popupOptions()));
      map.flyTo([p.lat, p.lng], Math.max(map.getZoom(), 15));
    };

    const runSearch = () => {
      const q = searchInput.value.trim().toLowerCase();
      if (!q) return results.classList.add('hidden');
      const matches = points.filter((p) => p.name.toLowerCase().includes(q) || noteText(p, getLang()).toLowerCase().includes(q)).slice(0, 12);
      clear(results);
      if (matches.length === 0) {
        results.append(el('button', { class: 'muted', text: t('map.search.none'), disabled: true }));
      } else {
        for (const p of matches) {
          const cat = filters.getCategory(p.categoryId);
          results.append(
            el('button', { onclick: () => goToPoint(p) }, [
              el('div', { text: `${cat ? cat.emoji + ' ' : ''}${p.name}` }),
              p.country && el('div', { class: 'muted', text: countryName(p.country, getLang()) }),
            ])
          );
        }
      }
      results.classList.remove('hidden');
    };
    searchInput.addEventListener('input', runSearch);
    searchInput.addEventListener('focus', runSearch);
    document.addEventListener('click', (e) => {
      if (!search.contains(e.target)) results.classList.add('hidden');
    });
    filtersBtn.addEventListener('click', () => openDrawer({ title: t('filters.title'), body: filters.buildFilterPanel() }));
  }

  settingsBtn.addEventListener('click', () => openSettings(dataset, itinerary, baseLayers, trip));

  // fit to everything we have (places + itinerary)
  const fitPts = points.map((p) => ({ lat: p.lat, lng: p.lng }));
  if (itinerary) fitPts.push(...itineraryPoints(itinerary));
  fitToPoints(map, fitPts);

  // offline packs (register any already downloaded)
  hydratePacks(baseLayers).then(() => baseLayers.update());

  // make controls follow language changes
  applyTranslations(appbar);
}

// ---- Settings drawer ---------------------------------------------------------
async function openSettings(dataset, itinerary, baseLayers, trip = null) {
  const hasPlaces = !!(dataset && Array.isArray(dataset.points));
  const bodyWrap = el('div', {});

  // Build (or rebuild) the whole drawer body. Rebuilding on a language change
  // re-resolves every label and the disclaimer text so they switch live.
  async function renderBody() {
    const body = el('div', {});

    // Theme
    const themeSeg = el('div', { class: 'segmented' }, [themeBtn('dark', 'settings.theme.dark'), themeBtn('light', 'settings.theme.light')]);
    function themeBtn(value, key) {
      return el('button', {
        'data-i18n': key,
        'aria-pressed': getTheme() === value ? 'true' : 'false',
        onclick: () => {
          setTheme(value);
          [...themeSeg.children].forEach((b, i) => b.setAttribute('aria-pressed', (i === 0 ? 'dark' : 'light') === value ? 'true' : 'false'));
        },
      });
    }

    // Language — a click re-renders this body in the new language (below).
    const langSeg = el(
      'div',
      { class: 'segmented' },
      LANGUAGES.map((l) =>
        el('button', { text: l.label, 'aria-pressed': getLang() === l.code ? 'true' : 'false', onclick: () => chooseLang(l.code) })
      )
    );

    body.append(
      el('div', { class: 'section' }, [el('h3', { 'data-i18n': 'settings.theme' }), themeSeg]),
      el('div', { class: 'section' }, [el('h3', { 'data-i18n': 'settings.language' }), langSeg])
    );

    // Offline maps
    body.append(await buildOfflineSection(dataset || { points: [], client: '' }, baseLayers));

    // Your trips on this phone: one is shown; a file adds one (the same file replaces it).
    const trips = await listTrips();
    const tripRows = [el('h3', { 'data-i18n': 'trips.title' })];
    for (const o of trips) {
      const name = tripTitle(o, (c) => countryName(c, getLang()));
      const until = o.dataset?.validUntil ? ` · ${t('trips.until', { date: o.dataset.validUntil })}` : '';
      tripRows.push(
        el('div', { class: 'row trip-row', 'data-trip-row': o.id }, [
          el('label', { class: 'check', style: { flex: 1 } }, [
            el('input', { type: 'radio', name: 'trip', checked: o.id === trip?.id, onchange: () => switchTrip(o.id) }),
            el('span', { text: `${name}${until}` }),
          ]),
          el('button', {
            class: 'btn btn--sm btn--ghost',
            text: t('trips.remove'),
            onclick: async () => {
              if (!(await confirmDialog(t('trips.removeConfirm', { name }), { danger: true }))) return;
              await deleteTrip(o.id);
              location.hash = '';
              location.reload();
            },
          }),
        ])
      );
    }
    tripRows.push(el('button', { class: 'btn btn--ghost', 'data-i18n': 'trips.load', onclick: () => replaceFile() }));
    body.append(el('div', { class: 'section', 'data-trips': true }, tripRows));

    // The travel guide PDF the client adds: kept on this phone only.
    if (trip) {
      const own = trip.guide && trip.guide.blob;
      const guideRows = [
        el('h3', { 'data-i18n': 'settings.guide' }),
        own || guideOf(dataset, trip) ? el('button', { class: 'btn btn--ghost', text: `📕 ${t('guide.open')}`, onclick: () => openGuide(guideOf(dataset, trip)) }) : null,
        el('p', { class: 'muted', text: t('guide.addHint') }),
        el('button', { class: 'btn', 'data-add-guide': true, text: t(own ? 'guide.replace' : 'guide.add'), onclick: () => addGuide(trip) }),
        own
          ? el('button', {
              class: 'btn btn--ghost',
              text: t('guide.remove'),
              onclick: async () => {
                await putTrip({ ...(await getTrip(trip.id)), guide: null });
                location.reload();
              },
            })
          : null,
      ].filter(Boolean);
      body.append(el('div', { class: 'section', 'data-guide-section': true }, guideRows));
    }

    // Your travel plan — the trip shown (recommendation list and/or route).
    const planRows = [el('h3', { 'data-i18n': 'settings.plan' })];
    if (hasPlaces) {
      planRows.push(el('div', { class: 'row' }, [el('span', { class: 'muted', text: dataset.client ? `${t('settings.client')}: ${dataset.client}` : t('trips.placesFor', { countries: tripTitle(trip || { dataset }, (c) => countryName(c, getLang())) }) })]));
      if (dataset.validUntil) planRows.push(el('div', { class: 'row' }, [el('span', { class: 'muted', text: `${t('settings.validUntil')}: ${dataset.validUntil}` })]));
    }
    if (itinerary) {
      planRows.push(el('div', { class: 'row' }, [el('span', { class: 'muted', text: `${t('settings.route')}: ${itinerary.title || '—'} · ${t('settings.stops', { n: (itinerary.stops || []).length })}` })]));
    }
    body.append(el('div', { class: 'section' }, planRows));

    // Disclaimer (re-readable) at the bottom — resolved in the current language.
    const disclaimer = resolveText('disclaimer', getLang(), dataset);
    if (disclaimer) {
      const box = el('div', { class: 'disclaimer__scroll', style: { marginTop: '.5rem' } });
      box.innerHTML = paragraphsHtml(disclaimer);
      body.append(el('div', { class: 'section' }, [el('h3', { 'data-i18n': 'settings.disclaimer' }), box]));
    }

    body.append(versionLine());
    bodyWrap.replaceChildren(body);
    applyTranslations(bodyWrap);
  }

  await renderBody();

  // Re-render the drawer live when the language changes; clean up on close.
  let ctrl;
  const unsub = onLangChange(async () => {
    await renderBody();
    const h = ctrl?.drawer.querySelector('.drawer__head h2');
    if (h) h.textContent = t('settings.title');
  });
  ctrl = openDrawer({ title: t('settings.title'), body: bodyWrap, onClose: unsub });
  applyTranslations(ctrl.drawer);
}

// ---- Files and trips -----------------------------------------------------------
/** What importTravelFile just stored: a trip of its own, shown. */
async function adoptLoadedFile() {
  const [dataset, itinerary] = await Promise.all([loadDataset(), loadItinerary()]);
  const hasPlaces = dataset && Array.isArray(dataset.points);
  const trip = await saveFileTrip(hasPlaces ? dataset : null, itinerary || null);
  await setActiveTrip(trip.id);
  await suggestLang(dataset?.language);
  history.replaceState(null, '', location.pathname + location.search);
  await showActive();
}

async function replaceFile() {
  const file = await pickFile('.json,application/json');
  if (!file) return;
  const { ok, errors } = await importTravelFile(file);
  if (ok) {
    document.querySelector('.drawer-backdrop')?.click();
    await adoptLoadedFile();
  } else toast(errors[0] || t('welcome.badFile'), 'error');
}

/** Show another trip; the address follows (a link trip keeps its link, for the Home Screen). */
async function switchTrip(id) {
  const trip = await getTrip(id);
  if (!trip) return;
  await setActiveTrip(id);
  const hash = trip.source === 'link' ? `#t=${trip.file}.${trip.key}` : '';
  history.replaceState(null, '', location.pathname + location.search + hash);
  location.reload();
}

/** The travel guide: the PDF the client added on this phone, else the emailed file's. */
function guideOf(dataset, trip) {
  if (trip && trip.guide && trip.guide.blob) return { name: trip.guide.name, blob: trip.guide.blob };
  if (dataset && dataset.guide && (dataset.guide.dataUri || dataset.guide.url)) return dataset.guide;
  return null;
}

async function addGuide(trip) {
  const file = await pickFile('application/pdf,.pdf');
  if (!file) return;
  const head = new Uint8Array(await file.slice(0, 5).arrayBuffer());
  if (String.fromCharCode(...head) !== '%PDF-') return toast(t('guide.notPdf'), 'error');
  const blob = new Blob([await file.arrayBuffer()], { type: 'application/pdf' });
  await putTrip({ ...(await getTrip(trip.id)), guide: { name: file.name, blob } });
  toast(t('guide.added'), 'ok');
  setTimeout(() => location.reload(), 900);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Open a Travel Guide: a hosted link, or an embedded base64 PDF decoded to a Blob
// URL so it opens reliably on iOS/Android. fetch() on a data: URI is local (no
// network), so embedded guides open offline.
function openGuide(guide) {
  if (!guide) return;
  if (guide.blob) {
    const url = URL.createObjectURL(guide.blob);
    window.open(url, '_blank', 'noopener');
    setTimeout(() => URL.revokeObjectURL(url), 60000);
    return;
  }
  if (guide.url) return void window.open(guide.url, '_blank', 'noopener');
  if (!guide.dataUri) return;
  fetch(guide.dataUri)
    .then((r) => r.blob())
    .then((blob) => {
      const url = URL.createObjectURL(blob);
      window.open(url, '_blank', 'noopener');
      setTimeout(() => URL.revokeObjectURL(url), 60000);
    })
    .catch(() => {});
}

// ---- Disclaimer gate ---------------------------------------------------------
// A token that changes whenever a new/updated file is imported, so the traveler
// re-accepts per imported file.
const disclaimerToken = (d, trip) => (trip ? `${trip.id}|${d.validUntil || ''}` : `${d.client || ''}|${d.validFrom || ''}|${d.validUntil || ''}`);
const paragraphsHtml = (text) => text.split(/\n{2,}/).map((p) => `<p>${escapeHtml(p.trim()).replace(/\n/g, '<br>')}</p>`).join('');

function renderDisclaimer(dataset, itinerary, trip) {
  const text = resolveText('disclaimer', getLang(), dataset);
  const scroll = el('div', { class: 'disclaimer__scroll' });
  scroll.innerHTML = paragraphsHtml(text);
  const view = el('div', { class: 'lock' }, [
    el('img', { class: 'lock__logo', src: logoForTheme(), alt: BRAND.name, 'data-logo': true }),
    el('div', { class: 'disclaimer__kicker', 'data-i18n': 'disclaimer.kicker' }),
    scroll,
    el('button', {
      class: 'btn btn--primary',
      'data-i18n': 'disclaimer.accept',
      onclick: async () => {
        // Each trip's acceptance is kept, so switching trips doesn't ask again.
        const tokens = await getSetting('disclaimer.acceptedTokens', []);
        await setSetting('disclaimer.acceptedTokens', [...new Set([...tokens, disclaimerToken(dataset, trip)])].slice(-50));
        renderMap(dataset, itinerary, trip);
      },
    }),
  ]);
  clear(root).append(view);
  applyTranslations(view);
}

// ---- Route -------------------------------------------------------------------
async function startMap(dataset, itinerary, trip = null) {
  if (dataset && isExpired(dataset.validUntil)) {
    renderLock(dataset, trip, await listTrips());
    return;
  }
  if (trip && trip.gone) {
    renderLinkProblem('gone', null, trip, await listTrips());
    return;
  }
  if (dataset && resolveText('disclaimer', getLang(), dataset)) {
    const token = disclaimerToken(dataset, trip);
    // A file accepted in an older version of the app (its token had no trip) stays accepted.
    const before = await getSetting('disclaimer.acceptedToken', '');
    const accepted = (trip?.source === 'file' && before === disclaimerToken(dataset, null)) || (await getSetting('disclaimer.acceptedTokens', [])).includes(token);
    if (!accepted) {
      renderDisclaimer(dataset, itinerary, trip);
      return;
    }
  }
  renderMap(dataset, itinerary, trip);
}

/** Show the trip chosen on this phone (or the welcome screen). */
async function showActive() {
  const trip = await activeTrip();
  if (!trip) return renderWelcome();
  keepLinkInAddress(trip);
  const hasPlaces = trip.dataset && Array.isArray(trip.dataset.points);
  if (hasPlaces || trip.itinerary) await startMap(hasPlaces ? trip.dataset : null, trip.itinerary || null, trip);
  else renderWelcome();
}

/** Opened with a client link: fetched (first time) or shown from this phone. */
async function openLink(link) {
  const id = `link-${link.file}`;
  const here = await getTrip(id);
  if (here) {
    await setActiveTrip(id);
    await showActive();
    return;
  }
  renderLoading();
  const r = await fetchLink(link);
  if (r.status !== 'ok') return renderLinkProblem(r.status, () => openLink(link), null, await listTrips());
  await saveLinkTrip(link, r.dataset);
  await setActiveTrip(id);
  await suggestLang(r.dataset.language);
  await showActive();
}

/** Online: the link trips are fetched again; the one shown is redrawn if it changed. */
async function refreshInBackground() {
  if (navigator.onLine === false) return;
  const changed = await refreshLinkTrips().catch(() => []);
  const shown = await activeTrip();
  if (shown && changed.includes(shown.id)) {
    if (!document.querySelector('.drawer, .modal-backdrop')) await showActive();
    if (!shown.gone) toast(t('link.updated'), 'ok', 4500);
  }
}

// ---- Embed mode (website iframe: data passed in the URL fragment) ------------
function decodeData(s) {
  let b64 = s.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return JSON.parse(decodeURIComponent(escape(atob(b64))));
}
function embedDataset() {
  const m = (location.hash || '').match(/[#&]data=([^&]+)/);
  if (!m) return null;
  try {
    const result = validateClientFile(decodeData(m[1]));
    return result.ok ? result.data : null;
  } catch {
    return null;
  }
}

async function main() {
  linkManifest(); // first, before anything is awaited
  initTheme();
  await initI18n();
  await loadContent(); // agency-editable welcome/expiry/email text
  const embed = embedDataset();
  if (embed) {
    document.documentElement.classList.add('embed');
    // The iframe payload may carry the route too (combined file) — render both.
    const itin = embed.itinerary ? validateItinerary(embed.itinerary) : null;
    renderMap(embed, itin && itin.ok ? itin.data : null); // embedded map: skip welcome/import and the expiry lock
    return;
  }
  await adoptOldPlan();
  const link = linkInAddress();
  if (link) await openLink(link);
  else await showActive();
  refreshInBackground();
  // A second link opened in the same page (only the part after # changes, as in the
  // Home Screen app): start again with it, so it is added beside the trips already here.
  window.addEventListener('hashchange', () => {
    const next = linkInAddress();
    if (next && next.file !== link?.file) location.reload();
  });
}

main();
