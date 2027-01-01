import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelHandoffClose, HANDOFF_CLOSE_MS, navigateExternalWindow, openHandoff, prepareExternalWindow } from './clipboard';

describe('钉钉交接窗口', () => {
  afterEach(() => {
    cancelHandoffClose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('导航后保留宽限期并自动关闭交接窗口', () => {
    vi.useFakeTimers();
    const fakePopup = {
      closed: false,
      opener: window,
      close: vi.fn(() => { fakePopup.closed = true; }),
    };
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup as unknown as Window);
    expect(navigateExternalWindow('msg-1==')).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(
      '/go/msg-1%3D%3D',
      'dwq-dingtalk-handoff',
      expect.stringContaining('popup=yes'),
    );
    expect(fakePopup.close).not.toHaveBeenCalled();

    vi.advanceTimersByTime(HANDOFF_CLOSE_MS - 1);
    expect(fakePopup.close).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(fakePopup.close).toHaveBeenCalledTimes(1);
    expect(fakePopup.closed).toBe(true);
  });

  it('桌面环境通过桥接传递消息与会话标识，不创建浏览器弹窗', async () => {
    const openMessage = vi.fn().mockResolvedValue({ ok: true });
    window.dailyWorkDesktop = {
      isDesktop: true,
      openMessage,
      getConfig: vi.fn(),
      saveConfig: vi.fn(),
      retryDwsInstall: vi.fn(),
      pickDwFile: vi.fn(),
      saveDwFile: vi.fn(),
      getTheme: vi.fn(),
      onAction: vi.fn(),
      onDwsStatus: vi.fn(),
      onThemeChanged: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open');
    try {
      expect(prepareExternalWindow()).toBeNull();
      expect(await openHandoff('msg-desktop==', 'cid-desktop==')).toEqual({ ok: true });
      expect(openMessage).toHaveBeenCalledWith('msg-desktop==', 'cid-desktop==');
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      delete window.dailyWorkDesktop;
    }
  });

  it('桌面环境未检测到钉钉时保留失败原因且不创建浏览器弹窗', async () => {
    const openMessage = vi.fn().mockResolvedValue({ ok: false, reason: 'DINGTALK_NOT_INSTALLED' });
    window.dailyWorkDesktop = {
      isDesktop: true,
      openMessage,
      getConfig: vi.fn(),
      saveConfig: vi.fn(),
      retryDwsInstall: vi.fn(),
      pickDwFile: vi.fn(),
      saveDwFile: vi.fn(),
      getTheme: vi.fn(),
      onAction: vi.fn(),
      onDwsStatus: vi.fn(),
      onThemeChanged: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open');
    try {
      expect(await openHandoff('msg-desktop==', 'cid-desktop==')).toEqual({ ok: false, reason: 'DINGTALK_NOT_INSTALLED' });
      expect(openMessage).toHaveBeenCalledWith('msg-desktop==', 'cid-desktop==');
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      delete window.dailyWorkDesktop;
    }
  });
});
