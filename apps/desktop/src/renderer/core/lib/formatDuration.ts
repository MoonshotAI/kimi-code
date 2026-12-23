export interface FormatDurationOptions {
  secondsDisplay?: 'auto' | 'always';
  precision?: 'second' | 'minute';
  keepZeroUnits?: boolean;
}

interface DurationDisplayFlags {
  hoursDisplay: 'auto' | 'always';
  minutesDisplay: 'auto' | 'always';
  secondsDisplay: 'auto' | 'always';
}

type DurationUnitKey = 'days' | 'hours' | 'minutes' | 'seconds';
type SelectedDurationUnit = [DurationUnitKey, number];

const FALLBACK_ASCII_UNIT: Record<DurationUnitKey, string> = {
  days: 'd',
  hours: 'h',
  minutes: 'm',
  seconds: 's',
};

const FALLBACK_ZH_UNIT: Record<DurationUnitKey, string> = {
  days: '天',
  hours: '小时',
  minutes: '分钟',
  seconds: '秒',
};

const durationFormatters = new Map<string, Intl.DurationFormat>();

function isChineseLocale(locale: string): boolean {
  return locale.toLowerCase().startsWith('zh');
}

function getDurationFormatter(
  locale: string,
  style: 'narrow' | 'short',
  display: DurationDisplayFlags,
): Intl.DurationFormat | null {
  if (typeof Intl.DurationFormat !== 'function') return null;
  const normalizedLocale = isChineseLocale(locale) ? 'zh-CN' : 'en-US';
  const key = `${normalizedLocale}:${style}:${display.hoursDisplay}:${display.minutesDisplay}:${display.secondsDisplay}`;
  let formatter = durationFormatters.get(key);
  if (formatter === undefined) {
    formatter = new Intl.DurationFormat(normalizedLocale, { style, ...display });
    durationFormatters.set(key, formatter);
  }
  return formatter;
}

function selectDayScaleUnits(days: number, hours: number, minutes: number, seconds: number): SelectedDurationUnit[] {
  const candidates: SelectedDurationUnit[] = [
    ['days', days],
    ['hours', hours],
    ['minutes', minutes],
    ['seconds', seconds],
  ];
  return candidates.filter(([, value]) => value > 0).slice(0, 2);
}

function selectSubDayUnits(hours: number, minutes: number, seconds: number, secondsDisplay: 'auto' | 'always'): SelectedDurationUnit[] {
  if (hours > 0) {
    return minutes > 0 ? [['hours', hours], ['minutes', minutes]] : [['hours', hours]];
  }
  if (minutes > 0) {
    return seconds > 0 ? [['minutes', minutes], ['seconds', seconds]] : [['minutes', minutes]];
  }
  if (seconds > 0 || secondsDisplay === 'always') {
    return [['seconds', seconds]];
  }
  return [];
}

function selectMinutePrecisionUnits(
  days: number,
  hours: number,
  minutes: number,
  seconds: number,
  keepZeroUnits: boolean,
  secondsDisplay: 'auto' | 'always',
): SelectedDurationUnit[] {
  if (days > 0) {
    return [
      ['days', days],
      ...(hours > 0 || keepZeroUnits ? [['hours', hours] as SelectedDurationUnit] : []),
      ['minutes', minutes],
    ];
  }
  if (hours > 0) {
    return minutes > 0 || keepZeroUnits
      ? [['hours', hours], ['minutes', minutes]]
      : [['hours', hours]];
  }
  if (minutes > 0) {
    return [['minutes', minutes]];
  }
  return selectSubDayUnits(0, minutes, seconds, secondsDisplay);
}

function selectDurationUnits(totalSeconds: number, options: FormatDurationOptions): SelectedDurationUnit[] {
  const days = Math.floor(totalSeconds / 86400);
  const hours = Math.floor((totalSeconds % 86400) / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  const secondsDisplay = options.secondsDisplay ?? 'auto';
  const keepZeroUnits = options.keepZeroUnits === true;
  if (options.precision === 'minute') {
    return selectMinutePrecisionUnits(days, hours, minutes, seconds, keepZeroUnits, secondsDisplay);
  }
  return days > 0
    ? selectDayScaleUnits(days, hours, minutes, seconds)
    : selectSubDayUnits(hours, minutes, seconds, secondsDisplay);
}

function resolveDisplayFlags(selected: SelectedDurationUnit[], totalSeconds: number, secondsDisplay: 'auto' | 'always'): DurationDisplayFlags {
  const hasZero = (unit: DurationUnitKey): boolean => selected.some(([key, value]) => key === unit && value === 0);
  return {
    hoursDisplay: hasZero('hours') ? 'always' : 'auto',
    minutesDisplay: hasZero('minutes') ? 'always' : 'auto',
    secondsDisplay: hasZero('seconds') || (totalSeconds === 0 && secondsDisplay === 'always') ? 'always' : 'auto',
  };
}

function isNumericPart(type: string): boolean {
  return type === 'integer' || type === 'fraction';
}

function formatSpacedDurationParts(formatter: Intl.DurationFormat, duration: Partial<Record<DurationUnitKey, number>>): string {
  let out = '';
  let prevType: string | undefined;
  for (const part of formatter.formatToParts(duration)) {
    if ((part.type === 'unit' && prevType !== undefined && isNumericPart(prevType)) || (isNumericPart(part.type) && prevType === 'unit')) {
      out += ' ';
    }
    out += part.value;
    prevType = part.type;
  }
  return out;
}

export function formatDuration(ms: number, locale: string = 'en', options: FormatDurationOptions = {}): string {
  const safeMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  const totalSeconds = Math.floor(safeMs / 1000);
  const secondsDisplay = options.secondsDisplay ?? 'auto';
  const selected = selectDurationUnits(totalSeconds, options);
  if (selected.length === 0) return '';

  const chinese = isChineseLocale(locale);
  const display = resolveDisplayFlags(selected, totalSeconds, secondsDisplay);
  const formatter = getDurationFormatter(locale, chinese ? 'short' : 'narrow', display);
  if (formatter === null) {
    if (chinese) {
      return selected.map(([unit, value]) => `${value} ${FALLBACK_ZH_UNIT[unit]}`).join(' ');
    }
    return selected.map(([unit, value]) => `${value}${FALLBACK_ASCII_UNIT[unit]}`).join('');
  }

  const duration: Partial<Record<DurationUnitKey, number>> = {};
  for (const [unit, value] of selected) duration[unit] = value;
  return chinese ? formatSpacedDurationParts(formatter, duration) : formatter.format(duration);
}
