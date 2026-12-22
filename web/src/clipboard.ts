export async function copyText(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // 继续尝试传统复制路径
  }
  try {
    const area = document.createElement('textarea');
    area.value = text;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    area.style.pointerEvents = 'none';
    document.body.appendChild(area);
    area.focus();
    area.select();
    const ok = typeof document.execCommand === 'function' && document.execCommand('copy');
    area.remove();
    return Boolean(ok);
  } catch {
    return false;
  }
}

const HANDOFF_WINDOW_NAME = 'dwq-dingtalk-handoff';
const HANDOFF_FEATURES = 'popup=yes,width=520,height=720';

export function prepareExternalWindow(): Window | null {
  try {
    const target = window.open('about:blank', HANDOFF_WINDOW_NAME, HANDOFF_FEATURES);
    if (!target) return null;
    try { target.opener = null; } catch { /* 某些浏览器禁止写入 opener */ }
    try {
      target.document.title = '正在打开钉钉…';
      target.document.body.innerHTML = '<p style="font:14px sans-serif;padding:24px;color:#334155">正在打开钉钉客户端，请稍候…</p>';
    } catch { /* 弹窗文档不可写时仍继续导航 */ }
    return target;
  } catch {
    return null;
  }
}

export function navigateExternalWindow(openMessageId: string, target: Window | null = null): boolean {
  const url = `/go/${encodeURIComponent(openMessageId)}`;
  try {
    if (target && !target.closed) {
      target.location.href = url;
      return true;
    }
    const opened = window.open(url, HANDOFF_WINDOW_NAME, HANDOFF_FEATURES);
    if (!opened) return false;
    try { opened.opener = null; } catch { /* 某些浏览器禁止写入 opener */ }
    return true;
  } catch {
    return false;
  }
}
