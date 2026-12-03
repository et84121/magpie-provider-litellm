/**
 * @fileoverview 介面語言：挑選送進 Magpie 的字串該用哪個語系
 *
 * Magpie 的 plugin API 目前沒有 locale，所以外掛自己挑。訊號由強到弱：
 * 1. Magpie 未來若在 hook 參數或 input 傳 locale，直接採用（`localeFromMagpie`）
 * 2. `MAGPIE_LANG`：外掛自己的覆寫，用於測試與明確指定
 * 3. `LC_ALL`、`LC_MESSAGES`、`LANG`：終端機的標準 POSIX 變數，也是 `magpie quota` 真正會看到的
 *
 * 只認三個語系：英文（fallback）、繁體中文（zh-TW）與簡體中文（zh-CN）。
 * 任何看不懂的值一律回英文，不猜測、不跨語系退讓，避免中文使用者看到混語介面。
 */

/** 支援的介面語言 */
export type Locale = "en" | "zh-TW" | "zh-CN";

/** 除英文外的語系，字典以它為索引 */
export type TranslationLocale = Exclude<Locale, "en">;

export const SUPPORTED_LOCALES: readonly Locale[] = ["en", "zh-TW", "zh-CN"];

/** 繁簡判斷用：`Hant` 與台灣／香港地區碼走繁體，其餘中文走簡體 */
const TRADITIONAL_REGIONS = new Set(["tw", "hk", "mo"]);

/**
 * 把各種常見寫法正規化為支援的語系：
 * `zh_TW.UTF-8`、`zh-Hant-HK`、`zh_CN`、`zh-Hans`、`zh`、`en_US.UTF-8`。
 * 中文只帶 `zh` 而沒有任何地區或字集線索時，預設繁體（本外掛的原始語言）。
 * @private
 */
export function normalizeLocale(value: string | null | undefined): Locale | undefined {
  const raw = value?.trim();
  if (!raw) return undefined;

  // LANG 可能是 `zh_TW.UTF-8@modifier`；地區與字集都只看 `@` 之前、`.` 之後捨去
  const clean = raw.split("@", 1)[0].split(".", 1)[0].replace("_", "-").toLowerCase();
  const [language, ...rest] = clean.split("-");
  if (language === "en") return "en";
  if (language !== "zh") return undefined;

  // 先看字集線索（Hant／Hans），再看地區碼
  const tags = rest.filter(Boolean);
  if (tags.includes("hant")) return "zh-TW";
  if (tags.includes("hans")) return "zh-CN";
  const region = tags.find((tag) => /^[a-z]{2}$/.test(tag) && !["hans", "hant"].includes(tag));
  if (region === undefined) return "zh-TW";
  return TRADITIONAL_REGIONS.has(region) ? "zh-TW" : "zh-CN";
}

/**
 * 從環境變數挑語系：`MAGPIE_LANG` 是外掛專用的明確覆寫，優先於 POSIX 變數
 * @private
 */
function localeFromEnv(env: Record<string, string | undefined>): Locale | undefined {
  for (const key of ["MAGPIE_LANG", "LC_ALL", "LC_MESSAGES", "LANG"]) {
    const locale = normalizeLocale(env[key]);
    if (locale !== undefined) return locale;
  }
  return undefined;
}

/**
 * 從 Magpie 傳進來的值挑語系，接受地區字串或帶 `locale`／`language` 欄位的物件。
 * Magpie 目前不傳，這個函式是將來接上 API 後的唯一改動點。
 * @private
 */
export function localeFromMagpie(value: unknown): Locale | undefined {
  if (typeof value === "string") return normalizeLocale(value);
  if (typeof value !== "object" || value === null) return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["locale", "language", "lang"]) {
    const candidate = record[key];
    if (typeof candidate === "string") {
      const locale = normalizeLocale(candidate);
      if (locale !== undefined) return locale;
    }
  }
  return undefined;
}

/**
 * 解析最終介面語言。參數依強度排序，測試可直接注入而不必改動 process.env。
 *
 * @example
 * resolveLocale({ magpie: undefined, env: { LANG: "zh_CN.UTF-8" } }); // "zh-CN"
 * resolveLocale({ magpie: "zh-TW", env: { LANG: "zh_CN.UTF-8" } }); // "zh-TW"
 */
export function resolveLocale(options: { magpie?: unknown; env?: Record<string, string | undefined> } = {}): Locale {
  return localeFromMagpie(options.magpie) ?? localeFromEnv(options.env ?? process.env) ?? "en";
}

/** 送入 Magpie hook 的請求資訊（目前只有 locale 可能來自這裡，其餘欄位外掛不讀） */
export interface LocaleSource {
  locale?: string;
}

/**
 * 把 hook 收到的參數轉成 locale 線索：Magpie 若把 locale 放在 `{ locale }` 物件或直接給字串都能接。
 * @private
 */
export function localeHintFrom(value: LocaleSource | string | undefined): unknown {
  return value;
}
