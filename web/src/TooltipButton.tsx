import { useId } from 'react';
import type { ButtonHTMLAttributes } from 'react';

interface TooltipButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  tip: string;
  placement?: 'top' | 'bottom';
  anchorClassName?: string;
}

export function TooltipButton({
  tip,
  placement = 'top',
  anchorClassName = '',
  type = 'button',
  children,
  ...props
}: TooltipButtonProps) {
  const tooltipId = useId();
  return (
    <span className={`hover-tooltip-anchor tooltip-${placement} ${anchorClassName}`.trim()}>
      <button type={type} {...props} aria-describedby={tooltipId}>{children}</button>
      <span id={tooltipId} className="button-tooltip" role="tooltip">{tip}</span>
    </span>
  );
}
