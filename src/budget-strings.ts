/**
 * @fileoverview 預算與用量視窗的介面字串字典
 *
 * 只有會被 Magpie 顯示的字串放在這裡：視窗 name、display、balance 與 error。
 * 英文是基準，另外兩份必須補齊同樣的 key；`Record<TranslationLocale, …>` 讓漏翻譯在型別檢查就失敗。
 * 佔位符一律用函式組合，不寫 `{0}` 模板，避免各語系自行改順序時對不上。
 */

import type { TranslationLocale } from "./locale.js";

/** 一層預算的字串集 */
interface BudgetStrings {
  /** 週期名稱：每小時、每日、每週、每月、每年 */
  hourly: string;
  daily: string;
  weekly: string;
  monthly: string;
  yearly: string;
  /** 非標準週期，例如 `Every 45m`、`Every 3 months` */
  every: (raw: string) => string;
  months: (count: number) => string;

  /** 沒有週期可標示時的上限列名稱 */
  limit: string;
  /** 花費資訊列：`Key · Monthly spend` 與 `Key total spend` */
  periodSpend: (period: string) => string;
  totalSpend: string;
  /** 團隊金鑰下只看不計的層 */
  notCountedForTeamKeys: string;
  /** 上限明確但用量讀不到 */
  limitUsageUnavailable: (limit: string) => string;
  usageUnavailable: string;
  /** 讀取失敗與部分失敗 */
  readFailed: string;
  readFailedDetail: string;
  partlyReadFailed: string;
  partlyReadFailedDetail: string;
  /** TPM 純顯示列 */
  tokensPerMinute: (count: string) => string;
  /** per-model 摘要 */
  modelLimits: string;
  modelUsed: (amount: string) => string;
  modelUsageUnavailable: string;
  modelLimitsMalformed: (level: string) => string;
  separators: { item: string; field: string };
  /** 剩餘額度 */
  upTo: (amount: string, label: string) => string;
  balance: (amount: string, label: string) => string;
  balanceUsageUnavailable: (name: string) => string;
  remainingUnknown: string;
  spent: (amount: string) => string;
  /** key/info 讀不到 */
  keyInfoError: string;
}

/** 英文是基準，其他語系必須完整對應 */
export const EN_STRINGS: BudgetStrings = {
  hourly: "Hourly",
  daily: "Daily",
  weekly: "Weekly",
  monthly: "Monthly",
  yearly: "Yearly",
  every: (raw) => `Every ${raw}`,
  months: (count) => `Every ${count} months`,

  limit: "Limit",
  periodSpend: (period) => `${period} spend`,
  totalSpend: "total spend",
  notCountedForTeamKeys: "not counted for team keys",
  limitUsageUnavailable: (limit) => `${limit} limit (usage unavailable)`,
  usageUnavailable: "Usage unavailable",
  readFailed: "read failed",
  readFailedDetail: "Read failed, not counted toward remaining budget",
  partlyReadFailed: "partly read failed",
  partlyReadFailedDetail: "Some budget windows are malformed and not counted toward remaining budget",
  tokensPerMinute: (count) => `${count} tokens/min`,
  modelLimits: "Model limits",
  modelUsed: (amount) => `${amount} used`,
  modelUsageUnavailable: "usage unavailable",
  modelLimitsMalformed: (level) => `${level} · some model limits are malformed and were skipped`,
  separators: { item: "; ", field: " · " },
  upTo: (amount, label) => `up to ${amount} (${label})`,
  balance: (amount, label) => `${amount} (${label})`,
  balanceUsageUnavailable: (name) => `${name}, usage unavailable`,
  remainingUnknown: "Remaining budget unknown (part of the budget could not be read)",
  spent: (amount) => `${amount} spent`,
  keyInfoError: "Could not read the LiteLLM key info",
};

/** 繁體中文：外掛原本的語言 */
const ZH_TW_STRINGS: BudgetStrings = {
  hourly: "每小時",
  daily: "每日",
  weekly: "每週",
  monthly: "每月",
  yearly: "每年",
  every: (raw) => `每 ${raw}`,
  months: (count) => `每 ${count} 個月`,

  limit: "上限",
  periodSpend: (period) => `${period} 花費`,
  totalSpend: "累計花費",
  notCountedForTeamKeys: "團隊金鑰不計",
  limitUsageUnavailable: (limit) => `${limit} 上限（用量未取得）`,
  usageUnavailable: "用量未取得",
  readFailed: "讀取失敗",
  readFailedDetail: "讀取失敗，未計入剩餘額度",
  partlyReadFailed: "部分視窗讀取失敗",
  partlyReadFailedDetail: "部分預算視窗格式錯誤，未計入剩餘額度",
  tokensPerMinute: (count) => `${count} tokens/分鐘`,
  modelLimits: "模型額度",
  modelUsed: (amount) => `已用 ${amount}`,
  modelUsageUnavailable: "已用量未取得",
  modelLimitsMalformed: (level) => `${level} · 部分模型額度格式錯誤，已略過`,
  separators: { item: "；", field: " · " },
  upTo: (amount, label) => `最多 ${amount}（${label}）`,
  balance: (amount, label) => `${amount}（${label}）`,
  balanceUsageUnavailable: (name) => `${name}，用量未取得`,
  remainingUnknown: "剩餘額度未知（部分預算讀取失敗）",
  spent: (amount) => `${amount} spent`,
  keyInfoError: "無法取得 LiteLLM 金鑰資訊",
};

/** 簡體中文：用詞與繁體刻意不同（台灣與中國的慣用詞），不是逐字轉換 */
const ZH_CN_STRINGS: BudgetStrings = {
  hourly: "每小时",
  daily: "每日",
  weekly: "每周",
  monthly: "每月",
  yearly: "每年",
  every: (raw) => `每 ${raw}`,
  months: (count) => `每 ${count} 个月`,

  limit: "上限",
  periodSpend: (period) => `${period} 花费`,
  totalSpend: "累计花费",
  notCountedForTeamKeys: "团队密钥不计",
  limitUsageUnavailable: (limit) => `${limit} 上限（用量未获取）`,
  usageUnavailable: "用量未获取",
  readFailed: "读取失败",
  readFailedDetail: "读取失败，未计入剩余额度",
  partlyReadFailed: "部分窗口读取失败",
  partlyReadFailedDetail: "部分预算窗口格式错误，未计入剩余额度",
  tokensPerMinute: (count) => `${count} tokens/分钟`,
  modelLimits: "模型额度",
  modelUsed: (amount) => `已用 ${amount}`,
  modelUsageUnavailable: "已用量未获取",
  modelLimitsMalformed: (level) => `${level} · 部分模型额度格式错误，已跳过`,
  separators: { item: "；", field: " · " },
  upTo: (amount, label) => `最多 ${amount}（${label}）`,
  balance: (amount, label) => `${amount}（${label}）`,
  balanceUsageUnavailable: (name) => `${name}，用量未获取`,
  remainingUnknown: "剩余额度未知（部分预算读取失败）",
  spent: (amount) => `${amount} spent`,
  keyInfoError: "无法获取 LiteLLM 密钥信息",
};

const TRANSLATIONS: Record<TranslationLocale, BudgetStrings> = {
  "zh-TW": ZH_TW_STRINGS,
  "zh-CN": ZH_CN_STRINGS,
};

/**
 * 依 locale 取字串集；英文（含任何未知值）直接回基準字典
 *
 * @example
 * strings("zh-CN").weekly; // "每周"
 */
export function strings(locale: string | undefined): BudgetStrings {
  if (locale === "zh-TW" || locale === "zh-CN") return TRANSLATIONS[locale];
  return EN_STRINGS;
}

/** 括號註記：英文用 `(…)`，中文用全形括號 */
export function annotate(locale: string | undefined, name: string, note: string): string {
  return locale === "zh-TW" || locale === "zh-CN" ? `${name}（${note}）` : `${name} (${note})`;
}
