import { useCallback, useEffect, useState } from 'react';
import { copyText, openHandoff, prepareExternalWindow } from './clipboard';
import type { DesktopHandoffResult } from './desktop';

export interface HandoffTarget {
  openMessageId: string;
  openConversationId: string;
  keyword: string | null;
}

const HANDOFF_TOOLTIP_BODY = '复制定位词并打开原群，\n进群后粘贴到搜索框查找原消息';
export const HANDOFF_TOOLTIP = `${HANDOFF_TOOLTIP_BODY}。`;
export const QUEUE_HANDOFF_TOOLTIP = `${HANDOFF_TOOLTIP}\n不修改钉钉收藏状态。`;

function handoffFailure(result: DesktopHandoffResult, copied: boolean) {
  if (result.ok) return null;
  const copiedPrefix = copied ? '定位词已复制，' : '';
  const desktop = Boolean(window.dailyWorkDesktop);
  if (result.reason === 'DINGTALK_NOT_INSTALLED') {
    return `${copiedPrefix}未检测到钉钉客户端`;
  }
  if (desktop) {
    return `${copiedPrefix}未能打开钉钉原群`;
  }
  return `${copiedPrefix}浏览器阻止了交接窗口`;
}

export function useMessageHandoff(resetKey?: string | null) {
  const [handoffError, setHandoffError] = useState<string | null>(null);
  const [handoffErrorMessageId, setHandoffErrorMessageId] = useState<string | null>(null);
  const [manualKeyword, setManualKeyword] = useState<string | null>(null);

  const clearHandoffFeedback = useCallback(() => {
    setHandoffError(null);
    setHandoffErrorMessageId(null);
    setManualKeyword(null);
  }, []);

  useEffect(() => {
    clearHandoffFeedback();
  }, [clearHandoffFeedback, resetKey]);

  const handoffMessage = useCallback(async (message: HandoffTarget) => {
    const keyword = message.keyword?.trim() || '';
    if (!keyword) {
      const result = await openHandoff(message.openMessageId, message.openConversationId);
      setManualKeyword(null);
      setHandoffErrorMessageId(message.openMessageId);
      setHandoffError(handoffFailure(result, false));
      return;
    }
    const handoffWindow = prepareExternalWindow();
    const copied = await copyText(keyword);
    if (!copied) {
      try { handoffWindow?.close(); } catch { /* 窗口可能已被浏览器关闭 */ }
      setManualKeyword(keyword);
      setHandoffErrorMessageId(message.openMessageId);
      setHandoffError('自动复制失败，请手动复制定位词');
      return;
    }
    setManualKeyword(null);
    const result = await openHandoff(message.openMessageId, message.openConversationId, handoffWindow);
    setHandoffErrorMessageId(message.openMessageId);
    setHandoffError(handoffFailure(result, true));
  }, []);

  return { handoffError, handoffErrorMessageId, manualKeyword, handoffMessage };
}
