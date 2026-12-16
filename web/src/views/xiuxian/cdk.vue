<template>
  <div class="cdk-container">
    <a-card title="兑换码操作" :bordered="false">
      <div class="toolbar">
        <div class="toolbar__row">
          <a-space :size="[8, 8]" wrap>
            <a-button type="primary" @click="showAddModal">
              <template #icon>
                <plus-outlined />
              </template>
              <span class="btn-text">添加兑换码</span>
            </a-button>
            <a-button danger :disabled="selectedRowKeys.length === 0" @click="showBatchDeleteModal">
              <template #icon>
                <delete-outlined />
              </template>
              <span class="btn-text">批量删除</span>
            </a-button>
          </a-space>

          <div class="toolbar__meta">
            <a-checkbox
              v-if="visibleCards.length > 0"
              :checked="allPageSelected"
              :indeterminate="somePageSelected"
              @change="toggleSelectAll"
            >
              {{ pageCount > 1 ? '全选本页' : '全选' }}
            </a-checkbox>
            <span v-if="selectedRowKeys.length > 0" class="selected-count">
              已选 {{ selectedRowKeys.length }} 个
              <span v-if="hiddenSelectedCount > 0" class="selected-count__hint">
                （{{ hiddenSelectedCount }} 个不在当前筛选）
              </span>
            </span>
            <span v-if="isUpdating" class="update-hint">
              <sync-outlined spin /> <span class="hint-text">更新中...</span>
            </span>
          </div>
        </div>

        <div class="toolbar__row toolbar__filters">
          <a-input-search v-model:value="keyword" class="filter-search" placeholder="搜索兑换码或使用人" allow-clear />
          <a-select v-model:value="quickFilter" :options="quickFilterOptions" class="filter-select" />
          <a-select v-model:value="sortKey" :options="sortOptions" class="filter-select" />
          <span class="result-count">共 {{ visibleCards.length }} 个</span>
        </div>
      </div>

      <div v-if="loading && cdkList.length === 0" class="cdk-card-grid">
        <div v-for="n in 4" :key="n" class="cdk-card cdk-card--skeleton">
          <a-skeleton active :paragraph="{ rows: 2 }" />
        </div>
      </div>

      <a-empty v-else-if="cdkList.length === 0" class="cdk-empty" description="暂无兑换码">
        <a-button type="primary" @click="showAddModal">
          <template #icon>
            <plus-outlined />
          </template>
          添加兑换码
        </a-button>
      </a-empty>

      <a-empty v-else-if="visibleCards.length === 0" class="cdk-empty" description="没有符合条件的兑换码">
        <a-button @click="resetFilters">清除筛选</a-button>
      </a-empty>

      <div v-else class="cdk-card-grid">
        <article
          v-for="record in pagedCards"
          :key="record.name"
          class="cdk-card"
          :class="{ 'selected-card': selectedRowKeys.includes(record.name) }"
        >
          <header class="cdk-card__head">
            <a-checkbox
              :checked="selectedRowKeys.includes(record.name)"
              :aria-label="`选择 ${record.name}`"
              @change="(e) => toggleSelection(record.name, e.target.checked)"
            />

            <div class="cdk-card__identity">
              <span class="cdk-card__name" :title="record.name">{{ record.name }}</span>
              <div class="cdk-card__tags">
                <a-tag :color="record.genera ? 'green' : 'orange'" class="cdk-tag">
                  {{ record.genera ? '通用' : '专属' }}
                </a-tag>
                <a-tooltip v-if="record.forceSetting" title="强制设置已开启">
                  <a-tag color="purple" class="cdk-tag">强制</a-tag>
                </a-tooltip>
              </div>
            </div>

            <div class="cdk-card__actions">
              <a-tooltip title="修改">
                <a-button
                  type="text"
                  size="small"
                  class="card-action"
                  aria-label="修改兑换码"
                  @click="showEditModal(record)"
                >
                  <template #icon>
                    <edit-outlined />
                  </template>
                </a-button>
              </a-tooltip>
              <a-tooltip title="删除">
                <a-button
                  type="text"
                  danger
                  size="small"
                  class="card-action"
                  aria-label="删除兑换码"
                  @click="showDeleteModal(record)"
                >
                  <template #icon>
                    <delete-outlined />
                  </template>
                </a-button>
              </a-tooltip>
            </div>
          </header>

          <div class="cdk-card__meta">
            <div class="cdk-card__meta-row">
              <span class="cdk-card__label">使用情况</span>
              <div class="cdk-card__value">
                <a-tag :color="record.used ? 'red' : 'blue'" class="cdk-tag">{{ record.statusText }}</a-tag>
                <span v-if="record.usageDetail" class="cdk-card__detail" :title="record.usageDetail">
                  {{ record.usageDetail }}
                </span>
              </div>
            </div>

            <div class="cdk-card__meta-row">
              <span class="cdk-card__label">奖励</span>
              <div class="cdk-card__value cdk-card__rewards">
                <template v-if="record.rewards.length > 0">
                  <span
                    v-for="(reward, index) in record.rewards"
                    :key="`${reward.type}-${index}`"
                    class="reward-chip"
                    :class="`reward-chip--${reward.type}`"
                  >
                    {{ reward.label }}
                  </span>
                </template>
                <span v-else class="cdk-card__empty">无奖励</span>
              </div>
            </div>
          </div>
        </article>
      </div>

      <div v-if="showPagination" class="cdk-pagination">
        <span class="pagination-summary">
          第 {{ pageRange.start }}-{{ pageRange.end }} 条，共 {{ visibleCards.length }} 条
        </span>
        <div class="pagination-actions">
          <a-pagination
            v-if="pageCount > 1"
            :current="activePage"
            :page-size="pageSize"
            :total="visibleCards.length"
            :locale="paginationLocale"
            :simple="isMobile"
            :show-size-changer="false"
            @change="handlePageChange"
          />
          <a-select
            v-if="!isMobile"
            :value="pageSize"
            :options="pageSizeSelectOptions"
            class="page-size-select"
            aria-label="每页条数"
            @change="handlePageSizeSelect"
          />
        </div>
      </div>
    </a-card>

    <a-modal
      v-model:visible="modalVisible"
      :title="isEdit ? '修改兑换码' : '添加兑换码'"
      :ok-text="isEdit ? '修改' : '添加'"
      cancel-text="取消"
      @ok="handleSubmit"
      @cancel="handleCancel"
      :confirm-loading="submitLoading"
      :width="isMobile ? '95%' : '800px'"
      :body-style="{ padding: isMobile ? '16px' : '24px' }"
    >
      <a-form
        ref="formRef"
        :model="formState"
        :rules="formRules"
        :label-col="isMobile ? { span: 24 } : { span: 6 }"
        :wrapper-col="isMobile ? { span: 24 } : { span: 18 }"
        :label-align="isMobile ? 'left' : 'right'"
      >
        <a-form-item label="兑换码" name="name">
          <a-input v-model:value="formState.name" placeholder="请输入兑换码" :disabled="isEdit" />
        </a-form-item>

        <a-form-item label="通用开关" name="genera">
          <a-switch v-model:checked="formState.genera" @change="handleGeneraChange" />
          <span style="margin-left: 8px; color: #888; font-size: 12px">
            {{ formState.genera ? '可被多人使用' : '仅限单人使用' }}
          </span>
        </a-form-item>

        <a-form-item label="强制设置开关" name="forceSetting">
          <a-switch v-model:checked="formState.forceSetting" />
        </a-form-item>

        <a-form-item label="修为" name="cultList">
          <a-textarea
            v-model:value="cultListText"
            placeholder="请输入修为值，每行一个"
            :rows="isMobile ? 3 : 4"
            @change="handleCultListChange"
          />
        </a-form-item>

        <a-form-item label="灵石" name="lsList">
          <a-textarea
            v-model:value="lsListText"
            placeholder="请输入灵石值，每行一个"
            :rows="isMobile ? 3 : 4"
            @change="handleLsListChange"
          />
        </a-form-item>

        <template v-if="isEdit">
          <a-divider orientation="left">使用信息管理</a-divider>

          <template v-if="formState.genera">
            <a-form-item label="使用记录" :wrapper-col="isMobile ? { span: 24 } : { span: 18 }">
              <div class="usage-management-inline">
                <a-table
                  :columns="usageTableColumns"
                  :data-source="editUsageList"
                  :pagination="false"
                  size="small"
                  bordered
                  v-if="editUsageList.length > 0"
                >
                  <template #bodyCell="{ column, record, index }">
                    <template v-if="column.key === 'index'">
                      {{ index + 1 }}
                    </template>
                    <template v-if="column.key === 'userId'">
                      <span class="user-id-text">{{ record.userId }}</span>
                    </template>
                    <template v-if="column.key === 'usedTime'">
                      {{ formatTime(record.useTime) }}
                    </template>
                    <template v-if="column.key === 'action'">
                      <a-button type="link" danger size="small" @click="showDeleteUsageModal(index)">
                        <delete-outlined />
                      </a-button>
                    </template>
                  </template>
                </a-table>

                <a-button type="dashed" block @click="showAddUsageModal" style="margin-top: 8px">
                  <plus-outlined /> 添加使用记录
                </a-button>
              </div>
            </a-form-item>
          </template>

          <template v-else>
            <a-form-item label="使用状态">
              <a-switch v-model:checked="singleUseForm.isUsed" checked-children="已使用" un-checked-children="未使用" />
            </a-form-item>
            <template v-if="singleUseForm.isUsed">
              <a-form-item label="使用人ID">
                <a-input v-model:value="singleUseForm.useId" placeholder="请输入使用人ID" />
              </a-form-item>
              <a-form-item label="使用时间">
                <a-date-picker
                  v-model:value="singleUseForm.useTime"
                  show-time
                  format="YYYY-MM-DD HH:mm:ss"
                  placeholder="选择使用时间"
                  style="width: 100%"
                />
              </a-form-item>
            </template>
          </template>
        </template>
      </a-form>
    </a-modal>

    <a-modal
      v-model:visible="deleteUsageModalVisible"
      title="确认删除使用记录"
      ok-text="确认删除"
      cancel-text="取消"
      @ok="confirmDeleteUsage"
      @cancel="deleteUsageModalVisible = false"
      :width="isMobile ? '95%' : '500px'"
    >
      <div class="delete-usage-content">
        <a-alert
          message="删除确认"
          description="您确定要删除这条使用记录吗？此操作不可恢复！"
          type="warning"
          show-icon
          :closable="false"
          style="margin-bottom: 16px"
        />
        <a-descriptions
          :column="1"
          bordered
          size="small"
          v-if="deleteUsageTarget !== null && editUsageList[deleteUsageTarget]"
        >
          <a-descriptions-item label="使用人ID">
            <span class="user-id-text">{{ editUsageList[deleteUsageTarget].userId }}</span>
          </a-descriptions-item>
          <a-descriptions-item label="使用时间">
            {{ formatTime(editUsageList[deleteUsageTarget].useTime) }}
          </a-descriptions-item>
        </a-descriptions>
      </div>
    </a-modal>

    <a-modal
      v-model:visible="addUsageModalVisible"
      title="添加使用记录"
      ok-text="确认添加"
      cancel-text="取消"
      @ok="confirmAddUsage"
      @cancel="addUsageModalVisible = false"
      :width="isMobile ? '95%' : '500px'"
    >
      <a-form :model="newUsageForm" :label-col="{ span: 6 }" :wrapper-col="{ span: 18 }">
        <a-form-item label="使用人ID" required>
          <a-input v-model:value="newUsageForm.userId" placeholder="请输入使用人ID" />
        </a-form-item>
        <a-form-item label="使用时间" required>
          <a-date-picker
            v-model:value="newUsageForm.useTime"
            show-time
            format="YYYY-MM-DD HH:mm:ss"
            placeholder="选择使用时间"
            style="width: 100%"
          />
        </a-form-item>
      </a-form>
    </a-modal>

    <a-modal
      v-model:visible="deleteModalVisible"
      title="确认删除"
      ok-text="确认删除"
      cancel-text="取消"
      @ok="confirmDelete"
      @cancel="cancelDelete"
      :confirm-loading="deleteLoading"
      :width="isMobile ? '95%' : '500px'"
      :body-style="{ padding: isMobile ? '12px' : '24px' }"
    >
      <div class="delete-confirm-content">
        <a-alert
          message="删除确认"
          description="您确定要删除以下兑换码吗？此操作不可恢复！"
          type="warning"
          show-icon
          :closable="false"
          style="margin-bottom: 16px"
        />
        <a-descriptions :column="isMobile ? 1 : 2" bordered size="small" class="delete-descriptions">
          <a-descriptions-item label="兑换码">
            <a-tag color="red">{{ deleteTarget?.name }}</a-tag>
          </a-descriptions-item>
          <a-descriptions-item label="类型">
            <a-tag :color="deleteTarget?.genera ? 'green' : 'orange'">
              {{ deleteTarget?.genera ? '通用' : '专属' }}
            </a-tag>
          </a-descriptions-item>
          <a-descriptions-item label="使用状态">
            <template v-if="deleteTarget?.genera">
              <a-tag :color="deleteTarget?.useIdList && deleteTarget.useIdList.length > 0 ? 'red' : 'blue'">
                {{ deleteTarget?.useIdList && deleteTarget.useIdList.length > 0 ? '已使用' : '未使用' }}
              </a-tag>
            </template>
            <template v-else>
              <a-tag :color="deleteTarget?.useStatus === 1 ? 'red' : 'blue'">
                {{ deleteTarget?.useStatus === 1 ? '已使用' : '未使用' }}
              </a-tag>
            </template>
          </a-descriptions-item>
          <a-descriptions-item label="强制设置">
            {{ deleteTarget?.forceSetting ? '✅ 开启' : '❌ 关闭' }}
          </a-descriptions-item>
          <a-descriptions-item label="修为列表" :span="isMobile ? 1 : 2">
            {{ deleteTarget?.cultList?.length ? deleteTarget.cultList.join(', ') : '无' }}
          </a-descriptions-item>
          <a-descriptions-item label="灵石列表" :span="isMobile ? 1 : 2">
            {{ deleteTarget?.lsList?.length ? deleteTarget.lsList.join(', ') : '无' }}
          </a-descriptions-item>
        </a-descriptions>
      </div>
    </a-modal>

    <a-modal
      v-model:visible="batchDeleteModalVisible"
      title="确认批量删除"
      :ok-text="isMobile ? `删除(${selectedRowKeys.length})` : '确认删除'"
      cancel-text="取消"
      @ok="confirmBatchDelete"
      @cancel="cancelBatchDelete"
      :confirm-loading="batchDeleteLoading"
      :width="isMobile ? '95%' : '800px'"
      :body-style="{ padding: isMobile ? '12px' : '24px' }"
    >
      <div class="delete-confirm-content">
        <a-alert
          :message="`即将删除 ${selectedRowKeys.length} 个兑换码`"
          description="此操作不可恢复，请仔细核对以下兑换码信息！"
          type="error"
          show-icon
          :closable="false"
          style="margin-bottom: 16px"
        />

        <a-table
          v-if="!isMobile"
          :columns="batchDeleteTableColumns"
          :data-source="batchDeleteList"
          :pagination="false"
          size="small"
          :scroll="{ y: 300 }"
          bordered
        >
          <template #bodyCell="{ column, record }">
            <template v-if="column.key === 'genera'">
              <a-tag :color="record.genera ? 'green' : 'orange'" size="small">
                {{ record.genera ? '通用' : '专属' }}
              </a-tag>
            </template>
            <template v-if="column.key === 'usedStatus'">
              <template v-if="record.genera">
                <a-tag :color="record.useIdList && record.useIdList.length > 0 ? 'red' : 'blue'" size="small">
                  {{ record.useIdList && record.useIdList.length > 0 ? `${record.useIdList.length}人` : '未使用' }}
                </a-tag>
              </template>
              <template v-else>
                <a-tag :color="record.useStatus === 1 ? 'red' : 'blue'" size="small">
                  {{ record.useStatus === 1 ? '已使用' : '未使用' }}
                </a-tag>
              </template>
            </template>
            <template v-if="column.key === 'forceSetting'">
              <a-tag :color="record.forceSetting ? 'purple' : 'default'" size="small">
                {{ record.forceSetting ? '强制' : '普通' }}
              </a-tag>
            </template>
            <template v-if="column.key === 'cultList'">
              <span>{{ record.cultList?.length ? record.cultList.join(', ') : '-' }}</span>
            </template>
            <template v-if="column.key === 'lsList'">
              <span>{{ record.lsList?.length ? record.lsList.join(', ') : '-' }}</span>
            </template>
          </template>
        </a-table>

        <div v-else class="mobile-delete-list">
          <a-card v-for="record in batchDeleteList" :key="record.name" size="small" class="delete-mobile-card">
            <div class="delete-card-item">
              <span class="delete-label">兑换码：</span>
              <a-tag color="red" class="delete-value">{{ record.name }}</a-tag>
            </div>
            <div class="delete-card-item">
              <span class="delete-label">类型：</span>
              <a-tag :color="record.genera ? 'green' : 'orange'" size="small">{{
                record.genera ? '通用' : '专属'
              }}</a-tag>
            </div>
            <div class="delete-card-item">
              <span class="delete-label">使用状态：</span>
              <template v-if="record.genera">
                <a-tag :color="record.useIdList && record.useIdList.length > 0 ? 'red' : 'blue'" size="small">
                  {{ record.useIdList && record.useIdList.length > 0 ? `${record.useIdList.length}人` : '未使用' }}
                </a-tag>
              </template>
              <template v-else>
                <a-tag :color="record.useStatus === 1 ? 'red' : 'blue'" size="small">
                  {{ record.useStatus === 1 ? '已使用' : '未使用' }}
                </a-tag>
              </template>
            </div>
            <div class="delete-card-item">
              <span class="delete-label">强制：</span>
              <span class="delete-value">{{ record.forceSetting ? '✅' : '❌' }}</span>
            </div>
            <div class="delete-card-item">
              <span class="delete-label">修为：</span>
              <span class="delete-value">{{ record.cultList?.length ? record.cultList.join(', ') : '-' }}</span>
            </div>
            <div class="delete-card-item">
              <span class="delete-label">灵石：</span>
              <span class="delete-value">{{ record.lsList?.length ? record.lsList.join(', ') : '-' }}</span>
            </div>
          </a-card>
        </div>
      </div>
    </a-modal>
  </div>
</template>

<script setup>
import { ref, reactive, computed, onMounted, watch } from 'vue'
import { message } from 'ant-design-vue'
import { PlusOutlined, EditOutlined, DeleteOutlined, SyncOutlined } from '@ant-design/icons-vue'
import zhCNPagination from 'ant-design-vue/es/vc-pagination/locale/zh_CN'
import dayjs from 'dayjs'
import { request } from '../../api/http'
import { useAuthGuard } from '../../composables/useAuthGuard'
import { useVisibilityRefresh } from '../../composables/useVisibilityRefresh'
import { useSessionCache } from '../../composables/useSessionCache'
import { useMobile } from '../../composables/useMobile'

const { ensureAuth } = useAuthGuard()
const { read: getCachedData, write: setCachedData } = useSessionCache('xiuxian_cdk_list_cache')
const { isMobile } = useMobile()

const usageTableColumns = [
  {
    title: '序号',
    key: 'index',
    width: 60,
    align: 'center'
  },
  {
    title: '使用人ID',
    key: 'userId',
    ellipsis: true
  },
  {
    title: '使用时间',
    key: 'usedTime',
    width: 180
  },
  {
    title: '操作',
    key: 'action',
    width: 80,
    align: 'center'
  }
]

const deleteModalVisible = ref(false)
const deleteTarget = ref(null)
const deleteLoading = ref(false)

const batchDeleteModalVisible = ref(false)
const batchDeleteLoading = ref(false)

const deleteUsageModalVisible = ref(false)
const deleteUsageTarget = ref(null)
const addUsageModalVisible = ref(false)
const editUsageList = ref([])
const newUsageForm = reactive({
  userId: '',
  useTime: null
})

const singleUseForm = reactive({
  isUsed: false,
  useId: '',
  useTime: null
})

const batchDeleteTableColumns = [
  {
    title: '兑换码',
    dataIndex: 'name',
    key: 'name',
    width: 120
  },
  {
    title: '类型',
    key: 'genera',
    width: 70,
    align: 'center'
  },
  {
    title: '使用状态',
    key: 'usedStatus',
    width: 80,
    align: 'center'
  },
  {
    title: '强制',
    key: 'forceSetting',
    width: 60,
    align: 'center'
  },
  {
    title: '修为',
    key: 'cultList',
    width: 120,
    ellipsis: true
  },
  {
    title: '灵石',
    key: 'lsList',
    width: 120,
    ellipsis: true
  }
]

const batchDeleteList = computed(() => {
  return cdkList.value.filter((item) => selectedRowKeys.value.includes(item.name))
})

const parseCdkValue = (cdk) => {
  let parsedValue = {}
  if (typeof cdk.value === 'string') {
    try {
      parsedValue = JSON.parse(cdk.value)
    } catch (error) {
      console.error('解析value失败:', error)
    }
  } else if (typeof cdk.value === 'object') {
    parsedValue = cdk.value
  }

  const useStatus =
    cdk.useStatus !== undefined ? parseInt(cdk.useStatus) : cdk['使用状态'] ? parseInt(cdk['使用状态']) : 0

  let useId = cdk.useId || cdk['使用ID'] || ''
  let useIdList = []

  if (useId) {
    if (typeof useId === 'string' && useId.startsWith('[')) {
      try {
        useIdList = JSON.parse(useId)
      } catch (error) {
        useIdList = [useId]
      }
    } else if (Array.isArray(useId)) {
      useIdList = useId
    } else {
      useIdList = [String(useId)]
    }
  }

  let useTime = cdk.useTime || cdk['使用时间'] || ''
  let useTimeList = []

  if (useTime) {
    if (typeof useTime === 'string' && useTime.startsWith('[')) {
      try {
        useTimeList = JSON.parse(useTime)
      } catch (error) {
        useTimeList = [useTime]
      }
    } else if (Array.isArray(useTime)) {
      useTimeList = useTime
    } else {
      useTimeList = [String(useTime)]
    }
  }

  return {
    ...cdk,
    genera: parsedValue.genera || false,
    forceSetting: parsedValue.forceSetting || false,
    cultList: parsedValue.cultList || [],
    lsList: parsedValue.lsList || [],
    useStatus: useStatus,
    useId: Array.isArray(useId) ? '' : String(useId),
    useIdList: useIdList,
    useTime: Array.isArray(useTime) ? '' : String(useTime),
    useTimeList: useTimeList
  }
}

const loading = ref(false)
const cdkList = ref([])
const selectedRowKeys = ref([])
const isUpdating = ref(false)

const keyword = ref('')
const quickFilter = ref('all')
const sortKey = ref('default')
const currentPage = ref(1)
const pageSize = ref(12)
const paginationLocale = zhCNPagination
const pageSizeOptions = [12, 24, 48]
const pageSizeSelectOptions = pageSizeOptions.map((size) => ({ value: size, label: `${size} 条/页` }))

const quickFilterOptions = [
  { value: 'all', label: '全部兑换码' },
  { value: 'unused', label: '未使用' },
  { value: 'used', label: '已使用' },
  { value: 'genera', label: '通用' },
  { value: 'exclusive', label: '专属' }
]

const sortOptions = [
  { value: 'default', label: '默认排序' },
  { value: 'nameAsc', label: '兑换码 A → Z' },
  { value: 'nameDesc', label: '兑换码 Z → A' },
  { value: 'type', label: '通用优先' },
  { value: 'force', label: '强制优先' },
  { value: 'cult', label: '按修为' },
  { value: 'ls', label: '按灵石' }
]

const formatTime = (timestamp) => {
  if (!timestamp) return '-'
  const time = typeof timestamp === 'string' ? parseInt(timestamp) : timestamp
  if (isNaN(time)) return '-'
  return dayjs.unix(time).format('YYYY-MM-DD HH:mm:ss')
}

const normalizeRewardList = (value) => {
  if (Array.isArray(value)) return value.filter((item) => item !== '' && item !== null && item !== undefined)
  if (value === '' || value === null || value === undefined) return []
  return [value]
}

const formatRewardValue = (value) => {
  const numeric = Number(value)
  if (value === '' || value === null || Number.isNaN(numeric)) return String(value)
  return numeric >= 0 ? `+${numeric}` : `${numeric}`
}

const getRewardChips = (record) => {
  const chips = []
  for (const value of normalizeRewardList(record.cultList)) {
    chips.push({ type: 'cult', label: `修为 ${formatRewardValue(value)}` })
  }
  for (const value of normalizeRewardList(record.lsList)) {
    chips.push({ type: 'ls', label: `灵石 ${formatRewardValue(value)}` })
  }
  return chips
}

const isUsed = (record) =>
  record.genera ? Array.isArray(record.useIdList) && record.useIdList.length > 0 : record.useStatus === 1

const getStatusText = (record) => {
  if (!isUsed(record)) return '未使用'
  return record.genera ? `${record.useIdList.length} 人使用` : '已使用'
}

const getUsageDetail = (record) => {
  if (!isUsed(record) || record.genera) return ''
  const parts = []
  if (record.useId) parts.push(`使用人 ${record.useId}`)
  if (record.useTime) parts.push(formatTime(record.useTime))
  return parts.join(' · ')
}

const sortCards = (list) => {
  const sorted = [...list]
  switch (sortKey.value) {
    case 'nameAsc':
      sorted.sort((a, b) => a.name.localeCompare(b.name))
      break
    case 'nameDesc':
      sorted.sort((a, b) => b.name.localeCompare(a.name))
      break
    case 'type':
      sorted.sort((a, b) => (a.genera === b.genera ? 0 : a.genera ? -1 : 1))
      break
    case 'force':
      sorted.sort((a, b) => (a.forceSetting === b.forceSetting ? 0 : a.forceSetting ? -1 : 1))
      break
    case 'cult':
      sorted.sort((a, b) =>
        normalizeRewardList(a.cultList).join(',').localeCompare(normalizeRewardList(b.cultList).join(','))
      )
      break
    case 'ls':
      sorted.sort((a, b) =>
        normalizeRewardList(a.lsList).join(',').localeCompare(normalizeRewardList(b.lsList).join(','))
      )
      break
    default:
      break
  }
  return sorted
}

const matchesQuickFilter = (record) => {
  switch (quickFilter.value) {
    case 'unused':
      return !isUsed(record)
    case 'used':
      return isUsed(record)
    case 'genera':
      return record.genera
    case 'exclusive':
      return !record.genera
    default:
      return true
  }
}

const matchesKeyword = (record, value) => {
  if (!value) return true
  const haystack = [record.name, record.useId, ...(record.useIdList || [])].join(' ').toLowerCase()
  return haystack.includes(value)
}

const visibleCards = computed(() => {
  const value = keyword.value.trim().toLowerCase()
  const list = cdkList.value.filter((record) => matchesQuickFilter(record) && matchesKeyword(record, value))
  return sortCards(list).map((record) => ({
    ...record,
    used: isUsed(record),
    statusText: getStatusText(record),
    usageDetail: getUsageDetail(record),
    rewards: getRewardChips(record)
  }))
})

const pageCount = computed(() => Math.max(1, Math.ceil(visibleCards.value.length / pageSize.value)))

const showPagination = computed(
  () => visibleCards.value.length > 0 && (pageCount.value > 1 || pageSize.value !== pageSizeOptions[0])
)

const activePage = computed(() => Math.min(Math.max(currentPage.value, 1), pageCount.value))

const pagedCards = computed(() => {
  const start = (activePage.value - 1) * pageSize.value
  return visibleCards.value.slice(start, start + pageSize.value)
})

const pageRange = computed(() => {
  if (visibleCards.value.length === 0) return { start: 0, end: 0 }
  const start = (activePage.value - 1) * pageSize.value + 1
  const end = Math.min(activePage.value * pageSize.value, visibleCards.value.length)
  return { start, end }
})

const filteredKeys = computed(() => visibleCards.value.map((record) => record.name))

const pageKeys = computed(() => pagedCards.value.map((record) => record.name))

const allPageSelected = computed(
  () => pageKeys.value.length > 0 && pageKeys.value.every((key) => selectedRowKeys.value.includes(key))
)

const somePageSelected = computed(() => {
  const selectedOnPage = pageKeys.value.filter((key) => selectedRowKeys.value.includes(key)).length
  return selectedOnPage > 0 && selectedOnPage < pageKeys.value.length
})

const hiddenSelectedCount = computed(
  () => selectedRowKeys.value.filter((key) => !filteredKeys.value.includes(key)).length
)

const toggleSelection = (name, checked) => {
  if (checked) {
    if (!selectedRowKeys.value.includes(name)) {
      selectedRowKeys.value = [...selectedRowKeys.value, name]
    }
  } else {
    selectedRowKeys.value = selectedRowKeys.value.filter((key) => key !== name)
  }
}

const toggleSelectAll = (event) => {
  if (event.target.checked) {
    selectedRowKeys.value = Array.from(new Set([...selectedRowKeys.value, ...pageKeys.value]))
  } else {
    selectedRowKeys.value = selectedRowKeys.value.filter((key) => !pageKeys.value.includes(key))
  }
}

const handlePageChange = (page) => {
  currentPage.value = page
}

const handlePageSizeSelect = (size) => {
  pageSize.value = Number(size)
  currentPage.value = 1
}

watch([keyword, quickFilter, sortKey], () => {
  currentPage.value = 1
})

watch(
  () => visibleCards.value.length,
  () => {
    if (currentPage.value > pageCount.value) {
      currentPage.value = pageCount.value
    }
  }
)

watch(pageSize, () => {
  currentPage.value = 1
})

watch(isMobile, (mobile) => {
  if (mobile) {
    pageSize.value = pageSizeOptions[0]
  }
})

const resetFilters = () => {
  keyword.value = ''
  quickFilter.value = 'all'
  sortKey.value = 'default'
}

const handleGeneraChange = (checked) => {
  if (!checked) {
    editUsageList.value = []
    singleUseForm.isUsed = false
    singleUseForm.useId = ''
    singleUseForm.useTime = null
  }
}

const showAddUsageModal = () => {
  newUsageForm.userId = ''
  newUsageForm.useTime = null
  addUsageModalVisible.value = true
}

const confirmAddUsage = () => {
  if (!newUsageForm.userId.trim()) {
    message.warning('请输入使用人ID')
    return
  }
  if (!newUsageForm.useTime) {
    message.warning('请选择使用时间')
    return
  }

  editUsageList.value.push({
    userId: newUsageForm.userId.trim(),
    useTime: String(newUsageForm.useTime.unix())
  })

  addUsageModalVisible.value = false
  message.success('添加成功')
}

const showDeleteUsageModal = (index) => {
  deleteUsageTarget.value = index
  deleteUsageModalVisible.value = true
}

const confirmDeleteUsage = () => {
  if (deleteUsageTarget.value !== null) {
    editUsageList.value.splice(deleteUsageTarget.value, 1)
    message.success('删除成功')
  }
  deleteUsageModalVisible.value = false
  deleteUsageTarget.value = null
}

const fetchCdkList = async (silent = false) => {
  if (!silent) {
    loading.value = true
  } else {
    isUpdating.value = true
  }
  try {
    const data = await request('/api/xiuxian/cdk?action=getlist')
    let parsedList = []
    if (data?.cdks && Array.isArray(data.cdks)) {
      parsedList = data.cdks.map((cdk) => parseCdkValue(cdk))
    } else if (Array.isArray(data)) {
      parsedList = data.map((cdk) => parseCdkValue(cdk))
    }
    cdkList.value = parsedList
    selectedRowKeys.value = selectedRowKeys.value.filter((key) => parsedList.some((item) => item.name === key))
    setCachedData(parsedList)
  } catch (error) {
    if (error.message !== '未授权') {
      if (!silent) {
        message.error(error.message || '获取兑换码列表失败')
      }
    }

    if (silent && cdkList.value.length === 0) {
      const cached = getCachedData()
      if (cached) {
        cdkList.value = cached
      }
    }
  } finally {
    if (!silent) {
      loading.value = false
    } else {
      isUpdating.value = false
    }
  }
}

const showDeleteModal = (record) => {
  deleteTarget.value = { ...record }
  deleteModalVisible.value = true
}

const confirmDelete = async () => {
  deleteLoading.value = true
  try {
    await request('/api/xiuxian/cdk?action=delete', {
      method: 'POST',
      body: JSON.stringify({
        list: [deleteTarget.value.name]
      })
    })

    message.success('删除成功')
    cdkList.value = cdkList.value.filter((item) => item.name !== deleteTarget.value.name)
    selectedRowKeys.value = selectedRowKeys.value.filter((key) => key !== deleteTarget.value.name)
    setCachedData(cdkList.value)
    deleteModalVisible.value = false
    deleteTarget.value = null
    fetchCdkList(true)
  } catch (error) {
    if (error.message !== '未授权') {
      message.error(error.message || '删除失败')
    }
    console.error('Error:', error)
  } finally {
    deleteLoading.value = false
  }
}

const cancelDelete = () => {
  deleteModalVisible.value = false
  deleteTarget.value = null
}

const showBatchDeleteModal = () => {
  batchDeleteModalVisible.value = true
}

const confirmBatchDelete = async () => {
  batchDeleteLoading.value = true
  try {
    await request('/api/xiuxian/cdk?action=delete', {
      method: 'POST',
      body: JSON.stringify({
        list: selectedRowKeys.value
      })
    })
    message.success(`成功删除 ${selectedRowKeys.value.length} 个兑换码`)
    cdkList.value = cdkList.value.filter((item) => !selectedRowKeys.value.includes(item.name))
    selectedRowKeys.value = []
    setCachedData(cdkList.value)
    batchDeleteModalVisible.value = false
    fetchCdkList(true)
  } catch (error) {
    if (error.message !== '未授权') {
      message.error(error.message || '批量删除失败')
    }
    console.error('Error:', error)
  } finally {
    batchDeleteLoading.value = false
  }
}

const cancelBatchDelete = () => {
  batchDeleteModalVisible.value = false
}

const modalVisible = ref(false)
const isEdit = ref(false)
const submitLoading = ref(false)
const formRef = ref()
const cultListText = ref('')
const lsListText = ref('')

const formState = reactive({
  name: '',
  genera: false,
  forceSetting: false,
  cultList: [],
  lsList: []
})

const formRules = {
  name: [{ required: true, message: '请输入兑换码', trigger: 'blur' }]
}

const setFormData = (data) => {
  formState.name = data.name || ''
  formState.genera = data.genera || false
  formState.forceSetting = data.forceSetting || false
  formState.cultList = data.cultList || []
  formState.lsList = data.lsList || []
  cultListText.value = Array.isArray(data.cultList) ? data.cultList.join('\n') : ''
  lsListText.value = Array.isArray(data.lsList) ? data.lsList.join('\n') : ''

  if (data.genera) {
    editUsageList.value = data.useIdList.map((userId, index) => ({
      userId: userId,
      useTime: data.useTimeList[index] || ''
    }))
    singleUseForm.isUsed = false
    singleUseForm.useId = ''
    singleUseForm.useTime = null
  } else {
    editUsageList.value = []
    singleUseForm.isUsed = data.useStatus === 1
    singleUseForm.useId = data.useId || ''
    const parsedUseTime = data.useTime
      ? dayjs.unix(typeof data.useTime === 'string' ? parseInt(data.useTime, 10) : data.useTime)
      : null
    singleUseForm.useTime = parsedUseTime && parsedUseTime.isValid() ? parsedUseTime : null
  }
}

const showAddModal = () => {
  isEdit.value = false
  setFormData({
    name: '',
    genera: false,
    forceSetting: false,
    cultList: [],
    lsList: [],
    useStatus: 0,
    useId: '',
    useIdList: [],
    useTime: '',
    useTimeList: []
  })
  modalVisible.value = true
}

const showEditModal = (record) => {
  isEdit.value = true
  setFormData(record)
  modalVisible.value = true
}

const handleCultListChange = (e) => {
  const text = e.target.value
  cultListText.value = text
  formState.cultList = text
    .split('\n')
    .filter((item) => item.trim() !== '')
    .map((item) => {
      const num = Number(item.trim())
      return isNaN(num) ? 0 : num
    })
}

const handleLsListChange = (e) => {
  const text = e.target.value
  lsListText.value = text
  formState.lsList = text
    .split('\n')
    .filter((item) => item.trim() !== '')
    .map((item) => {
      const num = Number(item.trim())
      return isNaN(num) ? 0 : num
    })
}

const handleSubmit = async () => {
  try {
    await formRef.value.validate()

    if (![...formState.cultList, ...formState.lsList].every((value) => Number.isSafeInteger(value))) {
      message.warning('修为/灵石奖励必须为安全整数')
      return
    }

    if (isEdit.value || formState.genera) {
      if (formState.genera) {
        const invalidUsage = editUsageList.value.some(
          (item) => !String(item.userId || '').trim() || !item.useTime || !Number.isFinite(Number(item.useTime))
        )
        if (invalidUsage) {
          message.warning('请完善通用兑换码的使用人和使用时间')
          return
        }
      } else if (singleUseForm.isUsed) {
        if (!String(singleUseForm.useId || '').trim()) {
          message.warning('请输入使用人ID')
          return
        }
        if (!singleUseForm.useTime || !singleUseForm.useTime.isValid?.()) {
          message.warning('请选择使用时间')
          return
        }
      }
    }

    submitLoading.value = true

    const action = isEdit.value ? 'modify' : 'add'
    const url = `/api/xiuxian/cdk?action=${action}`

    const postData = {
      name: formState.name,
      genera: formState.genera,
      forceSetting: formState.forceSetting,
      cultList: formState.cultList,
      lsList: formState.lsList
    }

    if (isEdit.value || formState.genera) {
      if (formState.genera) {
        postData.useStatus = 0
        postData.useId =
          editUsageList.value.length > 0 ? JSON.stringify(editUsageList.value.map((item) => item.userId)) : '[]'
        postData.useTime =
          editUsageList.value.length > 0
            ? JSON.stringify(editUsageList.value.map((item) => Math.floor(Number(item.useTime))))
            : '[]'
      } else {
        postData.useStatus = singleUseForm.isUsed ? 1 : 0
        postData.useId = singleUseForm.isUsed ? singleUseForm.useId : ''
        postData.useTime = singleUseForm.isUsed ? String(singleUseForm.useTime.unix()) : ''
      }
    }

    await request(url, {
      method: 'POST',
      body: JSON.stringify(postData)
    })

    message.success(isEdit.value ? '修改成功' : '添加成功')
    modalVisible.value = false
    fetchCdkList(true)
  } catch (error) {
    if (error.errorFields) {
      return
    }
    if (error.message !== '未授权') {
      message.error(error.message || '操作失败')
    }
    console.error('Error:', error)
  } finally {
    submitLoading.value = false
  }
}

const handleCancel = () => {
  modalVisible.value = false
  formRef.value?.resetFields()
}

useVisibilityRefresh(() => {
  fetchCdkList(true)
})

onMounted(() => {
  if (!ensureAuth()) return

  const cached = getCachedData()
  if (cached && cached.length > 0) {
    cdkList.value = cached
    fetchCdkList(true)
  } else {
    fetchCdkList(false)
  }
})
</script>

<style scoped>
.cdk-container {
  width: 100%;
}

.toolbar {
  display: flex;
  flex-direction: column;
  gap: 12px;
  margin-bottom: 18px;
  padding-bottom: 16px;
  border-bottom: 1px solid var(--lg-hairline);
}

.toolbar__row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
}

.toolbar__meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 12px;
}

.toolbar__filters {
  justify-content: flex-start;
}

.selected-count {
  font-size: 12.5px;
  font-weight: 500;
  color: var(--lg-brand-ink);
}

.selected-count__hint {
  font-weight: 400;
  color: var(--lg-text-muted);
}

.filter-search {
  flex: 1 1 240px;
  max-width: 360px;
}

.filter-select {
  width: 142px;
}

.result-count {
  margin-left: auto;
  font-size: 12.5px;
  color: var(--lg-text-muted);
  white-space: nowrap;
}

.usage-management-inline {
  width: 100%;
}

.usage-management-inline .ant-btn-dashed {
  border-style: dashed;
  color: #1677ff;
  border-color: #1677ff;
}

.usage-management-inline .ant-btn-dashed:hover {
  color: #4096ff;
  border-color: #4096ff;
}

.user-id-text {
  font-family: monospace;
  font-size: 12px;
}

.delete-usage-content {
  padding: 8px 0;
}

.cdk-card-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(380px, 1fr));
  gap: 14px;
  align-items: stretch;
}

.cdk-card {
  position: relative;
  display: flex;
  flex-direction: column;
  gap: 14px;
  min-width: 0;
  padding: 16px 18px;
  border: 1px solid var(--lg-line);
  border-radius: var(--lg-radius);
  background: var(--lg-surface-strong);
  box-shadow: var(--lg-shadow);
  transition:
    transform 0.2s ease,
    border-color 0.2s ease,
    box-shadow 0.2s ease,
    background 0.2s ease;
}

.cdk-card:hover {
  transform: translateY(-2px);
  border-color: rgba(var(--lg-aurora-violet), 0.35);
  box-shadow: var(--lg-shadow-strong);
}

.cdk-card.selected-card {
  border-color: var(--lg-brand);
  background:
    linear-gradient(rgba(var(--lg-aurora-violet), 0.06), rgba(var(--lg-aurora-violet), 0.06)), var(--lg-surface-strong);
  box-shadow:
    0 0 0 1px var(--lg-brand),
    var(--lg-shadow);
}

html[data-theme='neon'] .cdk-card.selected-card {
  box-shadow:
    0 0 0 1px var(--lg-brand),
    0 0 24px rgba(255, 79, 216, 0.18);
}

.cdk-card--skeleton {
  gap: 0;
}

.cdk-card__head {
  display: flex;
  align-items: flex-start;
  gap: 10px;
}

.cdk-card__head :deep(.ant-checkbox-wrapper) {
  flex: none;
  margin-top: 1px;
}

.toolbar__meta :deep(.ant-checkbox-inner),
.cdk-card__head :deep(.ant-checkbox-inner) {
  border-color: rgba(var(--lg-aurora-violet), 0.55);
}

.cdk-card__identity {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
}

.cdk-card__name {
  min-width: 0;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: 'SF Mono', 'Monaco', 'Consolas', monospace;
  font-size: 15px;
  font-weight: 600;
  letter-spacing: 0.2px;
  color: var(--lg-text);
}

.cdk-card__tags {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.cdk-tag {
  margin-inline-end: 0;
  font-weight: 500;
}

.cdk-card__actions {
  display: flex;
  align-items: center;
  gap: 2px;
  flex: none;
  margin-left: auto;
}

.card-action {
  width: 32px;
  height: 32px;
}

.cdk-card__meta {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding-top: 12px;
  border-top: 1px dashed var(--lg-line);
}

.cdk-card__meta-row {
  display: flex;
  align-items: flex-start;
  gap: 12px;
  min-width: 0;
}

.cdk-card__label {
  flex: none;
  width: 56px;
  font-size: 12.5px;
  line-height: 22px;
  color: var(--lg-text-muted);
}

.cdk-card__value {
  flex: 1;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  line-height: 22px;
}

.cdk-card__detail {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-size: 12.5px;
  color: var(--lg-text-secondary);
}

.cdk-card__rewards {
  gap: 6px;
}

.reward-chip {
  display: inline-flex;
  align-items: center;
  padding: 0 8px;
  border: 1px solid transparent;
  border-radius: 999px;
  font-size: 12px;
  font-weight: 500;
  line-height: 20px;
}

.reward-chip--cult {
  color: var(--lg-info-fg);
  background: var(--lg-info-bg);
  border-color: rgba(var(--lg-aurora-violet), 0.22);
}

.reward-chip--ls {
  color: var(--lg-warn-fg);
  background: var(--lg-warn-bg);
  border-color: rgba(250, 173, 20, 0.22);
}

.cdk-card__empty {
  font-size: 12.5px;
  color: var(--lg-text-muted);
}

.cdk-empty {
  padding: 36px 0;
}

.cdk-pagination {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  margin-top: 18px;
  padding-top: 14px;
  border-top: 1px dashed var(--lg-line);
}

.pagination-summary {
  font-size: 12.5px;
  color: var(--lg-text-muted);
}

.pagination-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 10px;
}

.page-size-select {
  width: 112px;
}

.mobile-delete-list {
  max-height: 400px;
  overflow-y: auto;
}

.delete-mobile-card {
  margin-bottom: 8px;
  border-radius: 6px;
}

.delete-card-item {
  display: flex;
  align-items: flex-start;
  margin-bottom: 6px;
  padding: 2px 0;
}

.delete-card-item:last-child {
  margin-bottom: 0;
}

.delete-label {
  font-weight: 500;
  color: var(--lg-text-secondary);
  min-width: 80px;
  flex-shrink: 0;
}

.delete-value {
  color: var(--lg-text);
  word-break: break-all;
}

.delete-confirm-content {
  padding: 8px 0;
}

@media screen and (max-width: 768px) {
  .cdk-card-grid {
    grid-template-columns: 1fr;
  }

  .toolbar {
    gap: 10px;
  }

  .toolbar__row {
    align-items: flex-start;
  }

  .toolbar__meta {
    margin-left: auto;
  }

  .filter-search {
    flex: 1 1 100%;
    max-width: none;
  }

  .filter-select {
    flex: 1;
    width: auto;
    min-width: 0;
  }

  .result-count {
    margin-left: 0;
  }

  .cdk-card {
    padding: 14px;
  }

  .card-action {
    width: 36px;
    height: 36px;
  }

  .cdk-card__label {
    width: 52px;
  }

  .cdk-card__head :deep(.ant-checkbox-wrapper) {
    min-height: 34px;
    display: flex;
    align-items: center;
  }

  .cdk-pagination {
    justify-content: flex-start;
    gap: 8px;
  }

  .pagination-summary {
    width: 100%;
  }

  :deep(.ant-modal) {
    max-width: 100%;
    margin: 0;
    padding: 0 8px;
  }

  :deep(.ant-modal-content) {
    border-radius: 12px;
  }

  :deep(.ant-modal-header) {
    padding: 16px 16px 0;
  }

  :deep(.ant-modal-body) {
    padding: 16px;
  }

  :deep(.ant-modal-footer) {
    padding: 12px 16px;
  }

  :deep(.ant-descriptions-item-label) {
    font-size: 13px;
  }

  :deep(.ant-descriptions-item-content) {
    font-size: 13px;
  }

  .delete-descriptions {
    font-size: 13px;
  }

  .delete-mobile-card {
    padding: 8px;
  }

  .delete-card-item {
    font-size: 13px;
  }
}

@media screen and (min-width: 769px) and (max-width: 1024px) {
  :deep(.ant-modal) {
    max-width: 90%;
  }
}

:deep(.ant-table-wrapper) {
  overflow-x: auto;
}

:deep(.ant-tag) {
  font-weight: 500;
}

@media screen and (max-width: 768px) {
  :deep(.ant-btn) {
    font-size: 13px;
    padding: 4px 12px;
  }

  :deep(.ant-btn-sm) {
    font-size: 12px;
    padding: 2px 8px;
  }

  :deep(.ant-form-item) {
    margin-bottom: 16px;
  }

  :deep(.ant-form-item-label) {
    padding-bottom: 4px;
  }

  :deep(.ant-input) {
    font-size: 16px;
  }

  :deep(.ant-switch) {
    min-width: 44px;
  }
}
</style>
