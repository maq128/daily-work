import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { ImageLightbox } from './ImageLightbox';

describe('图片浮层预览', () => {
  it('支持按钮缩放、滚轮缩放、拖拽平移、重置与点击关闭', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(
      <ImageLightbox image={{ src: '/api/media/sample.png', alt: '测试图片' }} onClose={onClose} />,
    );
    const image = screen.getByRole('img', { name: '测试图片' });
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)');

    await user.click(screen.getByRole('button', { name: '放大' }));
    expect(screen.getByLabelText('当前缩放比例')).toHaveTextContent('125%');
    expect(image.style.transform).toContain('scale(1.25)');

    fireEvent.pointerDown(image, { pointerId: 1, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(image, { pointerId: 1, clientX: 140, clientY: 125 });
    fireEvent.pointerUp(image, { pointerId: 1 });
    expect(image.style.transform).toContain('translate(40px, 25px)');

    fireEvent.wheel(document.querySelector('.lightbox-stage')!, { deltaY: -100, clientX: 100, clientY: 100 });
    expect(screen.getByLabelText('当前缩放比例')).not.toHaveTextContent('125%');

    await user.click(screen.getByRole('button', { name: '重置' }));
    expect(screen.getByLabelText('当前缩放比例')).toHaveTextContent('100%');
    expect(image.style.transform).toBe('translate(0px, 0px) scale(1)');

    fireEvent.click(screen.getByRole('dialog', { name: '图片预览' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
