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
    expect(navigateExternalWindow('dingtalk', 'msg-1==')).toBe(true);
    expect(openSpy).toHaveBeenCalledWith(
      '/handoff/dingtalk/msg-1%3D%3D',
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
    const openSource = vi.fn().mockResolvedValue({ ok: true });
    window.dailyWorkDesktop = {
      isDesktop: true,
      openSource,
      getProviderConfig: vi.fn(),
      saveProviderConfig: vi.fn(),
      retryProviderRuntime: vi.fn(),
      pickDwFile: vi.fn(),
      saveDwFile: vi.fn(),
      getTheme: vi.fn(),
      onAction: vi.fn(),
      onProviderStatus: vi.fn(),
      onThemeChanged: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open');
    try {
      expect(prepareExternalWindow()).toBeNull();
      expect(await openHandoff('dingtalk', 'msg-desktop==', 'cid-desktop==')).toEqual({ ok: true });
      expect(openSource).toHaveBeenCalledWith(
        'dingtalk', 'msg-desktop==', 'cid-desktop==', expect.stringMatching(/\/handoff\/dingtalk\/msg-desktop%3D%3D$/),
      );
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      delete window.dailyWorkDesktop;
    }
  });

  it('桌面环境未检测到钉钉时保留失败原因且不创建浏览器弹窗', async () => {
    const openSource = vi.fn().mockResolvedValue({ ok: false, reason: 'DINGTALK_NOT_INSTALLED' });
    window.dailyWorkDesktop = {
      isDesktop: true,
      openSource,
      getProviderConfig: vi.fn(),
      saveProviderConfig: vi.fn(),
      retryProviderRuntime: vi.fn(),
      pickDwFile: vi.fn(),
      saveDwFile: vi.fn(),
      getTheme: vi.fn(),
      onAction: vi.fn(),
      onProviderStatus: vi.fn(),
      onThemeChanged: vi.fn(),
    };
    const openSpy = vi.spyOn(window, 'open');
    try {
      expect(await openHandoff('dingtalk', 'msg-desktop==', 'cid-desktop==')).toEqual({ ok: false, reason: 'DINGTALK_NOT_INSTALLED' });
      expect(openSource).toHaveBeenCalledWith(
        'dingtalk', 'msg-desktop==', 'cid-desktop==', expect.stringMatching(/\/handoff\/dingtalk\/msg-desktop%3D%3D$/),
      );
      expect(openSpy).not.toHaveBeenCalled();
    } finally {
      delete window.dailyWorkDesktop;
    }
  });
});
