// Карта вакансий в Mini App: те же вакансии, что в ленте (город, сфера, фильтры, «Рядом с домом»), метками на карте.
// Только в вебе (Telegram Mini App и сайт): библиотеку карты Leaflet берём с сайта (static/leaflet.js, её же грузит
// карта на страницах списков), подложка — тайлы OpenStreetMap с подписью «© OpenStreetMap» на карте.
// В приложениях из сторов кнопки «Карта» нет (MAP_SUPPORTED), там своя карта нужна отдельно.
// Одна метка — одно место (точка адреса) с числом вакансий, рядом стоящие собираются в кружок с суммой.
// Нажали на метку — список вакансий этого места, нажали на вакансию — её страница в приложении (onOpen).
// Дом из профиля и «Рядом со мной» только двигают карту: точки остаются на телефоне.
import { type ComponentRef, useEffect, useRef, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import type { Point } from './geo';
import * as i18n from './i18n';
import { Icon } from './icons';
import type { Colors } from './theme';
import type { Lang, Vacancy } from './types';

export const MAP_SUPPORTED = Platform.OS === 'web';

// Тот же адрес тайлов, что у сайта (vacante/site/build.py MAP_TILES)
const TILES = 'https://tile.openstreetmap.org/{z}/{x}/{y}.png';
// Mini App живёт на vacante.kz/app/, библиотека карты рядом, в /static/. При разработке на localhost — с сайта
const SITE = typeof location !== 'undefined' && /(^|\.)vacante\.kz$/.test(location.hostname) ? '' : 'https://vacante.kz';
/** Вакансий в окошке метки; остальные — кнопкой «Ещё N». */
const POPUP = 20;

const TEXT = {
  ru: {
    title: 'Вакансии на карте',
    back: 'Назад к ленте',
    onMap: (shown: number, total: number) =>
      shown === total ? `Все ${total} на карте` : `На карте ${shown} из ${total}: у остальных нет адреса`,
    none: 'У этих вакансий нет адреса на карте. Попробуйте другую сферу или уберите фильтры.',
    here: (n: number) => `По этому адресу: ${n}`,
    approx: 'Адрес примерный: середина улицы или микрорайона',
    more: (n: number) => `Ещё ${n}`,
    near: 'Рядом со мной',
    locating: 'Ищем, где вы…',
    home: 'Ваш дом',
    you: 'Вы здесь',
    locFailed: 'Не удалось узнать, где вы',
    failed: 'Не удалось загрузить карту. Проверьте интернет.',
    retry: 'Ещё раз',
    zoomIn: 'Приблизить',
    zoomOut: 'Отдалить',
  },
  kk: {
    title: 'Картадағы вакансиялар',
    back: 'Лентаға оралу',
    onMap: (shown: number, total: number) =>
      shown === total ? `${total} вакансияның бәрі картада` : `Картада ${total} вакансияның ${shown}: қалғандарында мекенжай жоқ`,
    none: 'Бұл вакансиялардың картада мекенжайы жоқ. Басқа саланы таңдаңыз немесе сүзгілерді алып тастаңыз.',
    here: (n: number) => `Осы мекенжайда: ${n}`,
    approx: 'Мекенжай шамамен: көшенің немесе шағын ауданның ортасы',
    more: (n: number) => `Тағы ${n}`,
    near: 'Маған жақын',
    locating: 'Қай жердесіз, іздеп жатырмыз…',
    home: 'Сіздің үйіңіз',
    you: 'Сіз осындасыз',
    locFailed: 'Қай жерде екеніңізді анықтай алмадық',
    failed: 'Картаны жүктей алмадық. Интернетті тексеріңіз.',
    retry: 'Қайталау',
    zoomIn: 'Жақындату',
    zoomOut: 'Алыстату',
  },
};

// Leaflet без типов: в приложении он только здесь, а пакет @types/leaflet ради одного экрана не тянем
type Leaflet = any; // eslint-disable-line @typescript-eslint/no-explicit-any
let loading: Promise<Leaflet> | null = null;

/** Библиотека карты с сайта: CSS и скрипт один раз на всё время работы приложения. */
function loadLeaflet(): Promise<Leaflet> {
  const w = window as unknown as { L?: Leaflet };
  if (w.L?.markerClusterGroup) return Promise.resolve(w.L);
  if (!loading) {
    loading = new Promise((resolve, reject) => {
      const css = document.createElement('link');
      css.rel = 'stylesheet';
      css.href = `${SITE}/static/leaflet.css`;
      document.head.appendChild(css);
      const style = document.createElement('style');
      style.textContent = PIN_CSS;
      document.head.appendChild(style);
      const script = document.createElement('script');
      script.src = `${SITE}/static/leaflet.js`;
      script.onload = () => (w.L ? resolve(w.L) : reject(new Error('no L')));
      script.onerror = reject;
      document.head.appendChild(script);
    }).catch((e) => {
      loading = null;
      throw e;
    }) as Promise<Leaflet>;
  }
  return loading;
}

// Метки как на сайте (vacante/site/static/style.css): число вакансий места, кружки с суммой, «🔥 Срочно» оранжевым
const PIN_CSS = `
.vm-pin-wrap{background:none;border:0}
.vm-pin{display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;background:#08758C;color:#fff;
  font:700 13px/1 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;border:2px solid #fff;box-shadow:0 1px 4px rgba(0,0,0,.4)}
.vm-pin.group{background:#1B2023;font-size:14px}
.vm-pin.hot{background:#C2410C}
.vm-pin.approx{border-style:dashed}
.vm-home{display:flex;align-items:center;justify-content:center;width:100%;height:100%;border-radius:50%;background:#fff;
  box-shadow:0 1px 4px rgba(0,0,0,.4);font-size:16px}
.vm-dark .leaflet-tile-pane{filter:invert(1) hue-rotate(180deg) brightness(.95) contrast(.9)}
.vm-dark .leaflet-bar a{background:#22292D;color:#F2F5F6;border-color:#323B40}
.vm-dark .leaflet-control-attribution{background:rgba(27,32,35,.8);color:#A3ADB3}
.vm-dark .leaflet-control-attribution a{color:#8AF0FF}
.vm-dark .vm-pin.group{background:#F2F5F6;color:#1B2023;border-color:#1B2023}
.leaflet-container{font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
`;

interface Place {
  lat: number;
  lon: number;
  approx: boolean;
  top: boolean;
  items: Vacancy[];
}

function placesOf(items: Vacancy[]): Place[] {
  const byKey = new Map<string, Place>();
  for (const v of items) {
    if (typeof v.lat !== 'number' || typeof v.lon !== 'number') continue;
    const key = `${v.lat.toFixed(4)},${v.lon.toFixed(4)}`;
    let p = byKey.get(key);
    if (!p) byKey.set(key, (p = { lat: v.lat, lon: v.lon, approx: !!v.approx, top: false, items: [] }));
    p.items.push(v);
    if (v.top) p.top = true;
  }
  return [...byKey.values()];
}

export function MapView(props: {
  items: Vacancy[];
  lang: Lang;
  c: Colors;
  home: Point | null;
  onOpen(v: Vacancy): void;
  onClose(): void;
  /** «Рядом со мной»: место телефона или причина, почему его нет. */
  locate(): Promise<Point | string>;
}) {
  const { items, lang, c, home, onClose } = props;
  const T = TEXT[lang];
  const box = useRef<ComponentRef<typeof View>>(null);
  const map = useRef<Leaflet>(null);
  const layer = useRef<Leaflet>(null);
  const fitted = useRef(false);
  const you = useRef<Leaflet>(null);
  const [state, setState] = useState<'loading' | 'ready' | 'failed'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [place, setPlace] = useState<Place | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  // Свежие колбэки для обработчиков Leaflet, которые создаются один раз
  const onOpen = useRef(props.onOpen);
  onOpen.current = props.onOpen;
  const places = placesOf(items);
  const shown = places.reduce((n, p) => n + p.items.length, 0);

  // Карта: создаётся один раз, когда загрузилась библиотека
  useEffect(() => {
    let alive = true;
    setState('loading');
    loadLeaflet().then(
      (L) => {
        if (!alive) return;
        const el = box.current as unknown as HTMLElement | null;
        if (!el || map.current) return setState('ready');
        const m = L.map(el, { zoomControl: false, minZoom: 4, maxZoom: 18 }).setView([48, 67], 5);
        L.control.zoom({ zoomInTitle: T.zoomIn, zoomOutTitle: T.zoomOut, position: 'bottomright' }).addTo(m);
        m.attributionControl.setPrefix('<a href="https://leafletjs.com" rel="noopener" target="_blank">Leaflet</a>');
        L.tileLayer(TILES, {
          maxZoom: 19,
          attribution: '© <a href="https://www.openstreetmap.org/copyright" rel="noopener" target="_blank">OpenStreetMap</a>',
        }).addTo(m);
        const group = L.markerClusterGroup({
          showCoverageOnHover: false,
          maxClusterRadius: 48,
          chunkedLoading: true,
          iconCreateFunction: (cluster: Leaflet) => {
            const n = cluster.getAllChildMarkers().reduce((sum: number, mk: Leaflet) => sum + mk.options.n, 0);
            const size = n < 10 ? 34 : n < 100 ? 40 : n < 1000 ? 48 : 56;
            return L.divIcon({ className: 'vm-pin-wrap', html: `<span class="vm-pin group">${n}</span>`, iconSize: [size, size] });
          },
        });
        m.addLayer(group);
        m.on('dragstart', () => setPlace(null));
        map.current = m;
        layer.current = group;
        // Окно выезжает снизу: размер карты меряем, когда оно встало на место
        setTimeout(() => m.invalidateSize(), 350);
        setState('ready');
      },
      () => alive && setState('failed'),
    );
    return () => {
      alive = false;
    };
  }, [attempt]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => map.current?.remove(), []);

  // Метки: заново при каждой смене ленты (фильтры, сфера, догрузка страниц)
  useEffect(() => {
    const L = (window as unknown as { L?: Leaflet }).L;
    const m = map.current, group = layer.current;
    if (state !== 'ready' || !L || !m || !group) return;
    group.clearLayers();
    const markers = places.map((p) => {
      const n = p.items.length;
      const size = n < 10 ? 30 : n < 100 ? 36 : 42;
      const icon = L.divIcon({
        className: 'vm-pin-wrap',
        html: `<span class="vm-pin${p.top ? ' hot' : ''}${p.approx ? ' approx' : ''}">${n}</span>`,
        iconSize: [size, size],
      });
      const mk = L.marker([p.lat, p.lon], { icon, n, keyboard: true, title: T.here(n) });
      mk.on('click', () => {
        // Одна вакансия — сразу её страница, несколько — список места под картой
        if (p.items.length === 1) onOpen.current(p.items[0]);
        else setPlace(p);
      });
      return mk;
    });
    group.addLayers(markers);
    if (!fitted.current && markers.length) {
      fitted.current = true;
      const lats = places.map((p) => p.lat).sort((a, b) => a - b);
      const lons = places.map((p) => p.lon).sort((a, b) => a - b);
      // Крайние 3% точек не берём: одна вакансия в пригороде отдаляла бы карту города до области
      const cut = places.length >= 30 ? Math.floor(places.length * 0.03) : 0;
      const bounds = L.latLngBounds([lats[cut], lons[cut]], [lats[lats.length - 1 - cut], lons[lons.length - 1 - cut]]);
      m.fitBounds(bounds, { padding: [24, 24], maxZoom: 15 });
    }
    // Догрузились ещё страницы: открытое место берём из новых, иначе дозагруженные вакансии по этому адресу не видны
    setPlace((p) => (p ? places.find((x) => x.lat === p.lat && x.lon === p.lon) ?? null : null));
  }, [state, items]); // eslint-disable-line react-hooks/exhaustive-deps

  // Дом из профиля — домиком на карте
  useEffect(() => {
    const L = (window as unknown as { L?: Leaflet }).L;
    const m = map.current;
    if (state !== 'ready' || !L || !m || !home) return;
    const icon = L.divIcon({ className: 'vm-pin-wrap', html: '<span class="vm-home">🏠</span>', iconSize: [30, 30] });
    const mk = L.marker([home.lat, home.lon], { icon, interactive: false, keyboard: false, title: T.home }).addTo(m);
    return () => void mk.remove();
  }, [state, home]); // eslint-disable-line react-hooks/exhaustive-deps

  // Тёмная тема: тайлы OSM светлые, инвертируем их
  useEffect(() => {
    const el = box.current as unknown as HTMLElement | null;
    el?.classList?.toggle('vm-dark', c.mode === 'dark');
  }, [c.mode, state]);

  const near = async () => {
    setBusy(true);
    setNote('');
    const r = await props.locate();
    setBusy(false);
    const L = (window as unknown as { L?: Leaflet }).L;
    if (typeof r === 'string' || !map.current || !L) return setNote(T.locFailed);
    const at = [r.lat, r.lon];
    if (you.current) you.current.setLatLng(at);
    else
      you.current = L.circleMarker(at, { radius: 8, weight: 3, color: '#fff', fillColor: '#1a73e8', fillOpacity: 1, interactive: false })
        .bindTooltip(T.you)
        .addTo(map.current);
    setPlace(null);
    map.current.setView(at, 14);
  };

  if (!MAP_SUPPORTED) return null;
  return (
    <SafeAreaView style={[styles.page, { backgroundColor: c.bg }]} edges={['top', 'bottom']}>
      <View style={styles.top}>
        <Pressable onPress={onClose} hitSlop={10} accessibilityRole="button" accessibilityLabel={T.back} style={styles.iconButton}>
          <Icon name="back" color={c.ink} />
        </Pressable>
        <View style={styles.titleBox}>
          <Text style={[styles.title, { color: c.ink }]} accessibilityRole="header">
            {T.title}
          </Text>
          <Text style={[styles.sub, { color: c.quiet }]}>{note || T.onMap(shown, items.length)}</Text>
        </View>
        <Pressable
          onPress={() => void near()}
          disabled={busy}
          accessibilityRole="button"
          style={[styles.near, { backgroundColor: c.card, borderColor: c.line }]}
        >
          <Icon name="pin" color={c.accent} size={16} />
          <Text style={[styles.nearText, { color: c.ink }]}>{busy ? T.locating : T.near}</Text>
        </Pressable>
      </View>
      <View style={styles.mapArea}>
        <View ref={box} style={[styles.map, { backgroundColor: c.line }]} />
        {state !== 'ready' ? (
          <View style={styles.overlay}>
            <Text style={[styles.sub, { color: c.quiet }]}>{state === 'failed' ? T.failed : i18n.t(lang, 'loading')}</Text>
            {state === 'failed' ? (
              <Pressable onPress={() => setAttempt((n) => n + 1)} accessibilityRole="button" style={[styles.near, { borderColor: c.line }]}>
                <Text style={[styles.nearText, { color: c.ink }]}>{T.retry}</Text>
              </Pressable>
            ) : null}
          </View>
        ) : !shown ? (
          <View style={[styles.empty, { backgroundColor: c.card }]}>
            <Text style={[styles.sub, { color: c.ink }]}>{T.none}</Text>
          </View>
        ) : null}
        {place ? (
          <View style={[styles.sheet, { backgroundColor: c.card, borderColor: c.line }]}>
            <View style={styles.sheetHead}>
              <View style={styles.titleBox}>
                <Text style={[styles.sheetTitle, { color: c.ink }]}>{T.here(place.items.length)}</Text>
                {place.approx ? <Text style={[styles.sub, { color: c.quiet }]}>{T.approx}</Text> : null}
              </View>
              <Pressable onPress={() => setPlace(null)} hitSlop={10} accessibilityRole="button" accessibilityLabel={i18n.t(lang, 'close')}>
                <Icon name="close" color={c.quiet} size={20} />
              </Pressable>
            </View>
            <PlaceList place={place} lang={lang} c={c} onOpen={(v) => onOpen.current(v)} />
          </View>
        ) : null}
      </View>
    </SafeAreaView>
  );
}

function PlaceList({ place, lang, c, onOpen }: { place: Place; lang: Lang; c: Colors; onOpen(v: Vacancy): void }) {
  const [all, setAll] = useState(false);
  const list = all ? place.items : place.items.slice(0, POPUP);
  return (
    <ScrollView style={styles.sheetList} contentContainerStyle={styles.sheetListInner}>
      {list.map((v) => {
        const pay = i18n.pay(v, lang);
        return (
          <Pressable key={v.id} onPress={() => onOpen(v)} accessibilityRole="button" style={[styles.row, { borderColor: c.line }]}>
            <Text style={[styles.rowTitle, { color: c.ink }]} numberOfLines={2}>
              {v.top ? '🔥 ' : ''}
              {i18n.title(v, lang)}
            </Text>
            <Text style={[styles.sub, { color: c.quiet }]} numberOfLines={1}>
              {[v.employer, pay].filter(Boolean).join(' · ')}
            </Text>
          </Pressable>
        );
      })}
      {!all && place.items.length > POPUP ? (
        <Pressable onPress={() => setAll(true)} accessibilityRole="button" style={styles.row}>
          <Text style={[styles.rowTitle, { color: c.accent }]}>{TEXT[lang].more(place.items.length - POPUP)}</Text>
        </Pressable>
      ) : null}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  top: { flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, paddingVertical: 8 },
  iconButton: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  titleBox: { flex: 1, minWidth: 0 },
  title: { fontSize: 18, fontWeight: '700' },
  sub: { fontSize: 13, lineHeight: 18 },
  near: { flexDirection: 'row', alignItems: 'center', gap: 6, borderWidth: 1.5, borderRadius: 999, paddingHorizontal: 12, paddingVertical: 8 },
  nearText: { fontSize: 14, fontWeight: '600' },
  mapArea: { flex: 1, position: 'relative' },
  map: { flex: 1 },
  overlay: { ...StyleSheet.absoluteFill, alignItems: 'center', justifyContent: 'center', gap: 12 },
  empty: { position: 'absolute', left: 12, right: 12, top: 12, borderRadius: 14, padding: 14 },
  sheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '55%',
    borderTopLeftRadius: 18,
    borderTopRightRadius: 18,
    borderWidth: 1,
    paddingHorizontal: 16,
    paddingTop: 12,
    zIndex: 1000,
  },
  sheetHead: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 4 },
  sheetTitle: { fontSize: 16, fontWeight: '700' },
  sheetList: { flexGrow: 0 },
  sheetListInner: { paddingBottom: 12 },
  row: { paddingVertical: 10, borderBottomWidth: StyleSheet.hairlineWidth },
  rowTitle: { fontSize: 16, fontWeight: '600' },
});
