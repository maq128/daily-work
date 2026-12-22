import { afterEach, describe, expect, it, vi } from 'vitest';
import { cancelHandoffClose, HANDOFF_CLOSE_MS, navigateExternalWindow } from './clipboard';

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
});
