import Config from '#Config'

const prefix = Config.xiuxian.setting.forceSharp ? '^#' : '^#?'

const generalPatterns = [
  /(修炼|开采|储物袋|洗灵根(十次)?|灵根觉醒|获取灵根|修仙签到|修仙个人信息|我的称号|(一键)?突破|修仙排行|妖兽列表|秘境列表|修仙更多|修仙者人数|撤回加入宗门申请)/,
  /(确认)?(开始|结束)闭关/,
  /设置性别\s*(男|女)?/,
  /设置称号\s*\d*/,
  /(发起|接受|同意)双修\s*\d*|双修列表/
]

const itemPatterns = [
  /(一键)?(使用|出售)丹药\s*\d*(\s*数量[:：]\s*(\d+))?/,
  /(一键)?(学习|出售)功法\s*\d*(\s*数量[:：]\s*(\d+))?/
]

const interactionPatterns = [
  /((随机)?切磋|查询修仙者|(查看|猎杀)妖兽|(查看|探索)秘境(十次|百次)?|(丹药|功法)背包|(一键)?(学习|出售)功法|(取消)?替换灵根|加入宗门|切换ID|(确认)?换绑ID(?:\s+\d+)?|(全部)?(同意|拒绝)宗门成员)\s*\d*/,
  /(修为|灵石|战力|闭关|切磋|签到)榜/
]

const sectPatterns = [
  /(我的|创建|查询|(确认)?(退出|转让|解散))宗门\s*\d*/,
  /宗门(签到|列表|审核|成员|商店|升级|管理|供奉|排行|设置(名称|简介|副宗主|长老|成员|精英))\s*\d*/,
  /重置宗门(名称|简介)\s*\d*/,
  /设置宗门(名称|简介)([\s\S]*)/,
  /宗门(名称|简介)审核(全部)?(通过|拒绝)?\s*\d*/,
  /设置宗门(无需|需要)审核/
]

const redemptionCodePatterns = [/生成(?:通用)?兑换码(.*)/, /删除(?:全部)?兑换码([\s\S]*)/, /使用兑换码(.*)/]

const patterns = [
  ...generalPatterns,
  ...itemPatterns,
  ...interactionPatterns,
  ...sectPatterns,
  ...redemptionCodePatterns
]

const RegExp = {
  get xiuxian() {
    const sources = patterns.map((regex) => regex.source)
    const rule = `${prefix}(?:<@.*?>\\s*)*(${sources.join('|')})(?:\\s*<@.*?>)*\\s*$`
    return rule
  }
}

export default RegExp
