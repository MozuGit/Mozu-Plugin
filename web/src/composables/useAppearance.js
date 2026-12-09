import { computed, reactive, watch } from 'vue'

// 面板外观偏好：主题配色、圆角与动效

const STORAGE_KEY = 'mozu:panel:appearance:v1'

export const THEME_PRESETS = [
  {
    id: 'brand',
    name: '启明',
    description: '启智蓝 · 明亮浅色',
    mode: 'light',
    swatches: ['#FFFFFF', '#F5F7FA', '#2F80ED', '#F2994A'],
    tokens: {
      '--lg-bg': '#FFFFFF',
      '--lg-surface': '#F5F7FA',
      '--lg-surface-strong': '#FFFFFF',
      '--lg-surface-weak': '#FFFFFF',
      '--lg-surface-solid': '#FFFFFF',
      '--lg-line': '#E5E9F0',
      '--lg-line-soft': '#EFF3F8',
      '--lg-hairline': '#EFF3F8',
      '--lg-text': '#1F2D3D',
      '--lg-text-secondary': '#6B7A8F',
      '--lg-text-muted': '#A0AAB8',
      '--lg-brand-ink': '#1B5FC4',
      '--lg-accent': '#F2994A',
      '--lg-accent-ink': '#3A2208',
      '--lg-ok-bg': '#E9F7EF',
      '--lg-ok-fg': '#1E7A46',
      '--lg-warn-bg': '#FDF0E5',
      '--lg-warn-fg': '#A85A1A',
      '--lg-danger-bg': '#FDECEC',
      '--lg-danger-fg': '#A62B2B',
      '--lg-neutral-bg': '#F5F7FA',
      '--lg-neutral-fg': '#5F6E82',
      '--lg-info-bg': '#EAF2FD',
      '--lg-info-fg': '#1B5FC4',
      '--lg-overlay': 'rgba(16, 22, 40, 0.42)',
      '--lg-shadow': '0 1px 2px rgba(16, 22, 40, 0.04), 0 10px 30px rgba(16, 22, 40, 0.06)',
      '--lg-shadow-strong': '0 18px 48px rgba(16, 22, 40, 0.16)',
      '--lg-aurora-cyan': '86, 204, 242',
      '--lg-aurora-blue': '47, 128, 237',
      '--lg-aurora-violet': '27, 95, 196',
      '--lg-aurora-pink': '242, 153, 74',
      '--lg-aurora-mint': '39, 174, 96',
      '--lg-icon-tile-bg': 'linear-gradient(135deg, #E3EEFD, #E4F5EA)',
      '--lg-icon-tile-ink': '#1F2D3D',
      '--lg-icon-tile-border': 'rgba(255, 255, 255, 0.72)'
    },
    primary: '#2F80ED',
    primaryDeep: '#1B5FC4',
    onPrimary: '#FFFFFF'
  },
  {
    id: 'starry',
    name: '星穹',
    description: '星夜紫 · 柔和浅色',
    mode: 'light',
    swatches: ['#F6F4FB', '#FFFFFF', '#6C4DFF', '#FF6FB5'],
    tokens: {
      '--lg-bg': '#F6F4FB',
      '--lg-surface': '#FFFFFF',
      '--lg-surface-strong': '#FFFFFF',
      '--lg-surface-weak': '#F1ECFA',
      '--lg-surface-solid': '#FFFFFF',
      '--lg-line': '#E8E1F5',
      '--lg-line-soft': '#F2EDFB',
      '--lg-hairline': '#F2EDFB',
      '--lg-text': '#1B1736',
      '--lg-text-secondary': '#5B5679',
      '--lg-text-muted': '#9A94B7',
      '--lg-brand-ink': '#5A3BE0',
      '--lg-accent': '#FF6FB5',
      '--lg-accent-ink': '#2A0A18',
      '--lg-ok-bg': '#E6F8F4',
      '--lg-ok-fg': '#1F7A68',
      '--lg-warn-bg': '#FFF1DD',
      '--lg-warn-fg': '#9A611A',
      '--lg-danger-bg': '#FFE9EF',
      '--lg-danger-fg': '#A62B4A',
      '--lg-neutral-bg': '#F3F1F8',
      '--lg-neutral-fg': '#6B6580',
      '--lg-info-bg': '#EAEEFF',
      '--lg-info-fg': '#4A4EC0',
      '--lg-overlay': 'rgba(20, 16, 50, 0.45)',
      '--lg-shadow': '0 1px 2px rgba(27, 23, 54, 0.04), 0 10px 30px rgba(27, 23, 54, 0.07)',
      '--lg-shadow-strong': '0 18px 48px rgba(27, 23, 54, 0.18)',
      '--lg-aurora-cyan': '95, 224, 255',
      '--lg-aurora-blue': '108, 77, 255',
      '--lg-aurora-violet': '90, 59, 224',
      '--lg-aurora-pink': '255, 111, 181',
      '--lg-aurora-mint': '196, 181, 253',
      '--lg-icon-tile-bg': 'linear-gradient(135deg, #E9E1FF, #FFE1F0)',
      '--lg-icon-tile-ink': '#1B1736',
      '--lg-icon-tile-border': 'rgba(255, 255, 255, 0.72)'
    },
    primary: '#6C4DFF',
    primaryDeep: '#5A3BE0',
    onPrimary: '#FFFFFF'
  },
  {
    id: 'neon',
    name: '霓幻',
    description: '霓虹夜 · 深色荧光',
    mode: 'dark',
    swatches: ['#0B0812', '#1A1624', '#FF4FD8', '#4FE3FF'],
    tokens: {
      '--lg-bg': '#0B0812',
      '--lg-surface': '#1A1624',
      '--lg-surface-strong': '#221C2E',
      '--lg-surface-weak': '#221C2E',
      '--lg-surface-solid': '#1A1624',
      '--lg-line': '#2A2237',
      '--lg-line-soft': '#1E1927',
      '--lg-hairline': '#2A2237',
      '--lg-text': '#F6F2FF',
      '--lg-text-secondary': '#C6BEDA',
      '--lg-text-muted': '#9E94B6',
      '--lg-brand-ink': '#4FE3FF',
      '--lg-accent': '#4FE3FF',
      '--lg-accent-ink': '#051016',
      '--lg-ok-bg': 'rgba(215, 255, 79, 0.14)',
      '--lg-ok-fg': '#D7FF4F',
      '--lg-warn-bg': 'rgba(255, 201, 120, 0.14)',
      '--lg-warn-fg': '#FFC978',
      '--lg-danger-bg': 'rgba(255, 95, 120, 0.16)',
      '--lg-danger-fg': '#FF9AA5',
      '--lg-neutral-bg': 'rgba(255, 255, 255, 0.07)',
      '--lg-neutral-fg': '#A9A2BC',
      '--lg-info-bg': 'rgba(79, 227, 255, 0.12)',
      '--lg-info-fg': '#4FE3FF',
      '--lg-overlay': 'rgba(0, 0, 0, 0.62)',
      '--lg-shadow': '0 1px 2px rgba(0, 0, 0, 0.3), 0 12px 32px rgba(0, 0, 0, 0.35)',
      '--lg-shadow-strong': '0 22px 56px rgba(0, 0, 0, 0.55)',
      '--lg-aurora-cyan': '79, 227, 255',
      '--lg-aurora-blue': '124, 77, 255',
      '--lg-aurora-violet': '255, 79, 216',
      '--lg-aurora-pink': '255, 140, 230',
      '--lg-aurora-mint': '215, 255, 79',
      '--lg-icon-tile-bg': 'linear-gradient(135deg, #2E2544, #22323A)',
      '--lg-icon-tile-ink': '#F6F2FF',
      '--lg-icon-tile-border': 'rgba(255, 79, 216, 0.28)'
    },
    primary: '#FF4FD8',
    primaryDeep: '#C43BA8',
    onPrimary: '#0A0610'
  }
]

export const CORNER_STYLES = [
  { id: 'compact', name: '紧凑', base: '8px', small: '6px', large: '14px', token: 6 },
  { id: 'default', name: '默认', base: '12px', small: '8px', large: '20px', token: 8 },
  { id: 'soft', name: '圆润', base: '16px', small: '10px', large: '26px', token: 10 }
]

export const MOTION_STYLES = [
  { id: 'full', name: '完整' },
  { id: 'reduced', name: '减弱' },
  { id: 'off', name: '关闭' }
]

const DEFAULT_STATE = {
  preset: 'starry',
  corner: 'default',
  motion: 'full'
}

const VALIDATORS = {
  preset: (value) => THEME_PRESETS.some((item) => item.id === value),
  corner: (value) => CORNER_STYLES.some((item) => item.id === value),
  motion: (value) => MOTION_STYLES.some((item) => item.id === value)
}

function readStoredState() {
  const fallback = { ...DEFAULT_STATE }
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY)
    if (!raw) return fallback
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object') return fallback
    for (const key of Object.keys(DEFAULT_STATE)) {
      if (VALIDATORS[key]?.(parsed[key])) {
        fallback[key] = parsed[key]
      }
    }
  } catch {}
  return fallback
}

const state = reactive(readStoredState())

const currentPreset = computed(
  () =>
    THEME_PRESETS.find((item) => item.id === state.preset) ||
    THEME_PRESETS.find((item) => item.id === 'starry') ||
    THEME_PRESETS[0]
)
const currentCorner = computed(() => CORNER_STYLES.find((item) => item.id === state.corner) || CORNER_STYLES[1])

function applyAppearance() {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  const preset = currentPreset.value
  const corner = currentCorner.value

  for (const [key, value] of Object.entries(preset.tokens)) {
    root.style.setProperty(key, value)
  }

  root.style.setProperty('--lg-brand', preset.primary)
  root.style.setProperty('--lg-brand-deep', preset.primaryDeep)
  root.style.setProperty('--lg-brand-ink', preset.tokens['--lg-brand-ink'])
  root.style.setProperty(
    '--lg-brand-gradient',
    `linear-gradient(135deg, ${preset.primary} 0%, ${preset.primaryDeep} 100%)`
  )
  root.style.setProperty('--lg-on-primary', preset.onPrimary)

  root.style.setProperty('--lg-radius', corner.base)
  root.style.setProperty('--lg-radius-sm', corner.small)
  root.style.setProperty('--lg-radius-lg', corner.large)

  root.dataset.theme = preset.id
  root.dataset.mode = preset.mode
  root.style.colorScheme = preset.mode
  root.dataset.motion = state.motion
}

function persistAppearance() {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {}
}

export function resetAppearance() {
  Object.assign(state, DEFAULT_STATE)
}

export function useAppearance() {
  return {
    appearance: state,
    preset: currentPreset,
    corner: currentCorner,
    primaryColor: computed(() => currentPreset.value.primary),
    primaryTextColor: computed(() => currentPreset.value.tokens['--lg-brand-ink']),
    onPrimaryColor: computed(() => currentPreset.value.onPrimary),
    isDark: computed(() => currentPreset.value.mode === 'dark'),
    radiusToken: computed(() => currentCorner.value.token),
    resetAppearance
  }
}

watch(
  state,
  () => {
    applyAppearance()
    persistAppearance()
  },
  { deep: true }
)

applyAppearance()
