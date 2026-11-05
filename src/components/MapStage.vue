<script setup>
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { fitArea } from '../lib/geo'

const props = defineProps({
  country: { type: Object, required: true },
  southSea: { type: Object, default: null },
  citySet: { type: Object, default: null },
  level: { type: String, default: 'country' },
  hoverProvince: { type: String, default: '' },
  hoverCity: { type: String, default: '' },
  pinnedCity: { type: String, default: '' },
  maskMode: { type: Boolean, default: false },
})

const emit = defineEmits(['hover-province', 'select-province', 'hover-city', 'select-city'])

const host = ref(null)
const svgEl = ref(null)
const size = ref({ w: 1280, h: 800 })
const settled = ref({ x: 0, y: 0, w: 1000, h: 620 })
const showCities = ref(false)
const reachable = typeof window !== 'undefined' && window.matchMedia
const reduceMotion = reachable
  ? window.matchMedia('(prefers-reduced-motion: reduce)').matches
  : false

let raf = 0
let resizeObs = null

const provinceFeatures = computed(() =>
  props.country.features.filter((f) => f.adcode && f.name),
)

const southSeaBox = computed(() => {
  if (!props.southSea) return '0 0 1 1'
  const b = props.southSea.bbox
  const padX = (b.maxX - b.minX) * 0.04
  const padY = (b.maxY - b.minY) * 0.04
  return `${b.minX - padX} ${b.minY - padY} ${b.maxX - b.minX + padX * 2} ${b.maxY - b.minY + padY * 2}`
})

const countryBounds = computed(() => props.country.bbox)

const insets = computed(() => {
  const narrow = size.value.w <= 900
  return {
    top: narrow ? 54 : 66,
    bottom: narrow ? 210 : 52,
    right: narrow ? 10 : 316,
    left: 6,
  }
})

const countryFit = computed(() =>
  fitArea(countryBounds.value, size.value.w, size.value.h, insets.value, 0.02),
)

const cityFit = computed(() => {
  if (!props.citySet) return countryFit.value
  return fitArea(props.citySet.bbox, size.value.w, size.value.h, insets.value, 0.05)
})

const activeFit = computed(() => (props.level === 'province' ? cityFit.value : countryFit.value))

// 城市标签字号按当前镜头的宽度换算成地图单位，保证屏幕上约 23px
const labelFont = computed(() => {
  const v = settled.value
  const pxPerUnit = size.value.w / v.w
  const targetPx = Math.min(24, Math.max(15, size.value.w * 0.0145))
  return Math.max(0.05, targetPx / pxPerUnit)
})

// 直辖市 / 特区的中心号牌牌面单独放大一点，屏幕约 120px 宽
const singleFont = computed(() => {
  const pxPerUnit = size.value.w / settled.value.w
  const targetPx = Math.min(44, Math.max(24, size.value.w * 0.021))
  return Math.max(0.1, targetPx / pxPerUnit)
})

// 小省份的简称字要按自身可用的横向空间缩小，避免「京」「沪」压到邻省
function abbrSize(f) {
  return Math.max(8, Math.min(34, (f.span || 0) * 0.62))
}

// 京津沪港澳面积太小，把字挑到邻近的水面上并拉一条引线
const CALLOUTS = {
  '120000': { dx: 22, dy: 3 },
  '310000': { dx: 24, dy: 12 },
  '810000': { dx: 22, dy: 26 },
  '820000': { dx: -16, dy: 30 },
}
const microSet = new Set(Object.keys(CALLOUTS))

// 小省份的字排在后面绘制，避免被邻省的大字盖住
const abbrFeatures = computed(() =>
  [...provinceFeatures.value].sort((a, b) => (a.span || 0) - (b.span || 0)),
)

const plainFeatures = computed(() => abbrFeatures.value.filter((f) => !microSet.has(f.adcode)))

const callouts = computed(() =>
  abbrFeatures.value
    .filter((f) => CALLOUTS[f.adcode])
    .map((f) => ({
      adcode: f.adcode,
      char: f.abbrChar,
      from: f.anchor,
      to: [f.anchor[0] + CALLOUTS[f.adcode].dx, f.anchor[1] + CALLOUTS[f.adcode].dy],
    })),
)

const labelLayout = computed(() => {
  const set = props.citySet
  if (!set || !set.features) return []
  const F = labelFont.value
  const chipH = F * 1.62
  const nameF = F * 0.92
  const gap = F * 0.3
  const list = set.features.map((f) => {
    const w1 = F * 2.55
    const w2 = (f.plate?.city?.length ?? 0) * nameF
    return {
      adcode: f.adcode,
      anchor: f.anchor,
      area: f.area,
      letter: f.plate?.letter ?? '',
      city: f.plate?.city ?? f.name,
      chipW: w1,
      chipH,
      nameF,
      nameW: w2,
      gap,
      blockW: Math.max(w1, w2),
      blockH: chipH + gap + nameF,
      hasPlate: Boolean(f.plate),
    }
  })

  const placed = []
  const out = []
  const overlaps = (a, b) =>
    Math.abs(a.x - b.x) < (a.w + b.w) / 2 + F * 0.35 &&
    Math.abs(a.y - b.y) < (a.h + b.h) / 2 + F * 0.35

  const sorted = [...list].sort((a, b) => b.area - a.area)
  for (const l of sorted) {
    if (!l.hasPlate) continue
    let y = l.anchor[1]
    let chosen = null
    for (let k = 0; k < 5; k++) {
      const dy = k === 0 ? 0 : (k % 2 ? 1 : -1) * Math.ceil(k / 2) * l.blockH * 0.92
      const cand = { x: l.anchor[0], y: y + dy, w: l.blockW, h: l.blockH }
      if (!placed.some((p) => overlaps(p, cand))) {
        chosen = cand
        break
      }
    }
    if (chosen) {
      placed.push(chosen)
      out.push({ ...l, x: chosen.x, y: chosen.y, hideName: false })
    } else {
      // 放不下名字时只保留号牌小块，避免高速路牌式的堆叠
      const chipOnly = { x: l.anchor[0], y: l.anchor[1], w: l.chipW, h: l.chipH }
      if (!placed.some((p) => overlaps(p, chipOnly))) {
        placed.push(chipOnly)
        out.push({ ...l, x: chipOnly.x, y: chipOnly.y, hideName: true })
      }
    }
  }
  return out
})

const showName = (l) =>
  !props.maskMode || props.hoverCity === l.adcode || props.pinnedCity === l.adcode ? !l.hideName : false

function applyView(v) {
  settled.value = v
  if (svgEl.value) {
    svgEl.value.setAttribute('viewBox', `${v.x} ${v.y} ${v.w} ${v.h}`)
  }
}

function animateTo(target, duration = 760) {
  cancelAnimationFrame(raf)
  if (reduceMotion || duration <= 0) {
    applyView(target)
    return Promise.resolve()
  }
  const from = { ...settled.value }
  const t0 = performance.now()
  const ease = (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2)
  return new Promise((resolve) => {
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / duration)
      const e = ease(p)
      const v = {
        x: from.x + (target.x - from.x) * e,
        y: from.y + (target.y - from.y) * e,
        w: from.w + (target.w - from.w) * e,
        h: from.h + (target.h - from.h) * e,
      }
      applyView(v)
      if (p < 1) raf = requestAnimationFrame(tick)
      else resolve()
    }
    raf = requestAnimationFrame(tick)
  })
}

let seq = 0
async function syncCamera(initial = false) {
  const my = ++seq
  if (props.level === 'province') {
    showCities.value = false
    await animateTo(cityFit.value, initial ? 0 : 820)
    if (my !== seq) return
    showCities.value = true
  } else {
    showCities.value = false
    await animateTo(countryFit.value, initial ? 0 : 900)
  }
}

watch(() => props.level, () => syncCamera())
watch(() => props.citySet, () => {
  if (props.level === 'province') syncCamera()
})

function measure() {
  const el = host.value
  if (!el) return
  const w = el.clientWidth || window.innerWidth
  const h = el.clientHeight || window.innerHeight
  size.value = { w, h }
  if (!initialDone) return
  animateTo(activeFit.value, 220)
}

let initialDone = false

onMounted(() => {
  const el = host.value
  if (el) {
    const w = el.clientWidth || window.innerWidth
    const h = el.clientHeight || window.innerHeight
    size.value = { w, h }
  }
  // 首屏：从更远处「降落」到中国地图
  const target = countryFit.value
  const wide = {
    x: target.x + target.w * 0.05,
    y: target.y + target.h * 0.06,
    w: target.w * 1.14,
    h: target.h * 1.14,
  }
  applyView(wide)
  requestAnimationFrame(() => {
    animateTo(target, reduceMotion ? 0 : 1300).then(() => {
      initialDone = true
    })
  })
  resizeObs = new ResizeObserver(measure)
  if (host.value) resizeObs.observe(host.value)
})

onBeforeUnmount(() => {
  cancelAnimationFrame(raf)
  resizeObs?.disconnect()
})
</script>

<template>
  <div ref="host" class="map-stage">
    <svg
      ref="svgEl"
      class="map-svg"
      preserveAspectRatio="xMidYMid meet"
      role="img"
      aria-label="中国车牌号牌代码地图"
    >
      <!-- 全国层 -->
      <g class="layer-country" :class="{ 'is-dim': level !== 'country' }">
        <g class="provinces">
          <path
            v-for="(p, i) in provinceFeatures"
            :key="p.adcode"
            class="province"
            :data-adcode="p.adcode"
            :class="{ active: hoverProvince === p.adcode, selected: citySet && citySet.adcode === p.adcode }"
            :d="p.path"
            fill-rule="evenodd"
            :style="{ '--i': i }"
            @mouseenter="emit('hover-province', p.adcode)"
            @mouseleave="emit('hover-province', '')"
            @click="emit('select-province', p.adcode)"
          />
        </g>
        <g class="abbrs" aria-hidden="true">
          <text
            v-for="(p, i) in plainFeatures"
            :key="'t' + p.adcode"
            class="abbr"
            :class="{ active: hoverProvince === p.adcode }"
            :x="p.anchor[0]"
            :y="p.anchor[1]"
            :font-size="abbrSize(p)"
            text-anchor="middle"
            dominant-baseline="central"
            :style="{ '--i': i }"
          >
            {{ p.abbrChar }}
          </text>
        </g>

        <g class="callouts" aria-hidden="true">
          <g v-for="(c, i) in callouts" :key="'c' + c.adcode">
            <line
              class="callout-line"
              :x1="c.from[0]"
              :y1="c.from[1]"
              :x2="c.to[0]"
              :y2="c.to[1]"
              :style="{ '--i': i }"
            />
            <text
              class="abbr callout"
              :class="{ active: hoverProvince === c.adcode }"
              :x="c.to[0]"
              :y="c.to[1]"
              font-size="16"
              text-anchor="middle"
              dominant-baseline="central"
              :style="{ '--i': i }"
            >
              {{ c.char }}
            </text>
          </g>
        </g>
      </g>

      <!-- 省层 -->
      <g class="layer-province" :class="{ 'is-on': level === 'province' }">
        <path
          v-for="(c, i) in citySet ? citySet.features : []"
          :key="c.adcode"
          class="city"
          :data-adcode="c.adcode"
          :class="{ hovered: hoverCity === c.adcode, pinned: pinnedCity === c.adcode }"
          :d="c.path"
          fill-rule="evenodd"
          :style="{ '--i': i }"
          @mouseenter="emit('hover-city', c.adcode)"
          @mouseleave="emit('hover-city', '')"
          @click="emit('select-city', c.adcode)"
        />

        <g v-if="showCities" class="labels">
          <g
            v-for="l in labelLayout"
            :key="l.adcode"
            class="city-label"
            :class="{ on: l.adcode === hoverCity || l.adcode === pinnedCity, dim: !showName(l) }"
            :transform="`translate(${l.x} ${l.y})`"
          >
            <rect
              class="chip"
              :x="-l.chipW / 2"
              :y="-l.blockH / 2"
              :width="l.chipW"
              :height="l.chipH"
              :rx="l.chipH * 0.18"
              fill="var(--chip-bg)"
              stroke="var(--chip-line)"
              vector-effect="non-scaling-stroke"
              stroke-width="1"
            />
            <text
              class="chip-text"
              x="0"
              :y="-l.blockH / 2 + l.chipH / 2"
              :font-size="l.nameF * 1.08"
              text-anchor="middle"
              dominant-baseline="central"
            >{{ citySet.abbr }}{{ l.letter }}</text>
            <text
              v-if="!l.hideName"
              class="name-text"
              :class="{ hide: !showName(l) }"
              x="0"
              :y="-l.blockH / 2 + l.chipH + l.gap + l.nameF * 0.62"
              :font-size="l.nameF"
              :stroke-width="l.nameF * 0.3"
              text-anchor="middle"
              dominant-baseline="central"
            >{{ l.city }}</text>
          </g>
        </g>

        <g v-if="citySet && citySet.single" class="single-label">
          <g class="city-label on" :transform="`translate(${citySet.labelAnchor[0]} ${citySet.labelAnchor[1]})`">
            <rect
              v-if="citySet.singleCode"
              class="chip"
              :x="-singleFont * 1.95"
              :y="-singleFont * 2.5"
              :width="singleFont * 3.9"
              :height="singleFont * 2.4"
              :rx="singleFont * 0.3"
              fill="var(--chip-bg)"
              stroke="var(--chip-line)"
              vector-effect="non-scaling-stroke"
              stroke-width="1.1"
            />
            <text
              v-if="citySet.singleCode"
              class="chip-text"
              x="0"
              :y="-singleFont * 1.28"
              :font-size="singleFont * 1.5"
              text-anchor="middle"
              dominant-baseline="central"
            >{{ citySet.singleCode }}</text>
            <text
              class="name-text"
              x="0"
              :y="singleFont * 0.62"
              :font-size="singleFont * (citySet.singleCode ? 1.05 : 1.7)"
              :stroke-width="singleFont * 0.3"
              text-anchor="middle"
              dominant-baseline="central"
            >{{ citySet.singleName }}</text>
          </g>
        </g>
      </g>
    </svg>

    <div v-if="level === 'country' && southSea" class="southsea" aria-hidden="true">
      <p>南海诸岛</p>
      <svg :viewBox="southSeaBox" preserveAspectRatio="xMidYMid meet">
        <path
          :d="southSea.path"
          fill-rule="evenodd"
          fill="var(--map-land)"
          stroke="var(--map-line)"
          stroke-width="1.4"
          vector-effect="non-scaling-stroke"
        />
      </svg>
    </div>
  </div>
</template>

<style scoped>
.map-stage {
  position: absolute;
  inset: 0;
  overflow: hidden;
  background: var(--bg);
}
.map-svg {
  width: 100%;
  height: 100%;
  display: block;
}

/* 全国省份 —— 扁平陆地 + hairline 描边 */
.province {
  fill: var(--map-land);
  stroke: var(--map-line);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  cursor: pointer;
  transition: fill 0.22s ease, stroke 0.22s ease;
  animation: provIn 0.9s cubic-bezier(0.22, 0.68, 0.24, 1) both;
  animation-delay: calc(var(--i) * 18ms);
}
.province:hover {
  fill: var(--map-land-hover);
}
.province.active {
  fill: var(--accent2-soft);
  stroke: var(--accent2);
}
.province.selected {
  stroke: var(--accent2);
}

.abbr {
  fill: var(--map-label);
  font-family: var(--font-display);
  letter-spacing: 0.06em;
  pointer-events: none;
  transition: fill 0.22s ease;
  animation: abbrIn 1s cubic-bezier(0.22, 0.68, 0.24, 1) both;
  animation-delay: calc(var(--i) * 18ms + 100ms);
}
.abbr.active {
  fill: var(--map-label-hover);
  paint-order: stroke;
  stroke: var(--accent2);
  stroke-width: 0.12em;
}
.callout-line {
  stroke: var(--line-strong);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  animation: abbrIn 1s ease 0.4s both;
}
.abbr.callout {
  fill: var(--muted);
}

.layer-country {
  transition: opacity 0.5s ease;
}
.layer-country.is-dim {
  opacity: 0;
  pointer-events: none;
}

.southsea {
  position: absolute;
  right: 340px;
  bottom: 96px;
  width: 86px;
  padding: 6px 6px 4px;
  border: 1px solid var(--line);
  border-radius: 6px;
  background: var(--panel);
  pointer-events: none;
  opacity: 1;
  animation: fadeIn 1.2s ease 0.5s both;
}
.southsea p {
  margin: 0 0 4px;
  font-family: var(--font-ui);
  font-size: 9px;
  letter-spacing: 0.16em;
  color: var(--muted);
  text-align: center;
}
.southsea svg {
  display: block;
  width: 100%;
  height: 172px;
}

@media (max-width: 900px) {
  .southsea {
    display: none;
  }
}

@keyframes fadeIn {
  from {
    opacity: 0;
  }
  to {
    opacity: 1;
  }
}

.layer-province {
  opacity: 0;
  transition: opacity 0.4s ease;
  pointer-events: none;
}
.layer-province.is-on {
  opacity: 1;
  pointer-events: auto;
}

.city {
  fill: var(--map-land);
  stroke: var(--map-line);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  cursor: pointer;
  transition: fill 0.2s ease, stroke 0.2s ease;
  animation: cityIn 0.7s cubic-bezier(0.22, 0.68, 0.24, 1) both;
  animation-delay: calc(var(--i) * 24ms);
}
.city.hovered,
.city.pinned {
  fill: var(--accent2-soft);
  stroke: var(--accent2);
}

.city-label {
  pointer-events: none;
  animation: labelIn 0.5s ease both;
}
.chip-text {
  fill: var(--chip-ink);
  font-family: var(--font-plate);
  letter-spacing: 0.02em;
}
.name-text {
  fill: var(--ink);
  font-family: var(--font-ui);
  paint-order: stroke;
  stroke: var(--bg);
  letter-spacing: 0.04em;
  transition: opacity 0.25s ease, fill 0.25s ease;
}
.name-text.hide {
  opacity: 0;
}
.city-label.on .chip {
  stroke: var(--accent2);
}
.city-label.on .name-text {
  fill: var(--accent2);
}

@keyframes provIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes abbrIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes cityIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
@keyframes labelIn {
  from { opacity: 0; }
  to { opacity: 1; }
}
</style>
