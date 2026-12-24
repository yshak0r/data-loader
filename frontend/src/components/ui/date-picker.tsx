import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Calendar as CalendarIcon, ChevronLeft, ChevronRight, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { Button } from './button';

const MONTHS = ['JAN', 'FEB', 'MAR', 'APR', 'MAY', 'JUN', 'JUL', 'AUG', 'SEP', 'OCT', 'NOV', 'DEC'] as const;
const MONTH_LABELS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
] as const;
const WEEKDAYS = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] as const;

export function formatRossDate(date: Date): string {
  const day = String(date.getDate()).padStart(2, '0');
  const month = MONTHS[date.getMonth()];
  const year = date.getFullYear();
  return `${day}-${month}-${year}`;
}

export function parseRossDate(value: string): Date | null {
  const trimmed = value.trim().toUpperCase();
  if (!trimmed) return null;

  const rossMatch = /^(\d{1,2})-([A-Z]{3})-(\d{4})$/.exec(trimmed);
  if (rossMatch) {
    const day = Number(rossMatch[1]);
    const monthIdx = MONTHS.indexOf(rossMatch[2] as (typeof MONTHS)[number]);
    const year = Number(rossMatch[3]);
    if (monthIdx >= 0) {
      const d = new Date(year, monthIdx, day);
      if (d.getFullYear() === year && d.getMonth() === monthIdx && d.getDate() === day) {
        return d;
      }
    }
    return null;
  }

  const isoMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const monthIdx = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const d = new Date(year, monthIdx, day);
    if (d.getFullYear() === year && d.getMonth() === monthIdx && d.getDate() === day) {
      return d;
    }
  }
  return null;
}

interface DatePickerProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  className?: string;
}

export const DatePicker: React.FC<DatePickerProps> = ({
  value,
  onChange,
  placeholder = 'DD-MMM-YYYY',
  disabled = false,
  className,
}) => {
  const containerRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);

  const selectedDate = useMemo(() => parseRossDate(value), [value]);
  const [viewYear, setViewYear] = useState<number>(() => (selectedDate ?? new Date()).getFullYear());
  const [viewMonth, setViewMonth] = useState<number>(() => (selectedDate ?? new Date()).getMonth());

  useEffect(() => {
    if (selectedDate) {
      setViewYear(selectedDate.getFullYear());
      setViewMonth(selectedDate.getMonth());
    }
  }, [selectedDate]);

  useEffect(() => {
    if (!open) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  const calendarDays = useMemo(() => {
    const firstDay = new Date(viewYear, viewMonth, 1).getDay();
    const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
    const cells: Array<Date | null> = [];
    for (let i = 0; i < firstDay; i++) cells.push(null);
    for (let d = 1; d <= daysInMonth; d++) cells.push(new Date(viewYear, viewMonth, d));
    return cells;
  }, [viewYear, viewMonth]);

  const prevMonth = () => {
    if (viewMonth === 0) {
      setViewMonth(11);
      setViewYear((y) => y - 1);
    } else {
      setViewMonth((m) => m - 1);
    }
  };

  const nextMonth = () => {
    if (viewMonth === 11) {
      setViewMonth(0);
      setViewYear((y) => y + 1);
    } else {
      setViewMonth((m) => m + 1);
    }
  };

  const today = new Date();
  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

  const handleSelect = (d: Date) => {
    onChange(formatRossDate(d));
    setOpen(false);
  };

  return (
    <div ref={containerRef} className={cn('relative', className)}>
      <div className="relative flex items-center">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          onFocus={() => !disabled && setOpen(true)}
          placeholder={placeholder}
          disabled={disabled}
          className={cn(
            'flex h-8 w-full rounded-md border border-input bg-background px-2.5 py-1 pr-14 text-xs font-mono shadow-xs transition-colors',
            'placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring',
            'disabled:cursor-not-allowed disabled:opacity-50'
          )}
        />
        <div className="absolute right-1 flex items-center gap-0.5">
          {value && !disabled && (
            <button
              type="button"
              onClick={() => onChange('')}
              aria-label="Clear date"
              className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary/60"
            >
              <X className="w-3 h-3" />
            </button>
          )}
          <button
            type="button"
            onClick={() => !disabled && setOpen((v) => !v)}
            disabled={disabled}
            aria-label="Open calendar"
            className="p-1 rounded text-muted-foreground hover:text-foreground hover:bg-secondary/60 disabled:opacity-50"
          >
            <CalendarIcon className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {open && !disabled && (
        <div className="absolute left-0 top-full mt-1 z-50 w-64 rounded-lg border border-border bg-popover text-popover-foreground shadow-lg p-2.5 select-none">
          <div className="flex items-center justify-between mb-2">
            <button
              type="button"
              onClick={prevMonth}
              className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground"
              aria-label="Previous month"
            >
              <ChevronLeft className="w-4 h-4" />
            </button>
            <div className="flex items-center gap-1.5 text-xs font-semibold">
              <select
                value={viewMonth}
                onChange={(e) => setViewMonth(Number(e.target.value))}
                className="bg-transparent rounded px-1 py-0.5 hover:bg-secondary focus:outline-none cursor-pointer"
                aria-label="Month"
              >
                {MONTH_LABELS.map((label, idx) => (
                  <option key={label} value={idx} className="bg-popover text-popover-foreground">
                    {label}
                  </option>
                ))}
              </select>
              <input
                type="number"
                value={viewYear}
                onChange={(e) => {
                  const y = Number(e.target.value);
                  if (y >= 1900 && y <= 2999) setViewYear(y);
                }}
                className="w-14 bg-transparent rounded px-1 py-0.5 text-center hover:bg-secondary focus:outline-none font-mono"
                aria-label="Year"
              />
            </div>
            <button
              type="button"
              onClick={nextMonth}
              className="p-1 rounded hover:bg-secondary text-muted-foreground hover:text-foreground"
              aria-label="Next month"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>

          <div className="grid grid-cols-7 gap-0.5 text-center mb-1">
            {WEEKDAYS.map((wd) => (
              <div key={wd} className="text-[10px] font-medium text-muted-foreground py-1">
                {wd}
              </div>
            ))}
          </div>

          <div className="grid grid-cols-7 gap-0.5 text-center">
            {calendarDays.map((cell, idx) => {
              if (!cell) return <div key={`empty-${idx}`} className="h-7" />;
              const isSelected = selectedDate ? isSameDay(cell, selectedDate) : false;
              const isToday = isSameDay(cell, today);
              return (
                <button
                  key={cell.getDate()}
                  type="button"
                  onClick={() => handleSelect(cell)}
                  className={cn(
                    'h-7 w-full rounded text-[11px] font-mono transition-colors cursor-pointer',
                    isSelected
                      ? 'bg-primary text-primary-foreground font-semibold'
                      : isToday
                        ? 'bg-secondary text-foreground font-semibold ring-1 ring-border'
                        : 'hover:bg-secondary/70 text-foreground'
                  )}
                >
                  {cell.getDate()}
                </button>
              );
            })}
          </div>

          <div className="mt-2 pt-2 border-t border-border flex items-center justify-between">
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => handleSelect(new Date())}
              className="h-6 px-2 text-[11px]"
            >
              Today ({formatRossDate(today)})
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => {
                onChange('');
                setOpen(false);
              }}
              className="h-6 px-2 text-[11px] text-muted-foreground"
            >
              Clear
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};
