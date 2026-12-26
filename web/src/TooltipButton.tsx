import { useId, useState } from 'react';
import type { ButtonHTMLAttributes, MouseEvent } from 'react';

interface TooltipButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tip: string;
  placement?: 'top' | 'bottom';
  anchorClassName?: string;
  dismissOnClick?: boolean;
}

export function TooltipButton({
  tip,
  placement = 'top',
  anchorClassName = '',
  dismissOnClick = false,
  type = 'button',
  onClick,
  children,
  ...props
}: TooltipButtonProps) {
  const tooltipId = useId();
  const [dismissed, setDismissed] = useState(false);
  const handleClick = (event: MouseEvent<HTMLButtonElement>) => {
    onClick?.(event);
    if (dismissOnClick && event.detail > 0) {
      setDismissed(true);
      event.currentTarget.blur();
    }
  };
  return (
    <span
      className={`hover-tooltip-anchor tooltip-${placement} ${dismissed ? 'tooltip-dismissed' : ''} ${anchorClassName}`.trim()}
      onMouseLeave={() => { if (dismissed) setDismissed(false); }}
    >
      <button type={type} {...props} onClick={handleClick} aria-describedby={tooltipId}>{children}</button>
      <span id={tooltipId} className="button-tooltip" role="tooltip">{tip}</span>
    </span>
  );
}
