// Карта вакансий на странице списка. Грузится, только когда человек нажал «На карте» (list.html), вместе с Leaflet
// (static/leaflet.js). Вакансии те же, что нашлись бы списком: поиск, фильтры и сортировку считает list.html и отдаёт
// сюда в update(). Одна метка — одно место (точка адреса), на ней число вакансий; рядом стоящие места собираются
// в кружок с суммой. Под картой — вакансии той части карты, что на экране.
// Подложка — тайлы OpenStreetMap (адрес в data-tiles из build.MAP_TILES), подпись «© OpenStreetMap» всегда на карте.
// «Рядом со мной» берёт место у браузера и только двигает карту: место не сохраняется и никуда не уходит.
// На карте города остальные города стоят метками с числом вакансий (map-cities в list.html): нажатие — их карта.
(function () {
  'use strict';
  const L = window.L;
  const STEP = 20; // карточек под картой за раз
  const POPUP = 15; // карточек в окошке метки, остальные списком под картой
  let map = null, layer = null, box = null, T = {}, hits = [], fitted = false, focus = null, place = null, shown = STEP;
  let you = null;
  const $ = (id) => document.getElementById(id);
  const fill = (text, values) => text.replace(/\{(\w+)\}/g, (_, k) => values[k]);

  // Кнопка «Рядом со мной»: значок метки (design-system/vacante/MASTER.md — без эмодзи) и подпись
  const PIN = '<svg class="i" viewBox="0 0 24 24" aria-hidden="true"><path d="M20 10c0 5-5.5 10.2-7.4 11.8a1 1 0 0 1-1.2 0C9.5 20.2 4 15 4 10a8 8 0 0 1 16 0"/><circle cx="12" cy="10" r="3"/></svg>';
  function nearLabel(button) {
    button.innerHTML = PIN;
    button.append(` ${T.near}`);
  }

  // Метка места: число вакансий; «🔥 Срочно» среди них — оранжевая, примерная точка — с пунктиром
  function pinIcon(p) {
    const n = p.items.length;
    const size = n < 10 ? 30 : n < 100 ? 36 : 42;
    return L.divIcon({
      className: 'pin-wrap',
      html: `<span class="pin${p.top ? ' hot' : ''}${p.approx ? ' approx' : ''}">${n}</span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    });
  }
  function clusterIcon(cluster) {
    const n = cluster.getAllChildMarkers().reduce((sum, m) => sum + m.options.n, 0);
    const size = n < 10 ? 34 : n < 100 ? 40 : n < 1000 ? 48 : 56;
    return L.divIcon({
      className: 'pin-wrap',
      html: `<span class="pin group">${n}</span>`,
      iconSize: [size, size],
      iconAnchor: [size / 2, size / 2],
    });
  }

  // Другой город на карте города: название и сколько там вакансий, нажатие открывает его карту.
  // Метка размером 0×0, а подпись сдвинута на половину своей ширины: так центр подписи стоит в центре города
  function cityIcon(c) {
    const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);
    return L.divIcon({
      className: 'city-wrap',
      html: `<span class="city-pin">${esc(c.name)}${c.n == null ? '' : ` <b>${c.n}</b>`}</span>`,
      iconSize: [0, 0],
    });
  }
  function addCities() {
    const data = $('map-cities');
    if (!data) return;
    // Города уже по убыванию вакансий: при наложении подписей остаётся город, где их больше
    const marks = JSON.parse(data.textContent).map((c) =>
      L.marker(c.at, { icon: cityIcon(c), keyboard: true, title: fill(T.city, { city: c.name }), zIndexOffset: -1000 })
        .on('click', () => location.assign(c.url))
        .addTo(map));
    map.on('zoomend', () => declutter(marks));
    declutter(marks);
  }

  // Карта всей страны мелкая, и подписи соседних городов (Костанай, Кокшетау, Петропавловск) налезают друг на друга:
  // прячем подпись, которая задевает уже показанную. Спрятанная появляется, когда карту приблизят
  function declutter(marks) {
    const els = marks.map((m) => m.getElement()).filter(Boolean);
    els.forEach((el) => { el.style.display = ''; });
    const boxes = els.map((el) => el.firstElementChild.getBoundingClientRect());
    const kept = [];
    boxes.forEach((r, i) => {
      const hit = kept.some((k) => r.left < k.right + 4 && r.right + 4 > k.left && r.top < k.bottom + 4 && r.bottom + 4 > k.top);
      if (hit) els[i].style.display = 'none';
      else kept.push(r);
    });
  }

  // Вакансии с одной точкой — одно место, в порядке списка (сначала «🔥 Срочно», дальше как отсортировано)
  function places(list) {
    const byKey = new Map();
    for (const d of list) {
      const key = `${d.lat},${d.lon}`;
      let p = byKey.get(key);
      if (!p) byKey.set(key, (p = { lat: d.lat, lon: d.lon, approx: d.approx, top: false, items: [] }));
      p.items.push(d);
      if (d.html.startsWith('<a class="card top')) p.top = true;
    }
    return [...byKey.values()];
  }

  // Рамка, в которую попадают почти все точки: крайние 3% с каждой стороны не берём, иначе одна вакансия
  // в пригороде (или ошибка адреса) отдаляет карту города до области
  // Список по всей стране (главная, «Подработка и смены») — это несколько городов: тогда берём все точки
  function bounds(list) {
    const all = L.latLngBounds(list.map((d) => [d.lat, d.lon]));
    if (list.length < 30) return all;
    const lats = list.map((d) => d.lat).sort((a, b) => a - b), lons = list.map((d) => d.lon).sort((a, b) => a - b);
    const lo = Math.floor(list.length * 0.03), hi = Math.ceil(list.length * 0.97) - 1;
    const core = L.latLngBounds([lats[lo], lons[lo]], [lats[hi], lons[hi]]);
    return core.getEast() - core.getWest() > 3 ? all : core;
  }
  function fit() {
    if (hits.length) map.fitBounds(bounds(hits), { padding: [24, 24], maxZoom: 15 });
  }

  function popup(p) {
    const head = `<p class="pop-head">${fill(T.here, { n: p.items.length })}</p>` +
      (p.approx ? `<p class="pop-note">${T.approx}</p>` : '');
    const rest = p.items.length > POPUP
      ? `<button type="button" class="pop-rest">${fill(T.rest, { n: p.items.length - POPUP })}</button>` : '';
    return `${head}<div class="pop-list">${p.items.slice(0, POPUP).map((d) => d.html).join('')}</div>${rest}`;
  }
  function openPlace(p, marker) {
    // Сверху отступ побольше: окошко не должно заезжать под кнопку «Рядом со мной». На телефоне карта уже 350 точек,
    // и окошко шириной 320 с полями вылезало бы за правый край: берём ширину карты минус отступы
    const width = Math.max(200, Math.min(320, map.getSize().x - 64));
    marker.bindPopup(popup(p), { maxWidth: width, minWidth: Math.min(240, width), autoPanPaddingTopLeft: [16, 64],
      autoPanPaddingBottomRight: [16, 16],
      className: 'map-pop' }).openPopup();
    const rest = marker.getPopup().getElement().querySelector('.pop-rest');
    if (rest) rest.addEventListener('click', () => {
      place = p;
      shown = STEP;
      drawArea();
      $('map-head').scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  }

  // Список под картой: вакансии той части карты, что на экране, или одного места после «Ещё N — списком»
  function drawArea() {
    if (!map) return;
    const area = map.getBounds();
    const inside = place ? place.items : hits.filter((d) => area.contains([d.lat, d.lon]));
    $('map-head').textContent = inside.length ? fill(place ? T.here : T.inArea, { n: inside.length }) : T.none;
    $('map-all').hidden = !!inside.length && !place;
    $('map-all').textContent = place ? T.back : $('map-all').dataset.label;
    $('map-list').innerHTML = inside.slice(0, shown).map((d) => d.html).join('');
    $('map-more').hidden = inside.length <= shown;
  }

  function locate(button) {
    const note = $('map-note'), before = note.textContent;
    if (!navigator.geolocation) return void (note.textContent = T.locFailed);
    button.disabled = true;
    button.textContent = T.locating;
    navigator.geolocation.getCurrentPosition((pos) => {
      button.disabled = false;
      nearLabel(button);
      const at = [pos.coords.latitude, pos.coords.longitude];
      if (you) you.setLatLng(at);
      else you = L.circleMarker(at, { radius: 8, weight: 3, color: '#fff', fillColor: '#1a73e8', fillOpacity: 1, interactive: false })
        .bindTooltip(T.you, { permanent: false }).addTo(map);
      place = null;
      map.setView(at, 14);
      note.textContent = `${before} ${T.private}`;
    }, () => {
      button.disabled = false;
      nearLabel(button);
      note.textContent = T.locFailed;
    }, { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
  }

  function open(el, focusId) {
    box = el;
    T = JSON.parse($('map-texts').textContent);
    if (focusId) focus = focusId;
    if (map) return void map.invalidateSize();
    map = L.map($('map'), { zoomControl: false, minZoom: 4, maxZoom: 18 }).setView([48.0, 67.0], 5);
    L.control.zoom({ zoomInTitle: T.zoomIn, zoomOutTitle: T.zoomOut }).addTo(map);
    map.attributionControl.setPrefix('<a href="https://leafletjs.com" rel="noopener" target="_blank">Leaflet</a>');
    L.tileLayer(box.dataset.tiles, {
      maxZoom: 19,
      attribution: '© <a href="https://www.openstreetmap.org/copyright" rel="noopener" target="_blank">OpenStreetMap</a>',
    }).addTo(map);
    // Места ближе нескольких метров друг к другу не расходятся и на самом крупном масштабе: тогда нажатие на кружок
    // раскладывает их веером (spiderfy)
    layer = L.markerClusterGroup({
      showCoverageOnHover: false, maxClusterRadius: 48, chunkedLoading: true,
      iconCreateFunction: clusterIcon,
    });
    map.addLayer(layer);
    addCities();
    map.on('moveend', () => { if (!place) { shown = STEP; drawArea(); } });
    map.on('dragstart zoomstart', () => { if (place) { place = null; shown = STEP; } });
    // «Рядом со мной» поверх карты, справа сверху
    const Near = L.Control.extend({
      onAdd() {
        const b = L.DomUtil.create('button', 'near-me');
        b.type = 'button';
        nearLabel(b);
        L.DomEvent.disableClickPropagation(b);
        b.addEventListener('click', () => locate(b));
        return b;
      },
    });
    new Near({ position: 'topright' }).addTo(map);
    const all = $('map-all');
    all.dataset.label = all.textContent;
    all.addEventListener('click', () => {
      if (place) place = null;
      else fit();
      shown = STEP;
      drawArea();
    });
    $('map-more').addEventListener('click', () => { shown += STEP; drawArea(); });
  }

  function update(list) {
    if (!map) return;
    const total = list.length;
    hits = list.filter((d) => d.lat !== null && d.lon !== null);
    place = null;
    shown = STEP;
    layer.clearLayers();
    const markers = places(hits).map((p) => {
      const m = L.marker([p.lat, p.lon], { icon: pinIcon(p), n: p.items.length, keyboard: true,
        title: fill(T.here, { n: p.items.length }) });
      m.on('click', () => openPlace(p, m));
      m.place = p;
      return m;
    });
    layer.addLayers(markers);
    $('map-note').textContent = hits.length === total ? fill(T.allOnMap, { total })
      : fill(T.onMap, { shown: hits.length, total });
    if (!fitted && hits.length) {
      fitted = true;
      fit();
    }
    // Пришли со страницы вакансии («На карте»): её место крупно и сразу открыто
    if (focus) {
      const m = markers.find((x) => x.place.items.some((d) => d.html.includes(`/v/${focus}/"`)));
      focus = null;
      if (m) {
        map.setView(m.getLatLng(), 16);
        layer.zoomToShowLayer(m, () => openPlace(m.place, m));
      }
    }
    drawArea();
  }

  window.vacanteMap = { open, update };
})();
