<template>
  <div class="panel-page appearance-page">
    <div class="panel-heading">
      <div class="panel-heading__main">
        <span class="panel-heading__icon">
          <BgColorsOutlined />
        </span>
        <div>
          <h2>外观</h2>
          <p>调整面板的配色与质感，所有改动都会立即生效</p>
        </div>
      </div>
      <a-popconfirm title="恢复默认外观设置？" ok-text="恢复" cancel-text="取消" @confirm="handleReset">
        <a-button class="reset-btn">
          <template #icon>
            <ReloadOutlined />
          </template>
          恢复默认
        </a-button>
      </a-popconfirm>
    </div>

    <section class="panel-section lg-glass">
      <div class="section-head">
        <span class="section-icon">
          <BgColorsOutlined />
        </span>
        <div class="section-head__copy">
          <h3>主题</h3>
          <p>三套取自「启智训练场」的配色，切换后背景、卡片与文字整体生效</p>
        </div>
        <span class="section-note">{{ currentPreset.name }}</span>
      </div>

      <div class="section-body">
        <div class="preset-grid" role="radiogroup" aria-label="主题配色">
          <button
            v-for="preset in orderedPresets"
            :key="preset.id"
            type="button"
            class="preset-tile"
            :class="{ active: appearance.preset === preset.id }"
            :title="preset.description"
            role="radio"
            :aria-checked="appearance.preset === preset.id"
            @click="selectTheme(preset.id)"
          >
            <span class="preset-preview" aria-hidden="true" :style="{ backgroundColor: preset.swatches[0] }">
              <span class="preset-preview__card" :style="{ backgroundColor: preset.swatches[1] }">
                <i :style="{ backgroundColor: preset.swatches[2] }" />
                <i :style="{ backgroundColor: preset.swatches[3] }" />
              </span>
            </span>
            <span class="preset-copy">
              <span class="preset-name">{{ preset.name }}</span>
              <span class="preset-desc">{{ preset.description }}</span>
            </span>
            <span v-if="appearance.preset === preset.id" class="preset-check">
              <CheckOutlined />
            </span>
          </button>
        </div>
      </div>
    </section>

    <section class="panel-section lg-glass">
      <div class="section-head">
        <span class="section-icon">
          <HighlightOutlined />
        </span>
        <div class="section-head__copy">
          <h3>强调色</h3>
          <p>默认跟随主题主色，也可以单独覆盖按钮、链接与高亮状态</p>
        </div>
        <span class="section-note">
          当前：{{ appearance.accent === 'auto' ? `${currentPreset.name} · 跟随主题` : currentAccent.name }}
        </span>
      </div>

      <div class="section-body">
        <div class="swatch-row" role="radiogroup" aria-label="强调色">
          <button
            type="button"
            class="swatch swatch--auto"
            :class="{ active: appearance.accent === 'auto' }"
            :style="{ '--swatch-color': currentPreset.primary, '--swatch-deep': currentPreset.primaryDeep }"
            role="radio"
            :aria-checked="appearance.accent === 'auto'"
            aria-label="跟随主题"
            title="跟随主题"
            @click="appearance.accent = 'auto'"
          >
            <span class="swatch__fill" />
            <CheckOutlined v-if="appearance.accent === 'auto'" class="swatch__check" />
          </button>
          <button
            v-for="accentOption in ACCENT_COLORS"
            :key="accentOption.id"
            type="button"
            class="swatch"
            :class="{ active: appearance.accent === accentOption.id }"
            :style="{ '--swatch-color': accentOption.color, '--swatch-deep': accentOption.deep }"
            role="radio"
            :aria-checked="appearance.accent === accentOption.id"
            :aria-label="accentOption.name"
            @click="appearance.accent = accentOption.id"
          >
            <span class="swatch__fill" />
            <CheckOutlined v-if="appearance.accent === accentOption.id" class="swatch__check" />
          </button>
        </div>
      </div>
    </section>

    <section class="panel-section lg-glass">
      <div class="section-head">
        <span class="section-icon">
          <SkinOutlined />
        </span>
        <div class="section-head__copy">
          <h3>界面质感</h3>
          <p>调整圆角与动效，让界面更贴合你的阅读习惯</p>
        </div>
      </div>

      <div class="panel-rows">
        <div class="panel-row">
          <div class="row-copy">
            <div class="row-title">界面圆角</div>
            <div class="row-desc">统一调整卡片、弹窗与控件的圆角幅度</div>
          </div>
          <div class="row-control">
            <div class="pill-group">
              <button
                v-for="corner in CORNER_STYLES"
                :key="corner.id"
                type="button"
                class="pill"
                :class="{ active: appearance.corner === corner.id }"
                @click="appearance.corner = corner.id"
              >
                {{ corner.name }}
              </button>
            </div>
          </div>
        </div>

        <div class="panel-row">
          <div class="row-copy">
            <div class="row-title">界面动效</div>
            <div class="row-desc">减弱或关闭悬浮与入场动画，适合偏好安静界面的用户</div>
          </div>
          <div class="row-control">
            <div class="pill-group">
              <button
                v-for="motion in MOTION_STYLES"
                :key="motion.id"
                type="button"
                class="pill"
                :class="{ active: appearance.motion === motion.id }"
                @click="appearance.motion = motion.id"
              >
                {{ motion.name }}
              </button>
            </div>
          </div>
        </div>
      </div>
    </section>

    <p class="page-footnote">
      <InfoCircleOutlined />
      外观偏好保存在当前浏览器，切换设备后需要重新调整
    </p>
  </div>
</template>

<script setup>
import { message } from 'ant-design-vue'
import {
  BgColorsOutlined,
  CheckOutlined,
  HighlightOutlined,
  InfoCircleOutlined,
  ReloadOutlined,
  SkinOutlined
} from '@ant-design/icons-vue'
import {
  ACCENT_COLORS,
  CORNER_STYLES,
  MOTION_STYLES,
  THEME_PRESETS,
  useAppearance
} from '../../composables/useAppearance'

const { appearance, preset: currentPreset, accent: currentAccent, resetAppearance } = useAppearance()

const orderedPresets = [
  ...THEME_PRESETS.filter((item) => item.id === 'starry'),
  ...THEME_PRESETS.filter((item) => item.id !== 'starry')
]

const selectTheme = (id) => {
  if (appearance.preset === id) return
  appearance.preset = id
  appearance.accent = 'auto'
}

const handleReset = () => {
  resetAppearance()
  message.success('已恢复默认外观')
}
</script>

<style scoped>
.reset-btn {
  height: 36px;
  border-radius: 10px;
}

/* 主题配色 */
.preset-grid {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 12px;
}

.preset-tile {
  position: relative;
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  padding: 10px 30px 10px 10px;
  border-radius: 14px;
  border: 1px solid var(--lg-line);
  background: var(--lg-surface-weak);
  box-shadow: none;
  cursor: pointer;
  text-align: left;
  transition: all 0.2s ease;
}

.preset-tile:hover {
  transform: translateY(-2px);
  background: var(--lg-surface-strong);
  border-color: rgba(var(--lg-aurora-violet), 0.45);
  box-shadow: var(--lg-shadow);
}

.preset-tile.active {
  border-color: var(--lg-brand);
  background: var(--lg-surface-strong);
  box-shadow:
    0 0 0 1px var(--lg-brand),
    var(--lg-shadow);
}

html[data-theme='neon'] .preset-tile.active {
  box-shadow:
    0 0 0 1px var(--lg-brand),
    0 0 24px rgba(255, 79, 216, 0.18);
}

html[data-mode='dark'] .preset-tile {
  background: var(--lg-surface);
}

.preset-preview {
  width: 56px;
  height: 46px;
  flex: none;
  display: flex;
  padding: 6px;
  border-radius: 11px;
  border: 1px solid var(--lg-line);
}

.preset-preview__card {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  border-radius: 7px;
  box-shadow: inset 0 0 0 1px rgba(0, 0, 0, 0.05);
}

.preset-preview__card i {
  display: block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
}

.preset-copy {
  display: flex;
  flex-direction: column;
  gap: 3px;
  min-width: 0;
}

.preset-name {
  font-size: 13px;
  font-weight: 600;
  color: var(--lg-text-secondary);
  line-height: 1.1;
}

.preset-desc {
  font-size: 11px;
  line-height: 1.3;
  color: var(--lg-text-muted);
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.preset-tile.active .preset-name {
  color: var(--lg-brand-ink);
}

.preset-tile.active .preset-desc {
  color: var(--lg-text-secondary);
}

.preset-check {
  position: absolute;
  top: 9px;
  right: 9px;
  width: 16px;
  height: 16px;
  display: grid;
  place-items: center;
  border-radius: 50%;
  font-size: 9px;
  color: var(--lg-on-primary);
  background: var(--lg-brand-gradient);
  box-shadow: none;
}

/* 强调色 */
.swatch-row {
  display: flex;
  flex-wrap: wrap;
  gap: 12px;
}

.swatch {
  position: relative;
  width: 38px;
  height: 38px;
  padding: 3px;
  border-radius: 50%;
  border: 2px solid transparent;
  background: transparent;
  cursor: pointer;
  transition: all 0.2s ease;
}

.swatch:hover {
  transform: translateY(-2px) scale(1.04);
}

.swatch.active {
  border-color: var(--lg-brand);
  box-shadow: 0 0 0 3px rgba(var(--lg-aurora-violet), 0.12);
}

.swatch__fill {
  position: relative;
  display: block;
  width: 100%;
  height: 100%;
  border-radius: 50%;
  background: linear-gradient(135deg, var(--swatch-color), var(--swatch-deep));
  box-shadow:
    inset 0 1px 1px rgba(255, 255, 255, 0.35),
    0 2px 6px rgba(16, 22, 40, 0.16);
}

.swatch--auto .swatch__fill::after {
  content: '';
  position: absolute;
  inset: 6px;
  border-radius: 50%;
  border: 1.5px solid rgba(255, 255, 255, 0.85);
  box-shadow: 0 0 0 1px rgba(0, 0, 0, 0.08);
}

.swatch__check {
  position: absolute;
  inset: 0;
  margin: auto;
  width: 14px;
  height: 14px;
  color: #fff;
  filter: drop-shadow(0 1px 2px rgba(0, 0, 0, 0.35));
}

@media (max-width: 768px) {
  .reset-btn {
    height: 34px;
    padding: 0 10px;
    font-size: 12px;
  }

  .preset-grid {
    gap: 10px;
  }

  .preset-tile {
    padding: 9px 26px 9px 9px;
    gap: 10px;
  }

  .preset-preview {
    width: 46px;
    height: 40px;
  }

  .preset-name {
    font-size: 12.5px;
  }

  .preset-desc {
    font-size: 10.5px;
  }

  .swatch-row {
    gap: 10px;
  }

  .swatch {
    width: 36px;
    height: 36px;
  }
}

@media (max-width: 680px) {
  .preset-grid {
    grid-template-columns: 1fr;
    gap: 8px;
  }
}

@media (max-width: 520px) {
  .panel-heading {
    flex-direction: column;
    align-items: stretch;
    gap: 10px;
  }

  .reset-btn {
    align-self: flex-start;
  }
}
</style>
