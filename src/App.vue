<script setup>
import { computed, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import MapStage from './components/MapStage.vue'
import { prepareGeo, project } from './lib/geo'
import { PROVINCES, REGION_ORDER } from './data/provinces'
import { CITY_PLATES } from './data/cityPlates'

const country = shallowRef(null)
const southSea = shallowRef(null)
const level = ref('country')
const selected = ref('')
const citySet = shallowRef(null)
const hoverProvince = ref('')
const hoverCity = ref('')
const pinnedCity = ref('')
const maskMode = ref(false)
const opening = ref('')
const zoomEnabled = ref(true)
const showLoading = ref(false)
const countryError = ref(false)
const theme = ref('light')

const cache = new Map()

const selectedMeta = computed(() => PROVINCES[selected.value] || null)

const provinceCodes = computed(() => (selected.value ? CITY_PLATES[selected.value] || [] : []))

const totalCodes = computed(() => {
  let n = 0
  for (const key of Object.keys(CITY_PLATES)) n += CITY_PLATES[key].length
  for (const key of Object.keys(PROVINCES)) n += (PROVINCES[key].letters || []).length
  return n
})

const activeCity = computed(() => {
  if (!citySet.value) return null
  const id = pinnedCity.value || hoverCity.value
  if (!id) return null
  return citySet.value.features.find((f) => f.adcode === id && f.plate) || null
})

const blankCount = computed(() => {
  if (!citySet.value || citySet.value.single) return 0
  return citySet.value.features.filter((f) => !f.plate).length
})

const hud = computed(() => {
  const meta = selectedMeta.value
  if (activeCity.value && meta) {
    const f = activeCity.value
    return {
      key: 'c' + f.adcode,
      char: meta.abbr,
      letter: f.plate.letter,
      kicker: `${meta.name} · 号牌代码`,
      title: f.plate.city,
      meta: `${meta.abbr}${f.plate.letter} → ${f.name}`,
    }
  }
  if (meta) {
    const letters = meta.letters || []
    const count = provinceCodes.value.length
    const metaText = meta.note
      ? meta.note
      : letters.length
        ? `${meta.abbr}${letters[0]} — ${meta.abbr}${letters[letters.length - 1]} · 全市通用`
        : `${count} 座城市拥有独立代码`
    return {
      key: 'p' + selected.value,
      char: meta.abbr,
      letter: meta.type === 'region' ? '' : letters.length ? letters[0] : '?',
      kicker: `${meta.region} · ${meta.name}`,
      title: meta.name,
      meta: metaText,
    }
  }
  if (hoverProvince.value && country.value) {
    const f = country.value.features.find((x) => x.adcode === hoverProvince.value)
    const meta = PROVINCES[hoverProvince.value]
    if (f && meta) {
      const count = (CITY_PLATES[hoverProvince.value] || []).length
      return {
        key: hoverProvince.value,
        char: meta.abbr,
        letter: '?',
        kicker: `${meta.region} · 省级行政区`,
        title: meta.name,
        meta: meta.note || (meta.letters ? `${meta.letters.length} 个字母代码 · 全市通用` : `${count} 座城市拥有独立代码`),
      }
    }
  }
  return {
    key: 'idle',
    char: '中国',
    letter: '',
    kicker: '全国地图',
    title: '从地图开始',
    meta: '在地图或索引中选择省级行政区',
  }
})

const directory = computed(() => {
  const groups = REGION_ORDER.map((region) => ({ region, items: [] }))
  for (const [adcode, meta] of Object.entries(PROVINCES)) {
    const g = groups.find((x) => x.region === meta.region)
    if (g) g.items.push({ adcode, name: meta.name, abbr: meta.abbr })
  }
  return groups.filter((g) => g.items.length)
})

const railItems = computed(() => {
  const meta = selectedMeta.value
  if (!meta || meta.type === 'region') return []
  if (meta.type === 'municipality') {
    return meta.letters.map((l) => ({ key: 'm' + l, code: meta.abbr + l, city: '', adcode: '' }))
  }
  return provinceCodes.value.map((p) => ({
    key: p.adcode,
    code: meta.abbr + p.letter,
    city: p.city,
    adcode: p.adcode,
  }))
})

// 全国取景只用大陆与海南岛范围，南海诸岛单独做成角标 inset，
// 否则地图会被南端的岛礁拉长、主体变小。
function mainlandBounds(geojson) {
  const b = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity }
  const visit = (coords) => {
    if (typeof coords[0] === 'number') {
      const [lon, lat] = coords
      if (lat < 17.6) return
      const [x, y] = project(lon, lat)
      if (x < b.minX) b.minX = x
      if (y < b.minY) b.minY = y
      if (x > b.maxX) b.maxX = x
      if (y > b.maxY) b.maxY = y
      return
    }
    for (const c of coords) visit(c)
  }
  for (const f of geojson.features) {
    if (!f.properties?.name || !f.geometry) continue
    visit(f.geometry.coordinates)
  }
  return b
}

async function loadCountry() {
  countryError.value = false
  try {
    const res = await fetch('/geo/100000.json')
    if (!res.ok) throw new Error('地图数据加载失败')
    const json = await res.json()
    const prep = prepareGeo(json)
    const named = prep.features.filter((f) => f.name && PROVINCES[f.adcode])
    named.forEach((f) => {
      f.abbrChar = PROVINCES[f.adcode].abbr
    })
    country.value = { features: named, bbox: mainlandBounds(json) }
    southSea.value = prep.features.find((f) => !f.name) || null

    const code = location.hash.slice(1)
    if (code && PROVINCES[code]) openProvince(code)
  } catch {
    countryError.value = true
  }
}

async function loadProvince(adcode) {
  if (cache.has(adcode)) return cache.get(adcode)
  const res = await fetch(`/geo/${adcode}.json`)
  if (!res.ok) throw new Error('省级地图数据加载失败')
  const json = await res.json()
  const prep = prepareGeo(json, { skip: ['460300'] })
  const plates = Object.fromEntries(provinceCodesFor(adcode).map((p) => [p.adcode, p]))
  prep.features.forEach((f) => {
    f.plate = plates[f.adcode] || null
  })
  cache.set(adcode, prep)
  return prep
}

function provinceCodesFor(adcode) {
  return CITY_PLATES[adcode] || []
}

async function openProvince(adcode) {
  if (level.value === 'province' || opening.value) return
  const meta = PROVINCES[adcode]
  const feature = country.value?.features.find((f) => f.adcode === adcode)
  if (!meta || !feature) return

  opening.value = adcode
  const timer = setTimeout(() => { showLoading.value = true }, 350)
  let prep = null
  try {
    if (adcode !== '710000') prep = await loadProvince(adcode)
  } catch {
    // 地图数据缺失时使用全国图的省级轮廓
  } finally {
    clearTimeout(timer)
    showLoading.value = false
    opening.value = ''
  }

  const bbox = prep?.bbox || feature.bbox
  const single = meta.type === 'municipality' || meta.type === 'region' || !prep
  const view = { adcode, abbr: meta.abbr, features: prep?.features || [feature], bbox, single }
  if (single) {
    view.labelAnchor = prep
      ? [(bbox.minX + bbox.maxX) / 2, (bbox.minY + bbox.maxY) / 2]
      : feature.anchor
    view.singleCode = {
      municipality: meta.letters ? meta.abbr + meta.letters[0] : '',
      region: adcode === '710000' ? '' : '粤Z',
    }[meta.type] ?? `${meta.abbr}?`
    view.singleName = meta.type === 'municipality' ? `${meta.name}市` : meta.name
  }

  hoverProvince.value = ''
  hoverCity.value = ''
  pinnedCity.value = ''
  selected.value = adcode
  citySet.value = view
  level.value = 'province'
  history.replaceState(null, '', '#' + adcode)
}

function goBack() {
  if (level.value !== 'province') return
  level.value = 'country'
  selected.value = ''
  hoverCity.value = ''
  pinnedCity.value = ''
  history.replaceState(null, '', location.pathname + location.search)
}

function togglePin(adcode) {
  const f = citySet.value?.features.find((x) => x.adcode === adcode)
  if (!f || !f.plate) return
  pinnedCity.value = pinnedCity.value === adcode ? '' : adcode
}

function onHoverCity(adcode) {
  hoverCity.value = adcode
}

function onKey(e) {
  if (e.key === 'Escape') goBack()
}

function applyTheme(t) {
  theme.value = t
  document.documentElement.setAttribute('data-theme', t)
  try {
    localStorage.setItem('plate-atlas-theme', t)
  } catch {
    /* ignore */
  }
}

function toggleTheme() {
  applyTheme(theme.value === 'light' ? 'dark' : 'light')
}

onMounted(() => {
  let saved = 'light'
  try {
    saved = localStorage.getItem('plate-atlas-theme') || 'light'
  } catch {
    /* ignore */
  }
  applyTheme(saved === 'dark' ? 'dark' : 'light')
  loadCountry()
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="app">
    <header class="topbar">
      <div class="brand">
        <span class="brand-chip" aria-hidden="true">牌</span>
        <div>
          <h1>车牌地理</h1>
          <p>全国 {{ totalCodes }} 个号牌代码</p>
        </div>
      </div>

      <nav class="crumbs" aria-label="地图层级">
        <button v-if="selectedMeta" class="crumb" @click="goBack">← 全国地图</button>
        <span v-else class="crumb current" aria-current="page">全国地图</span>
        <template v-if="selectedMeta">
          <span aria-hidden="true">/</span>
          <span class="crumb current" aria-current="page">{{ selectedMeta.name }}</span>
        </template>
      </nav>

      <div class="top-actions">
        <button
          v-if="selectedMeta && !citySet.single"
          class="control"
          :aria-pressed="maskMode"
          @click="maskMode = !maskMode"
        >
          <span class="mask-dot" aria-hidden="true"></span>
          遮挡地名
        </button>
        <button
          class="control theme-toggle"
          :aria-label="theme === 'light' ? '切换为夜间模式' : '切换为日间模式'"
          @click="toggleTheme"
        >
          <span class="theme-icon" :class="{ night: theme === 'dark' }" aria-hidden="true"></span>
          {{ theme === 'light' ? '日间' : '夜间' }}
        </button>
      </div>
    </header>

    <main class="workspace">
      <section class="map-card" aria-label="号牌地图">
        <div class="map-canvas" :aria-busy="!country && !countryError || Boolean(opening)">
          <MapStage
            v-if="country"
            :country="country"
            :south-sea="southSea"
            :city-set="citySet"
            :level="level"
            :zoom-enabled="zoomEnabled"
            :hover-province="hoverProvince"
            :hover-city="hoverCity"
            :pinned-city="pinnedCity"
            :mask-mode="maskMode"
            @hover-province="hoverProvince = $event"
            @select-province="openProvince"
            @hover-city="onHoverCity"
            @select-city="togglePin"
          />
          <button class="control zoom-toggle" :aria-pressed="zoomEnabled" @click="zoomEnabled = !zoomEnabled">
            <span class="mask-dot" aria-hidden="true"></span>缩放动画
          </button>
          <Transition name="fade">
            <div v-if="showLoading || !country" class="map-status" role="status">
              <template v-if="countryError">
                全国地图加载失败
                <button class="control" @click="loadCountry">重试</button>
              </template>
              <template v-else>
                <span class="spinner" aria-hidden="true"></span>
                {{ opening ? '正在加载' + PROVINCES[opening].name + '地图' : '正在加载全国地图' }}
              </template>
            </div>
          </Transition>
        </div>

        <div class="hud">
          <div :key="hud.key" class="hud-content">
            <div class="plate" :class="{ blank: hud.letter === '?' }">
              <span>{{ hud.char }}{{ hud.letter }}</span>
            </div>
            <div class="hud-body">
              <p class="hud-kicker">{{ hud.kicker }}</p>
              <h2>{{ hud.title }}</h2>
              <p class="hud-meta">{{ hud.meta }}</p>
            </div>
          </div>
          <button
            v-if="pinnedCity"
            class="control unpin"
            @click="togglePin(pinnedCity)"
          >取消锁定</button>
        </div>
      </section>

      <aside class="rail" aria-label="地图索引">
        <div class="rail-head">
          <div>
            <h2>{{ selectedMeta ? selectedMeta.name + '号牌索引' : '省份索引' }}</h2>
            <p v-if="level === 'country'">按地区查找</p>
            <p v-else-if="!citySet.single">点击城市可锁定号牌</p>
            <p v-else-if="selectedMeta.type === 'municipality'">全市通用</p>
          </div>
          <button v-if="selectedMeta" class="control rail-back" aria-label="返回全国地图" @click="goBack">← 全国</button>
        </div>

        <div v-if="level === 'country'" class="rail-scroll dir" aria-label="按地区浏览省份">
          <section v-for="g in directory" :key="g.region" class="dir-group">
            <h3>{{ g.region }}</h3>
            <div class="dir-grid">
              <button
                v-for="it in g.items"
                :key="it.adcode"
                class="dir-item"
                :class="{ on: hoverProvince === it.adcode || opening === it.adcode }"
                :disabled="!country"
                @mouseenter="hoverProvince = it.adcode"
                @mouseleave="hoverProvince = ''"
                @focus="hoverProvince = it.adcode"
                @blur="hoverProvince = ''"
                @click="openProvince(it.adcode)"
              >
                <span class="dir-abbr">{{ it.abbr }}</span>
                <span class="dir-name">{{ it.name }}</span>
              </button>
            </div>
          </section>
        </div>

        <div v-else class="rail-scroll code-list">
          <component
            :is="item.adcode ? 'button' : 'div'"
            v-for="item in railItems"
            :key="item.key"
            class="code-item"
            :class="{ on: item.adcode && (hoverCity === item.adcode || pinnedCity === item.adcode) }"
            :aria-pressed="item.adcode ? pinnedCity === item.adcode : undefined"
            @mouseenter="item.adcode && onHoverCity(item.adcode)"
            @mouseleave="item.adcode && onHoverCity('')"
            @focus="item.adcode && onHoverCity(item.adcode)"
            @blur="item.adcode && onHoverCity('')"
            @click="item.adcode && togglePin(item.adcode)"
          >
            <span class="code">{{ item.code }}</span>
            <span v-if="item.city" class="city-name" :class="{ masked: maskMode && hoverCity !== item.adcode && pinnedCity !== item.adcode }">
              {{ item.city }}
            </span>
          </component>

          <p v-if="selectedMeta.type === 'municipality'" class="rail-note">
            字母按发牌顺序分配，全市通用。
          </p>
          <p v-else-if="selectedMeta.type === 'region'" class="rail-note">{{ selectedMeta.note }}</p>
          <p v-else-if="blankCount" class="rail-note">
            另有 {{ blankCount }} 个县市与相邻地区共用号牌代码。
          </p>
        </div>
      </aside>
    </main>
  </div>
</template>

<style scoped>
.app {
  width: min(100%, 1680px);
  height: 100%;
  height: 100dvh;
  margin-inline: auto;
  display: grid;
  grid-template-rows: auto minmax(0, 1fr);
  padding: 0 clamp(18px, 3vw, 48px) clamp(16px, 3vw, 32px);
}

.topbar {
  min-height: 76px;
  display: grid;
  grid-template-columns: 1fr auto 1fr;
  align-items: center;
  gap: 16px;
}

.brand,
.top-actions,
.crumbs {
  display: flex;
  align-items: center;
  gap: 10px;
}

.brand-chip {
  display: grid;
  place-items: center;
  width: 42px;
  height: 30px;
  flex: none;
  border: 1px solid var(--chip-line);
  border-radius: 5px;
  background: var(--chip-bg);
  color: var(--chip-ink);
  font-family: var(--font-plate);
  font-weight: 700;
}

.brand h1 {
  margin: 0;
  font: 700 20px/1.1 var(--font-display);
  letter-spacing: 0.06em;
  white-space: nowrap;
}

.brand p,
.rail-head p {
  margin: 5px 0 0;
  color: var(--muted);
  font-size: 11px;
  white-space: nowrap;
}

.crumbs {
  font-size: 13px;
  color: var(--muted);
  white-space: nowrap;
}

.crumb {
  padding: 6px 4px;
  color: var(--muted);
}

button.crumb:hover,
.crumb.current {
  color: var(--ink);
}

.crumb.current {
  font-weight: 650;
}

.top-actions {
  justify-content: flex-end;
}

.control {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 7px;
  min-height: 34px;
  padding: 5px 11px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel);
  color: var(--ink);
  font-size: 12px;
  white-space: nowrap;
  transition: background 150ms ease, border-color 150ms ease;
}

.control:hover,
.control[aria-pressed='true'] {
  border-color: var(--accent);
  background: var(--accent-soft);
}

.mask-dot,
.theme-icon {
  flex: none;
  width: 10px;
  height: 10px;
  border: 1px solid var(--muted);
  border-radius: 50%;
}

.control[aria-pressed='true'] .mask-dot,
.theme-icon {
  background: var(--accent);
  border-color: var(--accent);
}

.theme-icon.night {
  background: transparent;
  border: none;
  box-shadow: inset -4px -2px 0 var(--accent);
}

.workspace {
  min-height: 0;
  display: grid;
  grid-template-columns: minmax(0, 1fr) clamp(266px, 24vw, 324px);
  gap: 16px;
}

.map-card,
.rail {
  min-width: 0;
  min-height: 0;
  border: 1px solid var(--line);
  border-radius: 14px;
  background: var(--panel);
  box-shadow: var(--shadow-soft);
}

.map-card {
  display: grid;
  grid-template-rows: minmax(0, 1fr) auto;
  overflow: hidden;
}

.map-canvas {
  position: relative;
  background-color: var(--map-water);
  background-image: radial-gradient(circle, var(--map-grid) 1px, transparent 1px);
  background-size: 24px 24px;
  background-position: center;
}

.hud {
  display: flex;
  align-items: center;
  gap: 10px;
  min-width: 0;
  padding: 12px 16px;
  border-top: 1px solid var(--line);
}

.hud-content {
  flex: 1;
  min-width: 0;
  display: grid;
  grid-template-columns: 96px minmax(0, 1fr);
  align-items: center;
  gap: 15px;
  animation: information-in 160ms ease both;
}

.plate {
  position: relative;
  display: grid;
  place-items: center;
  height: 45px;
  border-radius: 6px;
  border: 1px solid var(--chip-line);
  box-shadow: inset 0 0 0 2px var(--chip-bg), inset 0 0 0 3px var(--plate-rim);
  background: var(--chip-bg);
  color: var(--chip-ink);
  font: 700 26px/1 var(--font-plate);
  letter-spacing: 0.09em;
}

.plate.blank {
  color: var(--plate-rim);
}

.plate::before,
.plate::after {
  content: '';
  position: absolute;
  top: 7px;
  width: 4px;
  height: 2px;
  border-radius: 2px;
  background: var(--plate-rim);
}

.plate::before { left: 8px; }
.plate::after { right: 8px; }

.hud h2 {
  margin: 3px 0;
  font: 700 19px/1.15 var(--font-display);
}

.hud-kicker,
.hud-meta {
  margin: 0;
  font-size: 11px;
  line-height: 1.45;
  color: var(--muted);
}

.hud-meta {
  min-height: 2.9em;
}

.rail {
  display: flex;
  flex-direction: column;
  overflow: hidden;
}

.rail-head {
  display: flex;
  justify-content: space-between;
  align-items: center;
  gap: 10px;
  min-height: 67px;
  padding: 10px 15px;
  border-bottom: 1px solid var(--line);
}

.rail-head h2 {
  margin: 0;
  font: 700 16px/1.3 var(--font-display);
}

.rail-scroll {
  flex: 1;
  min-height: 0;
  padding: 13px 12px 15px;
  overflow: auto;
  overscroll-behavior: contain;
  scrollbar-width: thin;
  scrollbar-color: var(--line-strong) transparent;
}

.dir-group + .dir-group { margin-top: 12px; }

.dir-group h3 {
  margin: 0 3px 5px;
  color: var(--muted);
  font-size: 11px;
  font-weight: 650;
  letter-spacing: 0.06em;
}

.dir-grid,
.code-list {
  display: grid;
  grid-template-columns: repeat(2, minmax(0, 1fr));
  align-content: start;
  gap: 4px;
}

.dir-item,
.code-item {
  min-width: 0;
  min-height: 33px;
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 4px 6px;
  border: 1px solid transparent;
  border-radius: 7px;
  text-align: left;
  transition: background 150ms ease, border-color 150ms ease;
}

.dir-item:disabled { cursor: default; }

.dir-item.on,
.code-item.on {
  border-color: var(--line-strong);
  background: var(--accent-soft);
}

.dir-abbr,
.code {
  display: inline-grid;
  place-items: center;
  flex: none;
  min-width: 24px;
  min-height: 23px;
  padding: 2px 4px;
  border-radius: 4px;
  background: var(--accent-soft);
  color: var(--accent);
  font: 650 13px/1 var(--font-plate);
}

.dir-item.on .dir-abbr,
.code-item.on .code {
  background: var(--chip-bg);
  color: var(--chip-ink);
}

.dir-name,
.city-name {
  min-width: 0;
  font-size: 12px;
  line-height: 1.35;
  overflow-wrap: anywhere;
}

.city-name {
  transition: opacity 140ms ease;
}

.city-name.masked { opacity: 0; }

.code-list { gap: 5px; }

.code-item {
  min-height: 39px;
  border-color: var(--line);
}

.rail-note {
  grid-column: 1 / -1;
  margin: 8px 3px 0;
  color: var(--muted);
  font-size: 12px;
  line-height: 1.65;
}

.zoom-toggle {
  position: absolute;
  top: 8px;
  left: 8px;
  min-height: 28px;
  font-size: 11px;
}

.map-status {
  position: absolute;
  top: 12px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 8px;
  max-width: calc(100% - 24px);
  padding: 7px 12px;
  border: 1px solid var(--line);
  border-radius: 8px;
  background: var(--panel);
  color: var(--ink);
  font-size: 12px;
  white-space: nowrap;
}

.spinner {
  width: 12px;
  height: 12px;
  border: 2px solid var(--line);
  border-top-color: var(--accent);
  border-radius: 50%;
  animation: spin 650ms linear infinite;
}

@keyframes information-in {
  from { opacity: 0.55; }
  to { opacity: 1; }
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.fade-enter-active,
.fade-leave-active { transition: opacity 150ms ease; }
.fade-enter-from,
.fade-leave-to { opacity: 0; }

@media (min-width: 1200px) {
  .dir-grid { grid-template-columns: repeat(3, minmax(0, 1fr)); }
}

@media (max-width: 760px) {
  .app {
    padding: 0 12px 12px;
  }

  .topbar {
    min-height: 60px;
    grid-template-columns: auto 1fr;
  }

  .crumbs { display: none; }

  .workspace {
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: minmax(0, 1fr) clamp(124px, 29dvh, 250px);
    gap: 10px;
  }

  .rail-head {
    min-height: 46px;
    padding: 6px 12px;
  }

  .rail-head p { display: none; }

  .dir-grid,
  .code-list {
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 104px), 1fr));
  }

  .hud {
    padding: 9px 11px;
  }

  .hud-content {
    grid-template-columns: 69px minmax(0, 1fr);
    gap: 9px;
  }

  .plate {
    height: 38px;
    font-size: 21px;
  }

  .hud h2 { font-size: 16px; }
  .rail-scroll { padding: 9px; }
}

@media (max-width: 370px) {
  .topbar,
  .top-actions { gap: 5px; }
  .brand { gap: 6px; }
  .brand h1 { font-size: 16px; }
  .brand-chip { width: 32px; }
  .control { padding-inline: 7px; }
}

@media (max-height: 520px) and (max-width: 760px) {
  .workspace { grid-template-rows: minmax(0, 1fr) 106px; }
  .topbar { min-height: 48px; }
}
</style>
