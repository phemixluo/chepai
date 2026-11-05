<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import MapStage from './components/MapStage.vue'
import { prepareGeo, project } from './lib/geo'
import { PROVINCES, REGION_ORDER } from './data/provinces'
import { CITY_PLATES } from './data/cityPlates'

const country = ref(null)
const southSea = ref(null)
const level = ref('country')
const selected = ref('')
const citySet = ref(null)
const hoverProvince = ref('')
const hoverCity = ref('')
const pinnedCity = ref('')
const maskMode = ref(false)
const loading = ref(false)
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
      kind: 'city',
      char: meta.abbr,
      letter: f.plate.letter,
      name: f.plate.city,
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
      kind: 'province',
      char: meta.abbr,
      letter: meta.type === 'region' ? '' : letters.length ? letters[0] : '?',
      name: meta.name,
      kicker: `${meta.region} · ${meta.name}`,
      title: `${meta.name} · ${meta.abbr}`,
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
        kind: 'hover',
        char: meta.abbr,
        letter: '?',
        name: meta.name,
        kicker: `${meta.region} · 省级行政区`,
        title: meta.name,
        meta: meta.note || (meta.letters ? `${meta.letters.length} 个字母代码 · 全市通用` : `${count} 座城市拥有独立代码 · 点击进入`),
      }
    }
  }
  return {
    key: 'idle',
    kind: 'idle',
    char: '中',
    letter: '国',
    name: '',
    kicker: 'PLATE ATLAS',
    title: '从地图开始',
    meta: `全国 ${totalCodes.value} 个号牌代码 · 点击省份展开城市`,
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
  const res = await fetch('/geo/100000.json')
  const json = await res.json()
  const prep = prepareGeo(json)
  const named = prep.features.filter((f) => f.name && PROVINCES[f.adcode])
  named.forEach((f) => {
    f.abbrChar = PROVINCES[f.adcode].abbr
  })
  country.value = { features: named, bbox: mainlandBounds(json) }
  southSea.value = prep.features.find((f) => !f.name) || null
}

async function loadProvince(adcode) {
  if (cache.has(adcode)) return cache.get(adcode)
  const res = await fetch(`/geo/${adcode}.json`)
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
  if (level.value === 'province') return
  const meta = PROVINCES[adcode]
  const feature = country.value?.features.find((f) => f.adcode === adcode)
  if (!meta || !feature) return
  hoverProvince.value = ''
  hoverCity.value = ''
  pinnedCity.value = ''
  history.replaceState(null, '', '#' + adcode)

  if (meta.type === 'municipality' || meta.type === 'region') {
    const code =
      meta.type === 'municipality' ? `${meta.abbr}${meta.letters[0]}` : adcode === '710000' ? '' : '粤Z'
    // 直辖市与特区用区界（更精细）作为底图，中心只保留一块号牌
    let prep = null
    if (adcode !== '710000') {
      loading.value = true
      try {
        prep = await loadProvince(adcode)
      } catch {
        prep = null
      } finally {
        loading.value = false
      }
    }
    const feats = prep ? prep.features : [feature]
    const bbox = prep ? prep.bbox : feature.bbox
    selected.value = adcode
    citySet.value = {
      adcode,
      abbr: meta.abbr,
      features: feats,
      bbox,
      single: true,
      labelAnchor: [(bbox.minX + bbox.maxX) / 2, (bbox.minY + bbox.maxY) / 2],
      singleCode: code,
      singleName: meta.type === 'municipality' ? `${meta.name}市` : meta.name,
    }
    level.value = 'province'
    return
  }

  loading.value = true
  try {
    let prep
    try {
      prep = await loadProvince(adcode)
    } catch {
      prep = null
    }
    if (!prep) {
      // 数据缺失时退化为单块边界，避免白屏
      selected.value = adcode
      citySet.value = {
        adcode,
        abbr: meta.abbr,
        features: [feature],
        bbox: feature.bbox,
        single: true,
        labelAnchor: feature.anchor,
        singleCode: `${meta.abbr}?`,
        singleName: meta.name,
      }
      level.value = 'province'
      return
    }
    selected.value = adcode
    citySet.value = { adcode, abbr: meta.abbr, features: prep.features, bbox: prep.bbox, single: false }
    level.value = 'province'
  } finally {
    loading.value = false
  }
}

function goBack() {
  if (level.value !== 'province') return
  level.value = 'country'
  selected.value = ''
  hoverCity.value = ''
  pinnedCity.value = ''
  history.replaceState(null, '', location.pathname + location.search)
  // 等镜头拉远结束再卸载省层，避免画面突变
  const leaving = citySet.value
  setTimeout(() => {
    if (level.value === 'country' && citySet.value === leaving) citySet.value = null
  }, 640)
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

onMounted(async () => {
  let saved = 'light'
  try {
    saved = localStorage.getItem('plate-atlas-theme') || 'light'
  } catch {
    /* ignore */
  }
  applyTheme(saved === 'dark' ? 'dark' : 'light')
  await loadCountry()
  const code = location.hash.slice(1)
  if (code && PROVINCES[code]) openProvince(code)
  window.addEventListener('keydown', onKey)
})
onBeforeUnmount(() => window.removeEventListener('keydown', onKey))
</script>

<template>
  <div class="app" :class="{ 'is-province': level === 'province' }">
    <div class="atmosphere" aria-hidden="true"></div>
    <div class="grain" aria-hidden="true"></div>

    <MapStage
      v-if="country"
      :country="country"
      :south-sea="southSea"
      :city-set="citySet"
      :level="level"
      :hover-province="hoverProvince"
      :hover-city="hoverCity"
      :pinned-city="pinnedCity"
      :mask-mode="maskMode"
      @hover-province="hoverProvince = $event"
      @select-province="openProvince"
      @hover-city="onHoverCity"
      @select-city="togglePin"
    />

    <header class="topbar">
      <div class="brand">
        <span class="brand-chip">车</span>
        <div class="brand-text">
          <h1>车牌地理</h1>
          <p>PLATE ATLAS · {{ totalCodes }} CODES</p>
        </div>
      </div>

      <nav class="crumbs" aria-label="层级导航">
        <button class="crumb" :class="{ current: level === 'country' }" @click="goBack">中国</button>
        <span v-if="selectedMeta" class="crumb-sep">/</span>
        <span v-if="selectedMeta" class="crumb current">{{ selectedMeta.name }}</span>
      </nav>

      <div class="top-actions">
        <button
          class="theme-toggle"
          :aria-label="theme === 'light' ? '切换为夜间模式' : '切换为日间模式'"
          :title="theme === 'light' ? '夜间模式' : '日间模式'"
          @click="toggleTheme"
        >
          <span class="theme-icon" :class="{ dark: theme === 'dark' }">
            <span class="theme-sun"></span>
            <span class="theme-moon"></span>
          </span>
          <span class="theme-label">{{ theme === 'light' ? '日间' : '夜间' }}</span>
        </button>

        <button
          class="mask-toggle"
          :class="{ off: level === 'country' }"
          :aria-pressed="maskMode"
          :disabled="level === 'country'"
          @click="maskMode = !maskMode"
        >
          <span class="mask-dot" :class="{ on: maskMode }"></span>
          <span class="mask-label">遮挡模式</span>
          <span class="mask-sub">HIDE NAMES</span>
        </button>
      </div>
    </header>

    <section class="hud" :class="'is-' + hud.kind">
      <div class="plate">
        <span class="plate-char">{{ hud.char }}</span>
        <span class="plate-letter" v-if="hud.letter" :class="{ ghost: hud.letter === '?' }">{{ hud.letter }}</span>
        <span class="plate-name" v-if="hud.name">{{ hud.name }}</span>
        <span class="plate-tag">CHN</span>
      </div>
      <div class="hud-body">
        <p class="hud-kicker">{{ hud.kicker }}</p>
        <h2 class="hud-title">{{ hud.title }}</h2>
        <p class="hud-meta">{{ hud.meta }}</p>
      </div>
      <div v-if="activeCity" class="hud-pin">
        点击卡片可锁定 / 再点一次取消
      </div>
    </section>

    <aside v-if="level === 'country' || (selectedMeta && selectedMeta.type !== 'region')" class="rail">
      <div class="rail-head">
        <div>
          <p class="rail-kicker">{{ level === 'country' ? '省份索引 / INDEX' : '号牌索引 / INDEX' }}</p>
          <h3 class="rail-title">
            {{ level === 'country' ? '省级行政区' : selectedMeta.abbr + ' · ' + selectedMeta.name }}
          </h3>
        </div>
        <button v-if="level === 'province'" class="rail-back" aria-label="返回全国" @click="goBack">←</button>
      </div>

      <div v-if="level === 'country'" class="rail-scroll dir">
        <section v-for="g in directory" :key="g.region" class="dir-group">
          <p class="dir-region">{{ g.region }}</p>
          <div class="dir-grid">
            <button
              v-for="it in g.items"
              :key="it.adcode"
              class="dir-item"
              :class="{ on: hoverProvince === it.adcode }"
              @mouseenter="hoverProvince = it.adcode"
              @mouseleave="hoverProvince = ''"
              @click="openProvince(it.adcode)"
            >
              <span class="dir-abbr">{{ it.abbr }}</span>
              <span class="dir-name">{{ it.name }}</span>
            </button>
          </div>
        </section>
      </div>

      <template v-else>
        <div class="rail-scroll">
          <button
            v-for="item in railItems"
            :key="item.key"
            class="code-item"
            :class="{ on: hoverCity === item.adcode || pinnedCity === item.adcode, inert: !item.adcode }"
            @mouseenter="item.adcode && onHoverCity(item.adcode)"
            @mouseleave="item.adcode && onHoverCity('')"
            @click="item.adcode && togglePin(item.adcode)"
          >
            <span class="code">{{ item.code }}</span>
            <span v-if="item.city" class="city" :class="{ masked: maskMode && hoverCity !== item.adcode }">
              {{ item.city }}
            </span>
          </button>
        </div>

        <p v-if="selectedMeta.type === 'municipality'" class="rail-note">
          直辖市字母按发牌顺序发放，全市通用，不对应具体区县。
        </p>
        <p v-else-if="blankCount" class="rail-note">
          另有 {{ blankCount }} 个县市与相邻地区共用号牌代码，未单列。
        </p>
      </template>
    </aside>

    <div v-if="level === 'country'" class="hint">
      点击省份 · 展开城市边界与号牌
    </div>
    <div v-else class="hint">
      悬停城市高亮 · 点击锁定 · Esc 返回
    </div>

    <transition name="fade">
      <div v-if="loading" class="loading">
        <span class="spinner"></span> 正在展开城市边界…
      </div>
    </transition>
  </div>
</template>

<style scoped>
.app {
  position: relative;
  height: 100%;
  overflow: hidden;
  background: var(--bg);
}

/* 背景：纸张 + 极淡网格 */
.atmosphere {
  position: absolute;
  inset: 0;
  background:
    radial-gradient(1100px 700px at 50% -8%, var(--bg-soft), transparent 60%),
    var(--bg);
}
.atmosphere::after {
  content: '';
  position: absolute;
  inset: 0;
  background-image:
    linear-gradient(var(--line) 1px, transparent 1px),
    linear-gradient(90deg, var(--line) 1px, transparent 1px);
  background-size: 88px 88px;
  opacity: 0.5;
  mask-image: radial-gradient(circle at 50% 42%, rgba(0, 0, 0, 0.55), transparent 82%);
}
.grain {
  position: absolute;
  inset: 0;
  pointer-events: none;
  opacity: var(--grain-opacity);
  mix-blend-mode: overlay;
  background-image: url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='180' height='180'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='3' stitchTiles='stitch'/%3E%3CfeColorMatrix type='saturate' values='0'/%3E%3C/filter%3E%3Crect width='180' height='180' filter='n' opacity='0.55'/%3E%3C/svg%3E");
}

/* 顶栏 */
.topbar {
  position: fixed;
  top: 0;
  left: 0;
  right: 0;
  height: 64px;
  padding: 0 28px;
  display: flex;
  align-items: center;
  justify-content: space-between;
  z-index: 12;
  pointer-events: none;
}
.topbar > * {
  pointer-events: auto;
}

.brand {
  display: flex;
  align-items: center;
  gap: 12px;
}
.brand-chip {
  width: 40px;
  height: 26px;
  display: grid;
  place-items: center;
  border-radius: 5px;
  font-family: var(--font-plate);
  font-size: 16px;
  font-weight: 700;
  color: var(--accent-ink);
  background: var(--accent);
}
.brand-text h1 {
  margin: 0;
  font-family: var(--font-display);
  font-size: 19px;
  font-weight: 600;
  letter-spacing: 0.14em;
  color: var(--ink);
}
.brand-text p {
  margin: 2px 0 0;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.2em;
  color: var(--muted);
}

.crumbs {
  display: flex;
  align-items: center;
  gap: 10px;
  font-size: 12px;
  letter-spacing: 0.08em;
  color: var(--muted);
}
.crumb {
  color: var(--muted);
  padding: 4px 2px;
  transition: color 0.2s ease;
}
.crumb:hover {
  color: var(--accent2);
}
.crumb.current {
  color: var(--ink);
  cursor: default;
  font-family: var(--font-display);
  letter-spacing: 0.12em;
}
.crumb-sep {
  opacity: 0.4;
}

.top-actions {
  display: flex;
  align-items: center;
  gap: 10px;
}

.theme-toggle,
.mask-toggle {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 13px;
  border: 1px solid var(--line-strong);
  border-radius: 999px;
  background: var(--panel);
  transition: border-color 0.2s ease, background 0.2s ease;
}
.theme-toggle:hover {
  border-color: var(--accent2);
}
.theme-icon {
  position: relative;
  width: 16px;
  height: 16px;
}
.theme-sun {
  position: absolute;
  inset: 0;
  border-radius: 50%;
  background: var(--accent2);
  transition: transform 0.3s ease, opacity 0.3s ease;
}
.theme-moon {
  position: absolute;
  inset: 1px;
  border-radius: 50%;
  background: transparent;
  box-shadow: inset -5px 0 0 var(--muted);
  opacity: 0;
  transform: scale(0.5);
  transition: transform 0.3s ease, opacity 0.3s ease;
}
.theme-icon.dark .theme-sun {
  transform: scale(0.4);
  opacity: 0;
}
.theme-icon.dark .theme-moon {
  opacity: 1;
  transform: scale(1);
}
.theme-label {
  font-size: 12px;
  letter-spacing: 0.1em;
  color: var(--ink);
}

.mask-toggle.off {
  opacity: 0.45;
  cursor: default;
}
.mask-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: var(--faint);
  transition: background 0.25s ease, box-shadow 0.25s ease;
}
.mask-dot.on {
  background: var(--accent);
}
.mask-label {
  font-size: 12px;
  letter-spacing: 0.1em;
  color: var(--ink);
}
.mask-sub {
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.16em;
  color: var(--muted);
}

/* HUD —— 深色舞台面板 */
.hud {
  position: fixed;
  left: 28px;
  bottom: 28px;
  width: 360px;
  padding: 22px 24px 20px;
  border-radius: 14px;
  border: 1px solid rgba(255, 255, 255, 0.08);
  background: var(--stage);
  color: var(--stage-ink);
  z-index: 10;
  animation: fadeUp 0.7s cubic-bezier(0.22, 0.68, 0.24, 1) 0.1s both;
}
.hud::after {
  content: '';
  position: absolute;
  top: 0;
  left: 0;
  right: 0;
  height: 3px;
  border-radius: 14px 14px 0 0;
  background: var(--accent);
}
.plate {
  display: inline-flex;
  align-items: center;
  gap: 12px;
  padding: 11px 16px;
  border-radius: 9px;
  background: var(--accent2);
}
.plate-char {
  font-family: var(--font-plate);
  font-weight: 700;
  font-size: 32px;
  line-height: 1;
  color: #fff;
}
.plate-letter {
  font-family: var(--font-plate);
  font-weight: 700;
  font-size: 34px;
  line-height: 1;
  color: #fff;
  letter-spacing: 0.02em;
}
.plate-letter.ghost {
  opacity: 0.6;
}
.plate-name {
  margin-left: 2px;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.1em;
  color: rgba(255, 255, 255, 0.96);
}
.plate-tag {
  margin-left: auto;
  font-family: var(--font-mono);
  font-size: 8px;
  letter-spacing: 0.2em;
  color: rgba(255, 255, 255, 0.62);
}
.hud-body {
  margin-top: 16px;
}
.hud-kicker {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 10px;
  letter-spacing: 0.28em;
  text-transform: uppercase;
  color: var(--accent);
}
.hud-title {
  margin: 7px 0 0;
  font-family: var(--font-display);
  font-size: 32px;
  font-weight: 500;
  letter-spacing: 0.06em;
  color: var(--stage-ink);
  line-height: 1.12;
}
.hud-meta {
  margin: 8px 0 0;
  font-size: 12px;
  letter-spacing: 0.06em;
  color: var(--stage-muted);
  line-height: 1.6;
}
.hud-pin {
  margin-top: 12px;
  font-size: 10px;
  letter-spacing: 0.1em;
  color: var(--accent);
}

/* 索引侧栏 */
.rail {
  position: fixed;
  top: 80px;
  right: 24px;
  bottom: 24px;
  width: 292px;
  display: flex;
  flex-direction: column;
  padding: 18px 16px 14px;
  border-radius: 14px;
  border: 1px solid var(--line);
  background: var(--panel);
  z-index: 11;
  animation: railIn 0.5s cubic-bezier(0.22, 0.68, 0.24, 1) both;
}
.rail-head {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 8px;
  padding-bottom: 14px;
  border-bottom: 1px solid var(--line);
}
.rail-kicker {
  margin: 0;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.22em;
  text-transform: uppercase;
  color: var(--accent2);
}
.rail-title {
  margin: 6px 0 0;
  font-family: var(--font-display);
  font-size: 22px;
  font-weight: 500;
  letter-spacing: 0.1em;
  color: var(--ink);
}
.rail-back {
  width: 30px;
  height: 30px;
  border-radius: 50%;
  border: 1px solid var(--line-strong);
  color: var(--muted);
  font-size: 13px;
  transition: all 0.2s ease;
  flex: none;
}
.rail-back:hover {
  border-color: var(--accent2);
  color: var(--accent2);
}

.rail-scroll {
  flex: 1;
  margin-top: 12px;
  padding-right: 4px;
  overflow-y: auto;
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 8px;
  align-content: start;
}
.code-item {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 6px;
  padding: 10px;
  border-radius: 10px;
  border: 1px solid var(--line);
  background: transparent;
  text-align: left;
  transition: border-color 0.18s ease, background 0.18s ease, color 0.18s ease;
}
.code-item:hover {
  border-color: var(--line-strong);
}
.code-item.on {
  border-color: var(--accent);
  background: var(--accent);
}
.code-item.inert {
  cursor: default;
}
.code {
  font-family: var(--font-plate);
  font-weight: 600;
  font-size: 14px;
  letter-spacing: 0.05em;
  color: var(--chip-ink);
  padding: 2px 7px;
  border-radius: 4px;
  background: var(--chip-bg);
  transition: background 0.18s ease, color 0.18s ease;
}
.code-item.on .code {
  background: transparent;
  color: var(--accent-ink);
}
.city {
  font-size: 11.5px;
  letter-spacing: 0.08em;
  color: var(--muted);
  transition: opacity 0.2s ease, color 0.18s ease;
}
.code-item.on .city {
  color: var(--accent-ink);
}
.city.masked {
  opacity: 0.28;
  filter: blur(2.5px);
}
.rail-note {
  margin: 12px 0 0;
  padding-top: 10px;
  border-top: 1px solid var(--line);
  font-size: 10.5px;
  line-height: 1.7;
  letter-spacing: 0.06em;
  color: var(--muted);
}

/* 全国省份索引 */
.rail-scroll.dir {
  display: block;
  padding-right: 6px;
}
.dir-group {
  margin-bottom: 14px;
}
.dir-region {
  margin: 0 0 6px;
  font-family: var(--font-mono);
  font-size: 9px;
  letter-spacing: 0.24em;
  text-transform: uppercase;
  color: var(--muted);
}
.dir-grid {
  display: grid;
  grid-template-columns: repeat(3, 1fr);
  gap: 2px;
}
.dir-item {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 3px 6px;
  border-radius: 6px;
  transition: background 0.18s ease;
}
.dir-item:hover,
.dir-item.on {
  background: var(--accent2-soft);
}
.dir-abbr {
  font-family: var(--font-display);
  font-size: 14px;
  width: 15px;
  text-align: center;
  color: var(--muted);
  transition: color 0.18s ease;
}
.dir-item:hover .dir-abbr,
.dir-item.on .dir-abbr {
  color: var(--accent2);
}
.dir-name {
  font-size: 10.5px;
  letter-spacing: 0.02em;
  color: var(--muted);
  white-space: nowrap;
  transition: color 0.18s ease;
}
.dir-item:hover .dir-name,
.dir-item.on .dir-name {
  color: var(--ink);
}

/* 底部提示 */
.hint {
  position: fixed;
  left: 50%;
  bottom: 26px;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 9px;
  font-family: var(--font-mono);
  font-size: 11px;
  letter-spacing: 0.16em;
  color: var(--muted);
  padding: 8px 16px;
  border-radius: 999px;
  border: 1px solid var(--line);
  background: var(--panel);
  z-index: 9;
  animation: fadeUp 0.8s ease 0.6s both;
}
.loading {
  position: fixed;
  top: 84px;
  left: 50%;
  transform: translateX(-50%);
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 9px 16px;
  border-radius: 999px;
  border: 1px solid var(--line-strong);
  background: var(--panel);
  font-size: 11px;
  letter-spacing: 0.12em;
  color: var(--ink);
  z-index: 20;
}
.spinner {
  width: 12px;
  height: 12px;
  border-radius: 50%;
  border: 1.5px solid var(--line-strong);
  border-top-color: var(--accent2);
  animation: spin 0.8s linear infinite;
}
@keyframes spin {
  to {
    transform: rotate(360deg);
  }
}
.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.25s ease;
}
.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

@media (max-width: 1080px) {
  .rail {
    width: 262px;
  }
}

@media (max-width: 900px) {
  .topbar {
    padding: 0 18px;
    height: 60px;
  }
  .crumbs {
    display: none;
  }
  .hud {
    left: 18px;
    right: 18px;
    width: auto;
    bottom: 18px;
    padding: 18px;
  }
  .plate-char,
  .plate-letter {
    font-size: 28px;
  }
  .hud-title {
    font-size: 26px;
  }
  .rail,
  .hint {
    display: none;
  }
}
</style>