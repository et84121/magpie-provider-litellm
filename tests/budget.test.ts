/**
 * @fileoverview 測試 LiteLLM 多層級預算探測邏輯
 * 回應形狀依 2026-11 實機 /key/info、/user/info、/team/info 回傳與 LiteLLM 原始碼整理，已去除識別資料。
 * 送到 Magpie 的視窗名稱與 display 為英文，斷言直接比對這些英文字串。
 */

import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { formatPeriod, parseDurationToSeconds, queryLiteLLMBudget } from "../src/budget.js";
import { normalizeLocale, resolveLocale, SUPPORTED_LOCALES } from "../src/locale.js";

/** 既有測試固定用英文，不隨跑測試的人的 LANG 變動 */
const EN = { locale: "en" };

const STATUS = Symbol("status");
type HttpError = { [STATUS]: number; body: unknown };

/** 非 2xx 回應，但 body 仍是結構正確的 JSON：用來確認呼叫端看的是狀態碼，而不是 body 的形狀 */
function httpError(status: number, body: unknown = {}): HttpError {
  return { [STATUS]: status, body };
}

function isHttpError(value: unknown): value is HttpError {
  return typeof value === "object" && value !== null && STATUS in value;
}

/** 依 URL 路徑回傳預先設定的回應；未設定的路徑回 404，設為 "error" 則模擬網路失敗 */
function mockLiteLLM(routes: Record<string, unknown>) {
  globalThis.fetch = (async (input: any) => {
    const url = new URL(String(input));
    const reply = routes[url.pathname];
    if (reply === "error") throw new Error("network down");
    if (reply === undefined) return new Response("Not found", { status: 404 });
    if (isHttpError(reply)) return new Response(JSON.stringify(reply.body), { status: reply[STATUS] });
    return new Response(JSON.stringify(reply), { status: 200 });
  }) as any;
}

/** 讀取脫敏後的實機 fixture（見 tests/fixtures/README.md），每次回傳新物件，測試可安心修改 */
const fx = (name: string) => JSON.parse(readFileSync(join(import.meta.dir, "fixtures", name), "utf8"));

const originalFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = originalFetch;
});

describe("budget / parseDurationToSeconds", () => {
  it("正確將天數、小時、分鐘、秒轉換為秒數", () => {
    expect(parseDurationToSeconds("30d")).toBe(30 * 86400);
    expect(parseDurationToSeconds("7d")).toBe(7 * 86400);
    expect(parseDurationToSeconds("24h")).toBe(24 * 3600);
    expect(parseDurationToSeconds("60m")).toBe(3600);
    expect(parseDurationToSeconds("30s")).toBe(30);
    expect(parseDurationToSeconds(undefined)).toBeUndefined();
    expect(parseDurationToSeconds("invalid")).toBeUndefined();
  });
});

describe("budget / formatPeriod", () => {
  it("把 LiteLLM 週期轉為英文週期名稱", () => {
    expect(formatPeriod("1h", "en")).toBe("Hourly");
    expect(formatPeriod("24h", "en")).toBe("Daily");
    expect(formatPeriod("1d", "en")).toBe("Daily");
    expect(formatPeriod("7d", "en")).toBe("Weekly");
    expect(formatPeriod("30d", "en")).toBe("Monthly");
    expect(formatPeriod("1mo", "en")).toBe("Monthly");
    expect(formatPeriod("12mo", "en")).toBe("Yearly");
    expect(formatPeriod("45m", "en")).toBe("Every 45m");
    expect(formatPeriod("3mo", "en")).toBe("Every 3 months");
    expect(formatPeriod(null, "en")).toBe("");
  });

  it("同一組輸入在三種語系各自完整，不混語也不退讓", () => {
    const cases: Array<[string, string, string, string]> = [
      ["1h", "Hourly", "每小時", "每小时"],
      ["7d", "Weekly", "每週", "每周"],
      ["3mo", "Every 3 months", "每 3 個月", "每 3 个月"],
      ["45m", "Every 45m", "每 45m", "每 45m"],
    ];
    for (const [duration, en, zhTW, zhCN] of cases) {
      expect(formatPeriod(duration, "en")).toBe(en);
      expect(formatPeriod(duration, "zh-TW")).toBe(zhTW);
      expect(formatPeriod(duration, "zh-CN")).toBe(zhCN);
    }
  });
});

describe("budget / queryLiteLLMBudget", () => {
  it("團隊金鑰：Key 的 7d 上限會計入剩餘額度，User 的 30d 上限不計入（個人預算不適用於團隊金鑰）", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 38.08,
          max_budget: 100,
          budget_duration: "7d",
          budget_reset_at: "2026-11-23T00:00:00+00:00",
          user_id: "u-1",
          team_id: "t-1",
        },
      },
      "/user/info": {
        user_info: { spend: 99.67, max_budget: 200, budget_duration: "30d", budget_reset_at: "2026-12-01T00:00:00Z" },
      },
      "/team/info": { team_info: { spend: 238.7, max_budget: 2000, budget_duration: "30d" }, team_memberships: [] },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const key = usage.windows.find((w) => w.name === "Key · Weekly")!;
    expect(key.limit).toBe(100);
    expect(key.amount).toBe(38.08);
    expect(key.used).toBe(38);
    expect(key.resetsAt).toBe("2026-11-23T00:00:00.000Z");
    expect(key.span).toBe(7 * 86400);
    expect(key.aside).toBeUndefined();

    const user = usage.windows.find((w) => w.name.startsWith("User · Monthly"))!;
    expect(user.name).toBe("User · Monthly (not counted for team keys)");
    expect(user.used).toBeUndefined();
    expect(user.aside).toBe(true);

    // Key 主上限列已呈現總花費，不再重複列出總花費
    expect(usage.windows.some((w) => w.name === "Key total spend")).toBe(false);

    const team = usage.windows.find((w) => w.name === "Team · Monthly")!;
    expect(team.limit).toBe(2000);

    // 會擋的 Key 排在前面，剩餘額度以它為準
    expect(usage.windows[0].name).toBe("Key · Weekly");
    expect(usage.balance).toBe("$61.92 (Key · Weekly)");
    expect(usage.user).toBe("u-1");
  });

  it("個人金鑰（無 team_id）：User 上限會擋，計入剩餘額度", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 73.35, max_budget: null, user_id: "alice@example.com", team_id: null } },
      "/user/info": {
        user_info: { spend: 73.35, max_budget: 500, budget_duration: "30d", budget_reset_at: "2026-12-01T00:00:00Z" },
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const user = usage.windows.find((w) => w.name === "User · Monthly")!;
    expect(user.used).toBe(15);
    expect(user.display).toBe("$73.35 / $500.00");
    expect(usage.balance).toBe("$426.65 (User · Monthly)");
  });

  it("多視窗 budget_limits：每個視窗各一條，用量來自 budget_limits_usage", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 12,
          max_budget: null,
          user_id: "u",
          team_id: null,
          budget_limits: [
            { budget_duration: "24h", max_budget: 10, reset_at: "2026-11-19T00:00:00+00:00" },
            { budget_duration: "30d", max_budget: 100, reset_at: "2026-12-01T00:00:00+00:00" },
          ],
          budget_limits_usage: { "24h": { current_spend: 4 }, "30d": { current_spend: 12 } },
        },
      },
      "/user/info": { user_info: { spend: 0 } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const daily = usage.windows.find((w) => w.name === "Key · Daily")!;
    expect(daily.amount).toBe(4);
    expect(daily.limit).toBe(10);
    expect(daily.used).toBe(40);
    expect(daily.resetsAt).toBe("2026-11-19T00:00:00.000Z");
    expect(daily.span).toBe(86400);

    const monthly = usage.windows.find((w) => w.name === "Key · Monthly")!;
    expect(monthly.used).toBe(12);

    // 最緊的是每日（剩 $6），即使月度用量百分比較低也不影響
    expect(usage.balance).toBe("$6.00 (Key · Daily)");
  });

  it("多視窗但用量讀不到：照實標示上限，剩餘額度以上限為上界並標示 up to", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 0,
          user_id: "u",
          budget_limits: [{ budget_duration: "1h", max_budget: 1 }],
          budget_limits_usage: null,
        },
      },
      "/user/info": { user_info: { spend: 0 } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const hourly = usage.windows.find((w) => w.name === "Key · Hourly")!;
    expect(hourly.display).toBe("$1.00 limit (usage unavailable)");
    expect(hourly.used).toBeUndefined();
    expect(usage.balance).toBe("up to $1.00 (Key · Hourly, usage unavailable)");
  });

  it("per-model 預算：合併成一條字串摘要，不展開成多條視窗", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 5,
          user_id: "u",
          model_max_budget_usage: {
            "claude-opus-5": { current_spend: 3.5, budget_limit: 200, time_period: "1mo" },
            "gpt-6-luna": { current_spend: 0, budget_limit: 10, time_period: "1d" },
          },
        },
      },
      "/user/info": { user_info: { spend: 0 } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const modelWindows = usage.windows.filter((w) => w.name === "Model limits");
    expect(modelWindows.length).toBe(1);
    expect(modelWindows[0].display).toContain("Key · claude-opus-5 $200.00 Monthly ($3.50 used)");
    expect(modelWindows[0].display).toContain("Key · gpt-6-luna $10.00 Daily ($0.00 used)");
    // 多條條目之間用分號分隔，仍是一條視窗
    expect(modelWindows[0].display).toContain("; ");
    // 沒有任何上限層的 key 只剩累計花費，不應被 per-model 字串影響剩餘額度
    expect(usage.balance).toBe("$5.00 spent");
  });

  it("無上限的 key 只顯示累計花費（週期有設定時標示週期）", async () => {
    mockLiteLLM({
      "/key/info": {
        info: { spend: 50, max_budget: null, budget_duration: "30d", user_id: "bob", team_id: null },
      },
      "/user/info": { user_info: { spend: 50, max_budget: null } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const keyOnly = usage.windows.find((w) => w.name === "Key · Monthly spend")!;
    expect(keyOnly.display).toBe("$50.00");
    // 沒有上限可算比例：只給 display，不給 amount，Magpie 才不會顯示誤導的百分比
    expect(keyOnly.amount).toBeUndefined();
    expect(keyOnly.aside).toBe(true);
    expect(usage.windows.find((w) => w.name === "User Monthly spend")).toBeUndefined();
    expect(usage.windows.find((w) => w.name === "User total spend")).toBeDefined();
    expect(usage.balance).toBe("$50.00 spent");
  });

  it("budget_limits 沒有任何有效上限時，仍顯示 Key 的花費", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 12,
          max_budget: null,
          user_id: null,
          team_id: null,
          budget_limits: [{ budget_duration: "24h", max_budget: null }],
        },
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.used !== undefined || w.name.startsWith("Key · Daily"))).toBe(false);
    expect(usage.windows.find((w) => w.name === "Key total spend")?.display).toBe("$12.00");
    expect(usage.balance).toBe("$12.00 spent");
  });

  it("Team 成員：僅在 team_memberships 找到該使用者的成員預算時顯示", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 10, user_id: "member-1", team_id: "t-1" } },
      "/team/info": {
        team_info: { spend: 100, max_budget: null },
        team_memberships: [
          { user_id: "other", spend: 0, litellm_budget_table: { max_budget: 50, budget_duration: "30d" } },
          {
            user_id: "member-1",
            spend: 10,
            litellm_budget_table: { max_budget: 50, budget_duration: "30d", budget_reset_at: "2026-12-01T00:00:00Z" },
          },
        ],
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const member = usage.windows.find((w) => w.name === "Team member · Monthly")!;
    expect(member.limit).toBe(50);
    expect(member.amount).toBe(10);
    expect(member.used).toBe(20);
    expect(usage.balance).toBe("$40.00 (Team member · Monthly)");
  });

  it("Team 成員：找不到該使用者的成員預算時不顯示此層", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 10, user_id: "member-1", team_id: "t-1" } },
      "/team/info": { team_info: { spend: 100 }, team_memberships: [] },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name.startsWith("Team member"))).toBe(false);
  });

  it("團隊預設成員上限：成員沒有個別上限時套用 team_member_budget（對齊 LiteLLM）", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 10, user_id: "member-9", team_id: "t-1" } },
      "/team/info": {
        team_info: { spend: 100, max_budget: null, team_member_budget: 30, team_member_budget_duration: "30d" },
        team_memberships: [],
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    // team_memberships 沒有該成員的列 → 花費未知，不以 0 計；上限仍是團隊預設，剩餘額度以上限為上界
    const member = usage.windows.find((w) => w.name === "Team member · Monthly")!;
    expect(member.limit).toBe(30);
    expect(member.amount).toBeUndefined();
    expect(member.used).toBeUndefined();
    expect(usage.balance).toBe("up to $30.00 (Team member · Monthly, usage unavailable)");
  });

  it("團隊預設成員上限：優先讀 /team/info 的 team_member_budget_table", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 10, user_id: "member-9", team_id: "t-1" } },
      "/team/info": {
        team_info: {
          spend: 100,
          max_budget: null,
          team_member_budget: 30,
          team_member_budget_duration: "30d",
          team_member_budget_table: { max_budget: 80, budget_duration: "7d" },
        },
        team_memberships: [],
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const member = usage.windows.find((w) => w.name === "Team member · Weekly")!;
    expect(member.limit).toBe(80);
    expect(usage.windows.some((w) => w.name === "Team member · Monthly")).toBe(false);
  });

  it("成員個別上限優先於團隊預設", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 5, user_id: "member-9", team_id: "t-1" } },
      "/team/info": {
        team_info: { spend: 100, max_budget: null, team_member_budget: 30, team_member_budget_duration: "30d" },
        team_memberships: [
          { user_id: "member-9", spend: 5, litellm_budget_table: { max_budget: 50, budget_duration: "30d" } },
        ],
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const member = usage.windows.find((w) => w.name === "Team member · Monthly")!;
    expect(member.limit).toBe(50);
    expect(member.amount).toBe(5);
  });

  it("降級：user/info 與 team/info 失敗時，仍回傳 key 層，並列出讀取失敗的團隊層", async () => {
    mockLiteLLM({
      "/key/info": {
        info: { spend: 38.08, max_budget: 100, budget_duration: "7d", user_id: "u", team_id: "t" },
      },
      "/user/info": "error",
      // 非 2xx 但 body 結構正確：若呼叫端不檢查狀態碼，團隊上限會被誤讀進來
      "/team/info": httpError(403, { team_info: { spend: 238.7, max_budget: 2000, budget_duration: "30d" } }),
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const names = usage.windows.map((w) => w.name);
    expect(names).toContain("Key · Weekly");
    expect(names).toContain("Team (read failed)");
    expect(names).not.toContain("Team · Monthly");
    expect(names).not.toContain("User (read failed)");
    // 團隊強制上限可能存在，剩餘額度只能是上界
    expect(usage.balance).toBe("up to $61.92 (Key · Weekly)");
    expect(usage.error).toBeUndefined();
  });

  it("團隊金鑰的 User 層讀取失敗不影響剩餘額度（該層本來就不計入）", async () => {
    mockLiteLLM({
      "/key/info": {
        info: { spend: 38.08, max_budget: 100, budget_duration: "7d", user_id: "u", team_id: "t" },
      },
      "/user/info": "error",
      "/team/info": { team_info: { spend: 10, max_budget: null }, team_memberships: [] },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name === "User (read failed)")).toBe(false);
    expect(usage.balance).toBe("$61.92 (Key · Weekly)");
  });

  it("key/info 失敗時回傳 error，而不是假裝有花費", async () => {
    mockLiteLLM({ "/key/info": httpError(401, { info: { spend: 999, max_budget: 1 } }) });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "bad", undefined, EN);
    expect(usage.windows).toEqual([]);
    expect(usage.error).toBe("Could not read the LiteLLM key info");
  });

  it("上限為 0 是真的 $0 上限（LiteLLM 會擋請求）：已用盡、剩餘 $0；null 才是無上限", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 1, max_budget: 0, user_id: "u", team_id: null } },
      "/user/info": { user_info: { spend: 1, max_budget: null, budget_duration: "30d" } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const key = usage.windows.find((w) => w.name === "Key · Limit")!;
    expect(key.limit).toBe(0);
    expect(key.used).toBe(100);
    expect(usage.balance).toBe("$0.00 (Key · Limit)");
  });

  it("超支時百分比照實超過 100，不截斷", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 150, max_budget: 100, user_id: "u", team_id: null } },
      "/user/info": { user_info: { spend: 150, max_budget: null } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.find((w) => w.name === "Key · Limit")!.used).toBe(150);
  });

  it("上限為 null 視為無上限，只列花費資訊，不產生進度條", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 1, max_budget: null, user_id: "u", team_id: null } },
      "/user/info": { user_info: { spend: 1, max_budget: null, budget_duration: "30d" } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.used !== undefined)).toBe(false);
    expect(usage.balance).toBe("$1.00 spent");
  });

  it("剩餘額度取剩餘金額最少者，而非用量百分比最高者", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 8,
          user_id: "u",
          team_id: null,
          budget_limits: [{ budget_duration: "24h", max_budget: 10 }],
          budget_limits_usage: { "24h": { current_spend: 8 } },
        },
      },
      // 個人預算用量 85%（比 Key 的 80% 高），但只剩 $150；Key 24h 只剩 $2，先擋住請求
      "/user/info": { user_info: { spend: 850, max_budget: 1000, budget_duration: "30d" } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows[0].name).toBe("User · Monthly");
    expect(usage.balance).toBe("$2.00 (Key · Daily)");
  });

  it("團隊金鑰下，User 層的模型上限不列入模型額度，Key 層的仍列出", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 0,
          user_id: "u",
          team_id: "t",
          model_max_budget_usage: { "gpt-x": { current_spend: 1, budget_limit: 9, time_period: "1d" } },
        },
      },
      "/user/info": {
        user_info: {
          spend: 0,
          model_max_budget_usage: { "claude-y": { current_spend: 3, budget_limit: 200, time_period: "1mo" } },
        },
      },
      "/team/info": { team_info: { spend: 0, max_budget: null }, team_memberships: [] },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const modelWindow = usage.windows.find((w) => w.name === "Model limits")!;
    expect(modelWindow.display).toContain("Key · gpt-x");
    expect(modelWindow.display).not.toContain("claude-y");
  });
});

describe("budget / 實機 fixture（脫敏）", () => {
  it("團隊金鑰：Key 週上限計入剩餘額度，User 與 Team 層正確標示", async () => {
    // 測試環境：key 有 $100/7d，user 有 $200/30d，team 有 $2000/30d
    const keyInfo = fx("test-key-info.json");
    const userInfo = fx("test-user-info.json");
    const teamInfo = fx("test-team-info.json");
    // fixture 的 user_id 對應關係必須保留，否則成員情境的測試不成立
    expect(keyInfo.info.user_id).toBe(teamInfo.key_user_id);
    mockLiteLLM({
      "/key/info": keyInfo,
      "/user/info": userInfo,
      "/team/info": teamInfo,
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    expect(usage.windows.find((w) => w.name === "Key · Weekly")?.limit).toBe(100);
    expect(usage.windows.find((w) => w.name === "Team · Monthly")?.limit).toBe(2000);
    expect(usage.windows.find((w) => w.name === "User · Monthly (not counted for team keys)")).toBeDefined();
    expect(usage.balance).toBe(`$${(100 - keyInfo.info.spend).toFixed(2)} (Key · Weekly)`);
  });

  it("實機情境 A：成員在 members_with_roles 內、但 team_memberships 無紀錄，團隊無預設上限 → 不顯示成員層", async () => {
    mockLiteLLM({
      "/key/info": fx("test-key-info.json"),
      "/user/info": fx("test-user-info.json"),
      "/team/info": fx("test-team-info.json"),
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name.startsWith("Team member"))).toBe(false);
  });

  it("實機情境 B：成員在 team_memberships 內但 max_budget 為 null，團隊無預設上限 → 不顯示成員層", async () => {
    const keyInfo = fx("test-key-info.json");
    keyInfo.info.user_id = "member-1";
    mockLiteLLM({ "/key/info": keyInfo, "/team/info": fx("test-team-info.json") });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name.startsWith("Team member"))).toBe(false);
  });

  it("【合成情境】成員在 membership 內且有上限 → 顯示成員層（實機無此案例，以 fixture 注入驗證路徑）", async () => {
    const teamInfo = fx("test-team-info.json");
    const keyInfo = fx("test-key-info.json");
    // 實機情境：key 使用者（member-10）沒有 membership，這裡先確認前提再注入
    const membership = teamInfo.team_memberships.find((m: any) => m.user_id === keyInfo.info.user_id);
    expect(membership).toBeUndefined();

    // 把 members_with_roles 的第一位成員的 membership 做出一筆有上限的紀錄
    const memberId = teamInfo.team_info.members_with_roles[0].user_id;
    keyInfo.info.user_id = memberId;
    teamInfo.team_memberships = [
      { user_id: memberId, spend: 10, litellm_budget_table: { max_budget: 50, budget_duration: "30d" } },
    ];
    mockLiteLLM({ "/key/info": keyInfo, "/team/info": teamInfo });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const member = usage.windows.find((w) => w.name === "Team member · Monthly");
    expect(member?.limit).toBe(50);
    expect(member?.amount).toBe(10);
  });
});

describe("budget / TPM 設定上限顯示列", () => {
  /** 團隊金鑰的基本回應：Key 週上限用來驗證 TPM 不影響預算。
   * @private
   */
  function teamKeyRoutes(keyTpm: unknown, teamTpm: unknown) {
    return {
      "/key/info": {
        info: {
          spend: 38.08,
          max_budget: 100,
          budget_duration: "7d",
          user_id: "u-1",
          team_id: "t-1",
          tpm_limit: keyTpm,
        },
      },
      "/user/info": { user_info: { spend: 10 } },
      "/team/info": {
        team_info: { spend: 238.7, max_budget: 2000, budget_duration: "30d", tpm_limit: teamTpm },
        team_memberships: [],
      },
    };
  }

  it("有效設定：Key 與 Team 的 TPM 各列一條純顯示視窗，tokens 千分位顯示", async () => {
    mockLiteLLM(teamKeyRoutes(1000000, 2500000));

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const keyTpm = usage.windows.find((w) => w.name === "LiteLLM Key TPM limit")!;
    expect(keyTpm.display).toBe("1,000,000 tokens/min");
    expect(keyTpm.aside).toBe(true);

    const teamTpm = usage.windows.find((w) => w.name === "LiteLLM Team TPM limit")!;
    expect(teamTpm.display).toBe("2,500,000 tokens/min");
    expect(teamTpm.aside).toBe(true);
  });

  it("TPM 列不帶 amount、limit、used、resetsAt、span，避免被當成即時用量或進度條", async () => {
    mockLiteLLM(teamKeyRoutes(1000000, 2500000));

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    for (const name of ["LiteLLM Key TPM limit", "LiteLLM Team TPM limit"]) {
      const row = usage.windows.find((w) => w.name === name)!;
      expect(row.amount).toBeUndefined();
      expect(row.limit).toBeUndefined();
      expect(row.used).toBeUndefined();
      expect(row.resetsAt).toBeUndefined();
      expect(row.span).toBeUndefined();
    }
  });

  it("缺值或無效值不顯示，也不當成 0", async () => {
    for (const invalid of [null, undefined, 0, -5, 1.5, Number.MAX_SAFE_INTEGER + 1, "2000000"]) {
      mockLiteLLM(teamKeyRoutes(invalid, invalid));

      const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

      expect(usage.windows.some((w) => w.name.includes("TPM"))).toBe(false);
    }
  });

  it("團隊讀取失敗時不顯示 Team TPM 列，Key TPM 仍顯示", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 1, team_id: "t-1", tpm_limit: 500000 } },
      "/team/info": httpError(500),
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    expect(usage.windows.find((w) => w.name === "LiteLLM Key TPM limit")?.display).toBe("500,000 tokens/min");
    expect(usage.windows.some((w) => w.name === "LiteLLM Team TPM limit")).toBe(false);
    expect(usage.windows.find((w) => w.name === "Team (read failed)")).toBeDefined();
  });

  it("TPM 設定不影響美元 budget：剩餘額度、排序與其他視窗與沒有 TPM 時完全相同", async () => {
    mockLiteLLM(teamKeyRoutes(null, null));
    const without = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    mockLiteLLM(teamKeyRoutes(1000000, 2500000));
    const withTpm = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);

    const budgetWindows = withTpm.windows.filter((w) => !w.name.includes("TPM"));
    expect(withTpm.balance).toBe(without.balance);
    expect(withTpm.balance).toBe("$61.92 (Key · Weekly)");
    expect(budgetWindows).toEqual(without.windows);
    expect(withTpm.windows[0].name).toBe("Key · Weekly");
  });
});

describe("budget / 驗證邊界：缺值、格式錯誤與部分讀取失敗", () => {
  it("缺少 spend 時用量未取得，不以 0 計：上限以 limit 為上界並標示 up to", async () => {
    mockLiteLLM({
      "/key/info": { info: { max_budget: 100, budget_duration: "7d", user_id: "u", team_id: null } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const key = usage.windows.find((w) => w.name === "Key · Weekly")!;
    expect(key.limit).toBe(100);
    expect(key.amount).toBeUndefined();
    expect(key.used).toBeUndefined();
    expect(usage.balance).toBe("up to $100.00 (Key · Weekly, usage unavailable)");
  });

  it("明確的 0 花費仍是有效用量：顯示 0%，剩餘額度為完整上限", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 0, max_budget: 100, budget_duration: "7d", user_id: null, team_id: null } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const key = usage.windows.find((w) => w.name === "Key · Weekly")!;
    expect(key.amount).toBe(0);
    expect(key.used).toBe(0);
    expect(usage.balance).toBe("$100.00 (Key · Weekly)");
  });

  it("花費格式錯誤（字串）的使用者層讀取失敗：列出讀取失敗且剩餘額度不宣稱為已知", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 1, user_id: "alice", team_id: null } },
      "/user/info": { user_info: { spend: "12", max_budget: 500, budget_duration: "30d" } },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name === "User (read failed)")).toBe(true);
    expect(usage.windows.some((w) => w.name === "User · Monthly")).toBe(false);
    expect(usage.balance).toBe("Remaining budget unknown (part of the budget could not be read)");
  });

  it("無法解析的 duration：保留上限與標籤，但不產生 span；0d 也不產生 span", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 10, max_budget: 100, budget_duration: "abc", user_id: "u", team_id: null } },
    });
    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const key = usage.windows.find((w) => w.name === "Key · Every abc")!;
    expect(key.limit).toBe(100);
    expect(key.span).toBeUndefined();

    expect(parseDurationToSeconds("0d")).toBeUndefined();
    expect(parseDurationToSeconds("1w")).toBe(604800);
    expect(parseDurationToSeconds("1mo")).toBeUndefined();
    expect(formatPeriod("1w", "en")).toBe("Weekly");
  });

  it("budget_limits 單一條目格式錯誤：其餘有效視窗照常顯示，剩餘額度標示 up to 與部分失敗", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 3,
          user_id: "u",
          team_id: null,
          budget_limits: [
            { budget_duration: "24h", max_budget: 10 },
            { budget_duration: 5, max_budget: 10 },
            { budget_duration: "30d", max_budget: "x" },
          ],
          budget_limits_usage: { "24h": { current_spend: 3 } },
        },
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name === "Key · Daily" && w.used === 30)).toBe(true);
    expect(usage.windows.some((w) => w.name === "Key (partly read failed)")).toBe(true);
    expect(usage.balance).toBe("up to $7.00 (Key · Daily)");
  });

  it("團隊層讀取失敗時，Key 層仍顯示；團隊與成員列為讀取失敗，剩餘額度不宣稱為已知", async () => {
    mockLiteLLM({
      "/key/info": {
        info: { spend: 38, max_budget: 100, budget_duration: "7d", user_id: "member-10", team_id: "t-1" },
      },
      "/user/info": { user_info: { spend: 99, max_budget: 200, budget_duration: "30d" } },
      "/team/info": httpError(500),
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name === "Key · Weekly" && w.used === 38)).toBe(true);
    expect(usage.windows.some((w) => w.name === "Team (read failed)")).toBe(true);
    expect(usage.windows.some((w) => w.name === "Team member (read failed)")).toBe(true);
    expect(usage.balance).toBe("up to $62.00 (Key · Weekly)");
  });

  it("成員列格式錯誤：成員層列為讀取失敗，不套用團隊預設", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 5, user_id: "member-9", team_id: "t-1" } },
      "/team/info": {
        team_info: { spend: 100, max_budget: null, team_member_budget: 30, team_member_budget_duration: "30d" },
        team_memberships: [{ user_id: "member-9", spend: "5", litellm_budget_table: null }],
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    expect(usage.windows.some((w) => w.name === "Team member (read failed)")).toBe(true);
    expect(usage.windows.some((w) => w.name === "Team member · Monthly")).toBe(false);
  });

  it("per-model 條目缺少 current_spend 顯示 usage unavailable，無效 limit 則略過並標示", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 1,
          user_id: "u",
          team_id: null,
          model_max_budget_usage: {
            "claude-a": { budget_limit: 50, time_period: "1d" },
            "claude-b": { current_spend: 2, budget_limit: "not-a-number", time_period: "1d" },
          },
        },
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const models = usage.windows.find((w) => w.name === "Model limits")!;
    expect(models.display).toContain("claude-a $50.00 Daily (usage unavailable)");
    expect(models.display).toContain("some model limits are malformed and were skipped");
    expect(models.display).not.toContain("claude-b");
  });
});

describe("budget / 顯示字串不得含中文（Magpie 沒有 locale）", () => {
  /** CJK 統一表意文字，涵蓋本專案原本使用的中文 */
  const CJK = /[\u4e00-\u9fff]/;

  it("每個視窗的 name 與 display、balance、error 都是英文", async () => {
    mockLiteLLM({
      "/key/info": {
        info: {
          spend: 12,
          max_budget: 100,
          budget_duration: "7d",
          user_id: "member-1",
          team_id: "t-1",
          tpm_limit: 1000000,
          model_max_budget_usage: { "gpt-x": { current_spend: 1, budget_limit: 9, time_period: "1d" } },
        },
      },
      "/user/info": { user_info: { spend: 3, max_budget: 500, budget_duration: "30d" } },
      "/team/info": {
        team_info: { spend: 20, max_budget: 2000, budget_duration: "30d", tpm_limit: 2500000 },
        team_memberships: [
          { user_id: "member-1", spend: 1, litellm_budget_table: { max_budget: 50, budget_duration: "7d" } },
        ],
      },
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const texts = [usage.balance, ...usage.windows.flatMap((w) => [w.name, w.display])].filter(
      (text): text is string => typeof text === "string",
    );

    expect(texts.length).toBeGreaterThan(0);
    for (const text of texts) expect(text).not.toMatch(CJK);
  });

  it("讀取失敗與用量未取得的情境也是英文", async () => {
    mockLiteLLM({
      "/key/info": { info: { spend: 1, max_budget: 10, budget_duration: "1h", user_id: "member-1", team_id: "t-1" } },
      "/user/info": { user_info: { spend: "12" } },
      "/team/info": httpError(500),
    });

    const usage = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, EN);
    const texts = [usage.balance, ...usage.windows.flatMap((w) => [w.name, w.display])].filter(
      (text): text is string => typeof text === "string",
    );
    for (const text of texts) expect(text).not.toMatch(CJK);
  });
});

describe("locale / 語系訊號", () => {
  it("常見寫法都正規化到支援的三種語系", () => {
    const cases: Array<[string, "en" | "zh-TW" | "zh-CN"]> = [
      ["en", "en"],
      ["en_US.UTF-8", "en"],
      ["en-GB", "en"],
      ["zh_TW.UTF-8", "zh-TW"],
      ["zh-Hant", "zh-TW"],
      ["zh-Hant-HK", "zh-TW"],
      ["zh_TW", "zh-TW"],
      ["zh", "zh-TW"],
      ["zh_CN.UTF-8", "zh-CN"],
      ["zh-Hans", "zh-CN"],
      ["zh_SG", "zh-CN"],
      ["ZH-cn", "zh-CN"],
    ];
    for (const [input, expected] of cases) expect(normalizeLocale(input)).toBe(expected);
  });

  it("空值、C/POSIX 與不認識的語言回 undefined，由呼叫端退到英文", () => {
    for (const input of [undefined, null, "", "  ", "C", "C.UTF-8", "POSIX", "fr_FR.UTF-8", "ja_JP"])
      expect(normalizeLocale(input)).toBeUndefined();
  });

  it("優先序：Magpie 傳入 > MAGPIE_LANG > LC_ALL > LC_MESSAGES > LANG > 英文", () => {
    const zhTW = { LANG: "zh_TW.UTF-8" };
    const zhCN = { LANG: "zh_CN.UTF-8" };

    expect(resolveLocale({ magpie: "zh-CN", env: zhTW })).toBe("zh-CN");
    expect(resolveLocale({ magpie: { locale: "zh-CN" }, env: zhTW })).toBe("zh-CN");
    expect(resolveLocale({ magpie: { language: "zh-TW" }, env: zhCN })).toBe("zh-TW");
    expect(resolveLocale({ magpie: "fr", env: zhCN })).toBe("zh-CN");
    expect(resolveLocale({ env: { ...zhCN, MAGPIE_LANG: "zh-TW" } })).toBe("zh-TW");
    expect(resolveLocale({ env: { LANG: "en_US.UTF-8", LC_MESSAGES: "zh_CN.UTF-8" } })).toBe("zh-CN");
    expect(resolveLocale({ env: { LANG: "zh_CN.UTF-8", LC_ALL: "zh_TW.UTF-8" } })).toBe("zh-TW");
    expect(resolveLocale({ env: { LANG: "C.UTF-8" } })).toBe("en");
    expect(resolveLocale({ env: {} })).toBe("en");
  });

  it("只宣告三種語系，避免出現沒有字典的 locale", () => {
    expect(SUPPORTED_LOCALES).toEqual(["en", "zh-TW", "zh-CN"]);
  });
});

describe("locale / 三種語系的用量輸出", () => {
  /** 團隊金鑰：Key 有 7d 上限、User 的 30d 上限不計、Team 有 30d 上限 */
  function teamKeyRoutes() {
    return {
      "/key/info": {
        info: {
          spend: 38.08,
          max_budget: 100,
          budget_duration: "7d",
          user_id: "u-1",
          team_id: "t-1",
          tpm_limit: 1000000,
          model_max_budget_usage: { "gpt-x": { current_spend: 1, budget_limit: 9, time_period: "1d" } },
        },
      },
      "/user/info": { user_info: { spend: 99.67, max_budget: 200, budget_duration: "30d" } },
      "/team/info": { team_info: { spend: 238.7, max_budget: 2000, budget_duration: "30d" }, team_memberships: [] },
    };
  }

  const run = async (locale: string) => {
    mockLiteLLM(teamKeyRoutes());
    return queryLiteLLMBudget("http://localhost:4000", "k", undefined, { locale });
  };

  it("英文", async () => {
    const usage = await run("en");
    expect(usage.windows[0].name).toBe("Key · Weekly");
    expect(usage.balance).toBe("$61.92 (Key · Weekly)");
    expect(usage.windows.find((w) => w.name === "User · Monthly (not counted for team keys)")).toBeDefined();
    expect(usage.windows.find((w) => w.name === "LiteLLM Key TPM limit")?.display).toBe("1,000,000 tokens/min");
    expect(usage.windows.find((w) => w.name === "Model limits")?.display).toContain(
      "Key · gpt-x $9.00 Daily ($1.00 used)",
    );
  });

  it("繁體中文", async () => {
    const usage = await run("zh-TW");
    expect(usage.windows[0].name).toBe("Key · 每週");
    expect(usage.balance).toBe("$61.92（Key · 每週）");
    expect(usage.windows.find((w) => w.name === "User · 每月（團隊金鑰不計）")).toBeDefined();
    expect(usage.windows.find((w) => w.name === "LiteLLM Key TPM limit")?.display).toBe("1,000,000 tokens/分鐘");
    expect(usage.windows.find((w) => w.name === "模型額度")?.display).toContain("Key · gpt-x $9.00 每日（已用 $1.00）");
  });

  it("簡體中文：用中國慣用詞，不是繁體逐字轉換", async () => {
    const usage = await run("zh-CN");
    expect(usage.windows[0].name).toBe("Key · 每周");
    expect(usage.balance).toBe("$61.92（Key · 每周）");
    expect(usage.windows.find((w) => w.name === "User · 每月（团队密钥不计）")).toBeDefined();
    expect(usage.windows.find((w) => w.name === "LiteLLM Key TPM limit")?.display).toBe("1,000,000 tokens/分钟");
    expect(usage.windows.find((w) => w.name === "模型额度")?.display).toContain("Key · gpt-x $9.00 每日（已用 $1.00）");
    // 關鍵詞確實是簡體用詞，而不是繁體字
    const text = usage.windows.map((w) => `${w.name} ${w.display}`).join(" ");
    expect(text).toContain("额度");
    expect(text).not.toContain("額度");
  });

  it("每個語系的顯示文字不含其他語系的字：英文無中文，簡中不出現繁體專用字", async () => {
    const en = await run("en");
    const zhCN = await run("zh-CN");
    const enText = [en.balance, ...en.windows.flatMap((w) => [w.name, w.display])].join(" ");
    const cnText = [zhCN.balance, ...zhCN.windows.flatMap((w) => [w.name, w.display])].join(" ");

    expect(enText).not.toMatch(/[\u4e00-\u9fff]/);
    for (const traditional of ["額", "團隊", "讀取", "獲取", "計入", "金鑰", "視窗", "週"]) {
      expect(cnText).not.toContain(traditional);
    }
  });

  it("讀取失敗與用量未取得也跟著語系", async () => {
    mockLiteLLM({
      "/key/info": { info: { max_budget: 100, budget_duration: "7d", user_id: "u", team_id: "t" } },
      "/user/info": "error",
      "/team/info": httpError(500),
    });
    const tw = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, { locale: "zh-TW" });
    expect(tw.windows.some((w) => w.name === "Team（讀取失敗）")).toBe(true);
    expect(tw.windows.some((w) => w.name === "Team member（讀取失敗）")).toBe(true);
    expect(tw.balance).toBe("最多 $100.00（Key · 每週，用量未取得）");
    expect(tw.windows.find((w) => w.name === "Key · 每週")?.display).toBe("$100.00 上限（用量未取得）");

    const cn = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, { locale: "zh-CN" });
    expect(cn.windows.some((w) => w.name === "Team（读取失败）")).toBe(true);
    expect(cn.balance).toBe("最多 $100.00（Key · 每周，用量未获取）");

    mockLiteLLM({ "/key/info": httpError(401) });
    const error = await queryLiteLLMBudget("http://localhost:4000", "k", undefined, { locale: "zh-CN" });
    expect(error.error).toBe("无法获取 LiteLLM 密钥信息");
  });

  it("不指定 locale 時跟著環境，MAGPIE_LANG 可覆寫", async () => {
    const saved = { ...process.env };
    try {
      process.env.MAGPIE_LANG = "zh-CN";
      delete process.env.LC_ALL;
      delete process.env.LC_MESSAGES;
      process.env.LANG = "en_US.UTF-8";
      mockLiteLLM(teamKeyRoutes());
      const usage = await queryLiteLLMBudget("http://localhost:4000", "k");
      expect(usage.windows[0].name).toBe("Key · 每周");
    } finally {
      for (const key of Object.keys(process.env)) if (!(key in saved)) delete process.env[key];
      Object.assign(process.env, saved);
    }
  });
});
