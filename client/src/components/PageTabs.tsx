import { useRef, type KeyboardEvent, type ReactNode } from 'react';

export type PageTab<T extends string> = { value: T; label: string };

type PageTabsProps<T extends string> = {
  id: string;
  label: string;
  tabs: Array<PageTab<T>>;
  active: T;
  onChange: (value: T) => void;
  children: ReactNode;
};

export function PageTabs<T extends string>({ id, label, tabs, active, onChange, children }: PageTabsProps<T>) {
  const refs = useRef<Array<HTMLButtonElement | null>>([]);
  const activeIndex = Math.max(0, tabs.findIndex((tab) => tab.value === active));

  const select = (index: number) => {
    const next = tabs[index];
    if (!next || next.value === active) return;
    onChange(next.value);
    refs.current[index]?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key === 'ArrowRight') { event.preventDefault(); select((activeIndex + 1) % tabs.length); }
    else if (event.key === 'ArrowLeft') { event.preventDefault(); select((activeIndex - 1 + tabs.length) % tabs.length); }
    else if (event.key === 'Home') { event.preventDefault(); select(0); }
    else if (event.key === 'End') { event.preventDefault(); select(tabs.length - 1); }
  };

  return <>
    <div className="page-tabs" role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab, index) => <button
        key={tab.value}
        ref={(element) => { refs.current[index] = element; }}
        type="button"
        role="tab"
        id={`${id}-tab-${tab.value}`}
        aria-selected={tab.value === active}
        aria-controls={`${id}-panel-${tab.value}`}
        tabIndex={tab.value === active ? 0 : -1}
        className={tab.value === active ? 'active' : ''}
        onClick={() => onChange(tab.value)}
      >{tab.label}</button>)}
    </div>
    <div className="page-tab-panel" role="tabpanel" id={`${id}-panel-${active}`} aria-labelledby={`${id}-tab-${active}`} tabIndex={0}>
      {children}
    </div>
  </>;
}
