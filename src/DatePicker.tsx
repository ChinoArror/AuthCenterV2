import React from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { Select } from './admin/kit';

// Themed, keyboard-accessible date picker (value: YYYY-MM-DD).
// Keyboard: arrows move by day/week, PageUp/PageDown by month (Shift: by year), Home/End to week edges,
// Enter/Space select, Escape closes and returns focus. Month and year selects make birthdays quick to reach.
// A hidden input carries `name`/`required` so native form submission and validation keep working.

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
function parseDateValue(value?: string | null) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  return Number.isNaN(date.getTime()) ? null : date;
}
const months = Array.from({ length: 12 }, (_, i) => new Intl.DateTimeFormat('en', { month: 'long' }).format(new Date(2000, i, 1)));
const weekdays = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

export default function DatePicker({
  name, value, defaultValue = '', onChange, placeholder = 'Select date', label, min, max, required, id,
}: {
  name?: string; value?: string; defaultValue?: string; onChange?: (value: string) => void; placeholder?: string;
  label?: string; min?: string; max?: string; required?: boolean; id?: string;
}) {
  const controlled = value !== undefined;
  const [internal, setInternal] = React.useState(defaultValue);
  const selected = controlled ? value || '' : internal;
  const reactId = React.useId();
  const panelId = (id || reactId) + '-calendar';
  const trigger = React.useRef<HTMLButtonElement>(null);
  const panel = React.useRef<HTMLDivElement>(null);
  const [focus, setFocus] = React.useState<Date>(() => parseDateValue(selected) || new Date());
  const today = iso(new Date());
  const display = parseDateValue(selected) ? new Intl.DateTimeFormat('en', { dateStyle: 'medium' }).format(parseDateValue(selected)!) : '';
  const disabled = (d: Date) => Boolean((min && iso(d) < min) || (max && iso(d) > max));
  const minYear = min ? Number(min.slice(0, 4)) : new Date().getFullYear() - 110;
  const maxYear = max ? Number(max.slice(0, 4)) : new Date().getFullYear() + 10;

  const days = React.useMemo(() => {
    const first = new Date(focus.getFullYear(), focus.getMonth(), 1);
    const start = new Date(first);
    start.setDate(1 - ((first.getDay() + 6) % 7));
    return Array.from({ length: 42 }, (_, i) => { const d = new Date(start); d.setDate(start.getDate() + i); return d; });
  }, [focus]);

  const commit = (next: string) => {
    if (!controlled) setInternal(next);
    onChange?.(next);
  };
  // Disabled days can't take focus: keep the focused day within min/max (opening on a disabled today, or arrowing onto a
  // disabled day, otherwise left keyboard focus on the trigger).
  const clamp = (d: Date) => (min && iso(d) < min ? parseDateValue(min) || d : max && iso(d) > max ? parseDateValue(max) || d : d);
  const focusDay = (d: Date) => requestAnimationFrame(() => panel.current?.querySelector<HTMLButtonElement>(`[data-date="${iso(d)}"]`)?.focus());
  const place = () => {
    const rect = trigger.current?.getBoundingClientRect();
    if (!rect || !panel.current) return;
    const left = Math.min(Math.max(8, rect.left), window.innerWidth - 304);
    const below = rect.bottom + 380 < window.innerHeight;
    panel.current.style.left = left + 'px';
    panel.current.style.top = (below ? rect.bottom + 6 : Math.max(8, rect.top - 386)) + 'px';
  };
  React.useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const onToggle = (event: Event) => {
      if ((event as ToggleEvent).newState === 'open') {
        const start = clamp(parseDateValue(selected) || new Date());
        setFocus(start); place(); focusDay(start);
      }
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [selected]);

  const move = (byDays: number, byMonths = 0) => {
    const d = new Date(focus);
    if (byMonths) d.setMonth(d.getMonth() + byMonths); else d.setDate(d.getDate() + byDays);
    const next = clamp(d);
    setFocus(next); focusDay(next);
  };
  const choose = (d: Date) => {
    if (disabled(d)) return;
    commit(iso(d));
    panel.current?.hidePopover();
    trigger.current?.focus();
  };
  const onKey = (event: React.KeyboardEvent) => {
    const wd = (focus.getDay() + 6) % 7;
    const actions: Record<string, () => void> = {
      ArrowLeft: () => move(-1), ArrowRight: () => move(1), ArrowUp: () => move(-7), ArrowDown: () => move(7),
      PageUp: () => move(0, event.shiftKey ? -12 : -1), PageDown: () => move(0, event.shiftKey ? 12 : 1),
      Home: () => move(-wd), End: () => move(6 - wd),
    };
    if (actions[event.key]) { event.preventDefault(); actions[event.key](); }
  };
  const fullLabel = new Intl.DateTimeFormat('en', { dateStyle: 'full' });

  return (
    <span className="ui-date">
      <button ref={trigger} id={id} type="button" className="ui-input ui-date-trigger" data-empty={!selected} popoverTarget={panelId}
        aria-haspopup="dialog" aria-label={`${label ? label + ', ' : ''}${display || placeholder}`}>
        <span>{display || placeholder}</span>
        <CalendarDays size={16} aria-hidden="true" />
      </button>
      <input className="visually-hidden" tabIndex={-1} aria-hidden="true" name={name} value={selected} required={required} readOnly
        onInvalid={() => trigger.current?.focus()} />
      <div ref={panel} id={panelId} popover="auto" className="ui-calendar" role="dialog" aria-label={`Choose ${label || 'a date'}`}
        // Inside a <label>, clicks on non-interactive parts would activate the date button and close the calendar.
        onClick={(event) => { if (!(event.target as Element).closest('button, a, input')) event.preventDefault(); }}>
        <div className="ui-calendar-head">
          <button type="button" className="ui-icon-button" aria-label="Previous month" onClick={() => move(0, -1)}><ChevronLeft size={16} aria-hidden="true" /></button>
          <span className="ui-compact-select ui-calendar-pickers">
            <span className="ui-compact-select-month"><Select<number> label="Month" value={focus.getMonth()}
              onChange={(value) => { const d = new Date(focus); d.setMonth(value); setFocus(d); }}
              options={months.map((m, i) => ({ value: i, label: m }))} /></span>
            <span className="ui-compact-select-year"><Select<number> label="Year" value={focus.getFullYear()}
              onChange={(value) => { const d = new Date(focus); d.setFullYear(value); setFocus(d); }}
              options={Array.from({ length: maxYear - minYear + 1 }, (_, i) => maxYear - i).map((y) => ({ value: y, label: String(y) }))} /></span>
          </span>
          <button type="button" className="ui-icon-button" aria-label="Next month" onClick={() => move(0, 1)}><ChevronRight size={16} aria-hidden="true" /></button>
        </div>
        <div className="ui-calendar-grid" role="grid" aria-label={`${months[focus.getMonth()]} ${focus.getFullYear()}`} onKeyDown={onKey}>
          {weekdays.map((w) => <span key={w} role="columnheader">{w}</span>)}
          {days.map((d) => (
            <button key={iso(d)} type="button" role="gridcell" className="ui-calendar-day" data-date={iso(d)}
              data-outside={d.getMonth() !== focus.getMonth()} data-today={iso(d) === today} aria-selected={iso(d) === selected}
              tabIndex={iso(d) === iso(focus) ? 0 : -1} disabled={disabled(d)} aria-label={fullLabel.format(d)} onClick={() => choose(d)}>
              {d.getDate()}
            </button>
          ))}
        </div>
        <div className="ui-calendar-foot">
          <button type="button" className="ui-button-ghost" onClick={() => choose(new Date())} disabled={disabled(new Date())}>Today</button>
          {!required && selected && <button type="button" className="ui-button-ghost" onClick={() => { commit(''); panel.current?.hidePopover(); trigger.current?.focus(); }}>Clear</button>}
        </div>
      </div>
    </span>
  );
}

/** Time of day as two themed selects (HH, MM in 5-minute steps). Value: HH:MM. */
export function TimePicker({ value, onChange, label = 'Time' }: { value: string; onChange: (value: string) => void; label?: string }) {
  const [h, m] = /^\d{2}:\d{2}$/.test(value) ? value.split(':') : ['', ''];
  const set = (hh: string, mm: string) => onChange(hh && mm ? `${hh}:${mm}` : '');
  return (
    <span role="group" aria-label={label} className="ui-compact-select ui-time-pickers">
      <span className="ui-compact-select-time"><Select<string> label={`${label}, hour`} value={h} onChange={(value) => set(value, m || '00')}
        options={[{ value: '', label: '--' }, ...Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0')).map((x) => ({ value: x, label: x }))]} /></span>
      <span aria-hidden="true">:</span>
      <span className="ui-compact-select-time"><Select<string> label={`${label}, minute`} value={m} onChange={(value) => set(h || '00', value)}
        options={[{ value: '', label: '--' }, ...Array.from({ length: 12 }, (_, i) => String(i * 5).padStart(2, '0')).map((x) => ({ value: x, label: x }))]} /></span>
    </span>
  );
}

/** Date and time; submits `name` as YYYY-MM-DDTHH:MM (local time, like datetime-local). */
export function DateTimePicker({ name, label = 'Date and time', min }: { name: string; label?: string; min?: string }) {
  const [date, setDate] = React.useState('');
  const [time, setTime] = React.useState('');
  return (
    <span style={{ display: 'inline-flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
      <DatePicker value={date} onChange={setDate} label={label} min={min} placeholder="Date" />
      <TimePicker value={time} onChange={setTime} label={label} />
      <input type="hidden" name={name} value={date ? `${date}T${time || '23:59'}` : ''} />
    </span>
  );
}
