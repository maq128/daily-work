import { useCallback, useEffect, useState } from 'react';
import { copyText, navigateExternalWindow, prepareExternalWindow } from './clipboard';

export interface HandoffTarget {
  openMessageId: string;
  keyword: string | null;
}

export function useMessageHandoff(resetKey?: string | null) {
  const [handoffHint, setHandoffHint] = useState<string | null>(null);
  const [handoffHintMessageId, setHandoffHintMessageId] = useState<string | null>(null);
  const [manualKeyword, setManualKeyword] = useState<string | null>(null);

  const clearHandoffFeedback = useCallback(() => {
    setHandoffHint(null);
    setHandoffHintMessageId(null);
    setManualKeyword(null);
  }, []);

  useEffect(() => {
    clearHandoffFeedback();
  }, [clearHandoffFeedback, resetKey]);

  const handoffMessage = useCallback(async (message: HandoffTarget) => {
    const keyword = message.keyword?.trim() || '';
    if (!keyword) {
      const opened = navigateExternalWindow(message.openMessageId);
      setManualKeyword(null);
      setHandoffHintMessageId(message.openMessageId);
      setHandoffHint(opened
        ? '该消息没有定位词，\n已在新窗口打开原群入口；\n交接窗口会自动关闭，\n进群后可按发送人 + 日期查找。'
        : '浏览器阻止了新窗口，\n请允许弹出窗口后重试。');
      return;
    }
    const handoffWindow = prepareExternalWindow();
    const copied = await copyText(keyword);
    if (!copied) {
      try { handoffWindow?.close(); } catch { /* 窗口可能已被浏览器关闭 */ }
      setManualKeyword(keyword);
      setHandoffHintMessageId(message.openMessageId);
      setHandoffHint('自动复制失败，\n请手动复制下面的定位词。');
      return;
    }
    setManualKeyword(null);
    const opened = navigateExternalWindow(message.openMessageId, handoffWindow);
    setHandoffHintMessageId(message.openMessageId);
    setHandoffHint(opened
      ? '定位词已复制，\n已在新窗口打开原群入口；\n交接窗口会自动关闭，\n原应用页面保持不变。'
      : '定位词已复制，\n但浏览器阻止了新窗口。\n请允许弹出窗口后重试。');
  }, []);

  return { handoffHint, handoffHintMessageId, manualKeyword, handoffMessage };
}
