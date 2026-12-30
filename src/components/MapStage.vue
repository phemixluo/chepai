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
  zoomEnabled: { type: Boolean, default: true },
  maskMode: { type: Boolean, default: false },
})

const emit = defineEmits(['hover-province', 'select-province', 'hover-city', 'select-city'])

const host = ref(null)
const countryLayer = ref(null)
const countryLabels = ref(null)
const provinceLayer = ref(null)
const provinceLabels = ref(null)
const inset = ref(null)
const size = ref({ w: 1280, h: 800 })
const moving = ref(false)
let animations = []
let pendingFrame = 0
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
  const pad = size.value.w < 560 ? 13 : 28
  return { top: pad, right: pad, bottom: pad, left: pad }
})

const countryFit = computed(() =>
  fitArea(countryBounds.value, size.value.w, size.value.h, insets.value, 0.02),
)

const cityFit = computed(() => {
  if (!props.citySet) return countryFit.value
  return fitArea(props.citySet.bbox, size.value.w, size.value.h, insets.value, 0.05)
})


// 标签按省级取景计算，避免动画每帧重排
const labelFont = computed(() => {
  const pxPerUnit = size.value.w / cityFit.value.w
  const targetPx = Math.min(19, Math.max(13, size.value.w * 0.022))
  return Math.max(0.05, targetPx / pxPerUnit)
})

// 直辖市和特区使用较大的中心号牌
const singleFont = computed(() => {
  const pxPerUnit = size.value.w / cityFit.value.w
  const targetPx = Math.min(34, Math.max(20, size.value.w * 0.031))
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
  if (!set || set.single) return []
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

function viewBox(fit) {
  return [fit.x, fit.y, fit.w, fit.h].join(' ')
}

function stopZoom() {
  cancelAnimationFrame(pendingFrame)
  for (const animation of animations) animation.cancel()
  animations = []
  moving.value = false
}

function zoom(level) {
  stopZoom()
  if (!props.zoomEnabled || !props.citySet) return

  const country = countryFit.value
  const city = cityFit.value
  const { w, h } = size.value
  const ratio = country.w / city.w
  const duration = Math.min(1050, 760 + 65 * Math.log(ratio))
  const timing = { duration, direction: level === 'province' ? 'normal' : 'reverse' }

  // 两张图各自按最终分辨率绘制。用同一组屏幕坐标对齐轮廓，交给浏览器合成缩放。
  const countryFrames = []
  const cityFrames = []
  const x = (city.x + city.w / 2 - country.x) / country.w * w
  const y = (city.y + city.h / 2 - country.y) / country.h * h
  for (let i = 0; i <= 60; i++) {
    const time = i / 60
    const t = time * time * (3 - 2 * time)
    const scale = ratio ** t
    const cx = x + (w / 2 - x) * t
    const cy = y + (h / 2 - y) * t
    countryFrames.push({
      transform: `translate(${cx - x * scale}px, ${cy - y * scale}px) scale(${scale})`,
      opacity: Math.min(1, Math.max(0, (0.79 - time) / 0.29)),
    })
    cityFrames.push({
      transform: `translate(${cx - w / 2 * scale / ratio}px, ${cy - h / 2 * scale / ratio}px) scale(${scale / ratio})`,
      opacity: Math.min(1, Math.max(0, (time - 0.25) / 0.25)),
    })
  }

  moving.value = true
  const fadeOut = [{ opacity: 1 }, { opacity: 0, offset: 0.14 }, { opacity: 0 }]
  animations = [
    countryLayer.value.animate(countryFrames, timing),
    provinceLayer.value.animate(cityFrames, timing),
    countryLabels.value.animate(fadeOut, timing),
    provinceLabels.value.animate([{ opacity: 0 }, { opacity: 0, offset: 0.82 }, { opacity: 1 }], timing),
  ]
  if (inset.value) animations.push(inset.value.animate(fadeOut, timing))
  const current = animations
  // 先绘制起始帧，让新挂载的城市路径完成布局后再开始计时。
  for (const animation of current) {
    animation.pause()
    animation.currentTime = 0
  }
  pendingFrame = requestAnimationFrame(() => {
    pendingFrame = requestAnimationFrame(() => {
      for (const animation of current) animation.play()
    })
  })
  animations[0].onfinish = () => {
    if (current === animations) stopZoom()
  }
}

watch(() => props.level, zoom, { flush: 'post' })
watch(() => props.zoomEnabled, stopZoom)

function measure() {
  const el = host.value
  if (!el?.clientWidth || !el.clientHeight) return
  const w = el.clientWidth
  const h = el.clientHeight
  if (size.value.w !== w || size.value.h !== h) {
    stopZoom()
    size.value = { w, h }
  }
}

onMounted(() => {
  measure()
  resizeObs = new ResizeObserver(measure)
  resizeObs.observe(host.value)
})

onBeforeUnmount(() => {
  stopZoom()
  resizeObs?.disconnect()
})
</script>

<template>
  <div ref="host" class="map-stage" :class="{ moving, detailed: level === 'province' }" role="img" aria-label="中国车牌号牌代码地图">
    <div ref="countryLayer" class="sheet national">
      <svg class="map-svg" :viewBox="viewBox(countryFit)">
        <g class="provinces">
          <path
            v-for="p in provinceFeatures"
            :key="p.adcode"
            class="province"
            :data-adcode="p.adcode"
            :class="{ active: hoverProvince === p.adcode || (level === 'province' && citySet?.adcode === p.adcode) }"
            :d="p.path"
            fill-rule="evenodd"
            @mouseenter="emit('hover-province', p.adcode)"
            @mouseleave="emit('hover-province', '')"
            @click="emit('select-province', p.adcode)"
          />
        </g>
      </svg>
    </div>
    <svg ref="countryLabels" class="map-svg national captions" :viewBox="viewBox(countryFit)">
        <g aria-hidden="true">
          <g class="abbrs">
            <text
              v-for="p in plainFeatures"
              :key="'t' + p.adcode"
              class="abbr"
              :class="{ active: hoverProvince === p.adcode }"
              :x="p.anchor[0]"
              :y="p.anchor[1]"
              :font-size="abbrSize(p)"
              text-anchor="middle"
              dominant-baseline="central"
            >
              {{ p.abbrChar }}
            </text>
          </g>

          <g class="callouts">
            <g v-for="c in callouts" :key="'c' + c.adcode">
              <line
                class="callout-line"
                :x1="c.from[0]"
                :y1="c.from[1]"
                :x2="c.to[0]"
                :y2="c.to[1]"
              />
              <text
                class="abbr callout"
                :class="{ active: hoverProvince === c.adcode }"
                :x="c.to[0]"
                :y="c.to[1]"
                font-size="16"
                text-anchor="middle"
                dominant-baseline="central"
              >
                {{ c.char }}
              </text>
            </g>
          </g>
        </g>
    </svg>

    <div ref="provinceLayer" class="sheet regional">
      <svg class="map-svg" :viewBox="viewBox(cityFit)">
        <path
          v-for="c in citySet ? citySet.features : []"
          :key="c.adcode"
          class="city"
          :data-adcode="c.adcode"
          :class="{ hovered: hoverCity === c.adcode, pinned: pinnedCity === c.adcode }"
          :d="c.path"
          fill-rule="evenodd"
          @mouseenter="emit('hover-city', c.adcode)"
          @mouseleave="emit('hover-city', '')"
          @click="emit('select-city', c.adcode)"
        />

      </svg>
    </div>
    <svg ref="provinceLabels" class="map-svg regional captions labels" :viewBox="viewBox(cityFit)">
        <g>
          <g v-if="citySet && !citySet.single">
            <g
              v-for="l in labelLayout"
              :key="l.adcode"
              class="city-label"
              :class="{ on: l.adcode === hoverCity || l.adcode === pinnedCity }"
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

          <g v-else-if="citySet?.single">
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

    <div v-if="southSea" v-show="size.w >= 530 && size.h >= 325" ref="inset" class="southsea national" aria-hidden="true">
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
}
.map-svg {
  width: 100%;
  height: 100%;
  display: block;
}
.province,
.city {
  fill: var(--map-land);
  stroke: var(--map-line);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  transition: fill 150ms ease, stroke 150ms ease;
}
.province,
.city {
  cursor: pointer;
}
.province.active,
.city.hovered,
.city.pinned {
  fill: var(--map-active);
  stroke: var(--accent);
}
.abbr {
  fill: var(--map-label);
  font-family: var(--font-display);
  font-weight: 600;
  pointer-events: none;
  transition: fill 150ms ease;
}
.abbr.active,
.abbr.callout.active {
  fill: var(--accent);
}
.callout-line {
  stroke: var(--map-line);
  stroke-width: 1;
  vector-effect: non-scaling-stroke;
  pointer-events: none;
}
.abbr.callout {
  fill: var(--muted);
}
.sheet,
.captions {
  position: absolute;
  inset: 0;
  transform-origin: 0 0;
}
.captions,
.moving .sheet,
.detailed .national,
.map-stage:not(.detailed) .regional {
  pointer-events: none;
}
.detailed .national,
.map-stage:not(.detailed) .regional {
  opacity: 0;
}
.moving .sheet {
  will-change: transform, opacity;
}
.chip-text {
  fill: var(--chip-ink);
  font-family: var(--font-plate);
  font-weight: 650;
}
.name-text {
  fill: var(--ink);
  font-family: var(--font-ui);
  paint-order: stroke;
  stroke: var(--map-water);
  letter-spacing: 0.04em;
  transition: opacity 150ms ease, fill 150ms ease;
}
.name-text.hide { opacity: 0; }
.city-label.on .chip { stroke: var(--accent); }
.city-label.on .name-text { fill: var(--accent); }

.southsea {
  position: absolute;
  right: 11px;
  bottom: 11px;
  width: 55px;
  padding: 6px 4px;
  border: 1px solid var(--line);
  border-radius: 7px;
  background: var(--panel);
  pointer-events: none;
}
.southsea p {
  margin: 0 0 3px;
  color: var(--muted);
  font-size: 9px;
  text-align: center;
}
.southsea svg {
  display: block;
  width: 100%;
  height: 76px;
}
</style>
