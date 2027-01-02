import type { DesktopHandoffResult } from './desktop';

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
export const HANDOFF_CLOSE_MS = 6000;
let handoffCloseTimer: number | null = null;

export function cancelHandoffClose(): void {
  if (handoffCloseTimer !== null) {
    window.clearTimeout(handoffCloseTimer);
    handoffCloseTimer = null;
  }
}

function scheduleHandoffClose(target: Window): void {
  cancelHandoffClose();
  handoffCloseTimer = window.setTimeout(() => {
    handoffCloseTimer = null;
    try {
      if (!target.closed) target.close();
    } catch {
      // 用户已关闭窗口或浏览器拒绝关闭时忽略
    }
  }, HANDOFF_CLOSE_MS);
}

export function prepareExternalWindow(): Window | null {
  if (window.dailyWorkDesktop) return null;
  try {
    const target = window.open('about:blank', HANDOFF_WINDOW_NAME, HANDOFF_FEATURES);
    if (!target) return null;
    try {
      target.document.title = '正在打开钉钉…';
      target.document.body.innerHTML = '<p style="font:14px sans-serif;padding:24px;color:#334155">正在打开钉钉客户端，请稍候…</p>';
    } catch { /* 弹窗文档不可写时仍继续导航 */ }
    return target;
  } catch {
    return null;
  }
}

export function navigateExternalWindow(providerId: string, externalId: string, target: Window | null = null): boolean {
  const url = `/handoff/${encodeURIComponent(providerId)}/${encodeURIComponent(externalId)}`;
  try {
    if (target && !target.closed) {
      target.location.href = url;
      scheduleHandoffClose(target);
      return true;
    }
    const opened = window.open(url, HANDOFF_WINDOW_NAME, HANDOFF_FEATURES);
    if (!opened) return false;
    scheduleHandoffClose(opened);
    return true;
  } catch {
    return false;
  }
}

export async function openHandoff(
  providerId: string,
  externalId: string,
  containerId: string | null,
  target: Window | null = null,
): Promise<DesktopHandoffResult> {
  if (window.dailyWorkDesktop && typeof window.dailyWorkDesktop.openSource === 'function') {
    try {
      const handoffUrl = `${window.location.origin}/handoff/${encodeURIComponent(providerId)}/${encodeURIComponent(externalId)}`;
      const result = await window.dailyWorkDesktop.openSource(providerId, externalId, containerId || '', handoffUrl);
      if (result && typeof result.ok === 'boolean') return result;
    } catch {
      // 统一转换为可展示的失败结果
    }
    return { ok: false, reason: 'HANDOFF_FAILED' };
  }
  return navigateExternalWindow(providerId, externalId, target)
    ? { ok: true }
    : { ok: false, reason: 'HANDOFF_FAILED' };
}
