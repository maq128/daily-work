import type { TaskStatus } from './types';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  todo: '待处理',
  doing: '处理中',
  done: '已处理',
  hold: '搁置',
};

export const STATUS_ORDER: TaskStatus[] = ['todo', 'doing', 'done', 'hold'];

export function formatDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatFullDateTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatTime(value: string | null | undefined): string {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(date);
}

export function formatWeekdayLabel(workDate: string): string {
  const [year, month, day] = workDate.split('-').map(Number);
  const date = new Date(year, (month ?? 1) - 1, day ?? 1);
  return new Intl.DateTimeFormat('zh-CN', { weekday: 'long' }).format(date);
}

export function formatMonthLabel(month: string): string {
  const [year, monthNumber] = month.split('-');
  return `${year}年${Number(monthNumber)}月`;
}

export function formatWorkDateLabel(workDate: string, includeYear = true): string {
  const [year, month, day] = workDate.split('-').map(Number);
  return includeYear
    ? `${year}年${month}月${day}日`
    : `${month}月${day}日`;
}

export function isImageMedia(type: string | null | undefined, key: string | undefined): boolean {
  if (type && /image|img|photo|picture/i.test(type)) return true;
  return Boolean(key && /\.(?:png|jpe?g|gif|webp|bmp|svg)$/i.test(key));
}
