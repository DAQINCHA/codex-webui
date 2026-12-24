// 只处理已知的服务错误，保留其他错误原文，便于排查。
const errors = new Map([
  ["Incorrect password", "密码错误"],
  ["Password setup is unavailable on this network", "当前网络不允许设置初始密码"],
  ["Password must be between 12 and 256 characters", "密码长度应为 12 至 256 个字符"],
  ["Password setup request was rejected", "设置密码的请求被拒绝"],
  ["Password setup is no longer available", "密码已设置，请刷新页面并登录"],
  ["Unable to save the password", "无法保存密码"],
  ["Invalid setup request", "密码设置请求无效"],
  ["Network not allowed", "当前网络不允许访问"],
  ["Unexpected host", "请使用允许的服务器地址访问"],
  ["WebUI request failed", "请求失败"],
  ["Failed to fetch", "无法连接服务器"],
]);

export function uiError(value) {
  const message = value instanceof Error ? value.message : String(value ?? "");
  return errors.get(message) ?? message;
}

export function formatAge(timestamp, now = Date.now()) {
  const seconds = Math.max(0, now / 1000 - timestamp);
  if (seconds < 60) return "刚刚";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} 分钟前`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} 小时前`;
  return new Date(timestamp * 1000).toLocaleDateString("zh-CN", {month: "short", day: "numeric"});
}

// 与 Codex 的订阅档位名称一致，按账号返回的套餐标识显示。
const planLabels = new Map([
  ["free", "Free"], ["go", "Go"], ["plus", "Plus"],
  ["prolite", "Pro 100"], ["pro", "Pro 200"], ["promax", "Pro 500"],
  ["team", "Business"], ["self_serve_business_usage_based", "Business"],
  ["self_serve_business_prolite", "Business Premium"],
  ["business", "Enterprise"], ["enterprise", "Enterprise"], ["ent26", "Enterprise"],
  ["edu", "Edu"], ["edu_plus", "Edu Plus"], ["edu_pro", "Edu Pro"],
]);

export function accountPlanLabel(planType) {
  const label = planLabels.get(planType?.toLowerCase());
  return label ? `ChatGPT ${label}` : "ChatGPT 账号";
}

export const themes = [
  {id: "system", label: "跟随系统", icon: "monitor"},
  {id: "light", label: "浅色", icon: "sun"},
  {id: "dark", label: "深色", icon: "moon"},
];

export function themeButtonState(saved) {
  const index = Math.max(0, themes.findIndex(theme => theme.id === saved));
  const current = themes[index];
  const next = themes[(index + 1) % themes.length];
  return {
    ...current,
    title: `当前${current.label}，切换到${next.label}`,
    next: next.id,
  };
}
