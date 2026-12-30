import { Search, X } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState, type FocusEvent, type KeyboardEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { api, getApiErrorMessage } from '../services/api';
import type { Stock } from '../types';

const MAX_RESULTS = 8;

export function StockSearch() {
  const navigate = useNavigate();
  const inputRef = useRef<HTMLInputElement>(null);
  const listId = useId();
  const [stocks, setStocks] = useState<Stock[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api.get<Stock[]>('/stocks')
      .then(({ data }) => { if (!cancelled) setStocks(data); })
      .catch((err) => { if (!cancelled) setError(getApiErrorMessage(err, 'Could not load stocks.')); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    const handleGlobalKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName;
      if (target?.isContentEditable || tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      event.preventDefault();
      inputRef.current?.focus();
    };
    document.addEventListener('keydown', handleGlobalKeyDown);
    return () => document.removeEventListener('keydown', handleGlobalKeyDown);
  }, []);

  const results = useMemo(() => {
    const term = query.trim().toLowerCase();
    if (!term) return [];
    return stocks
      .filter((stock) => stock.symbol.toLowerCase().includes(term) || stock.companyName.toLowerCase().includes(term))
      .slice(0, MAX_RESULTS);
  }, [query, stocks]);

  useEffect(() => { setActiveIndex(0); }, [query, loading, error]);

  const showDropdown = open && query.trim().length > 0;

  const selectStock = (stock: Stock) => {
    setQuery('');
    setOpen(false);
    inputRef.current?.blur();
    navigate(`/stocks/${encodeURIComponent(stock.symbol)}`);
  };

  const clear = () => {
    setQuery('');
    setOpen(false);
    setActiveIndex(0);
    inputRef.current?.focus();
  };

  const handleBlur = (event: FocusEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false);
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      if (!open) { setOpen(true); return; }
      if (results.length) setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === 'ArrowUp') {
      event.preventDefault();
      if (results.length) setActiveIndex((index) => (index - 1 + results.length) % results.length);
    } else if (event.key === 'Enter') {
      const stock = results[activeIndex];
      if (showDropdown && stock) { event.preventDefault(); selectStock(stock); }
    } else if (event.key === 'Escape') {
      if (showDropdown) { event.preventDefault(); setOpen(false); }
    }
  };

  return <div className="stock-search" onBlur={handleBlur}>
    <div className="stock-search-input">
      <Search size={17} aria-hidden="true"/>
      <input
        ref={inputRef}
        type="text"
        role="combobox"
        aria-label="Search stocks"
        aria-expanded={showDropdown}
        aria-controls={listId}
        aria-autocomplete="list"
        aria-activedescendant={showDropdown && results[activeIndex] ? `${listId}-${activeIndex}` : undefined}
        placeholder="Search stocks…  /"
        value={query}
        autoComplete="off"
        spellCheck={false}
        onFocus={() => { if (query.trim()) setOpen(true); }}
        onChange={(event) => { setQuery(event.target.value); setOpen(true); }}
        onKeyDown={handleKeyDown}
      />
      {query && <button type="button" className="stock-search-clear" aria-label="Clear search" onMouseDown={(event) => event.preventDefault()} onClick={clear}><X size={15}/></button>}
    </div>
    {showDropdown && <div className="stock-search-dropdown">
      {loading && <div className="stock-search-status"><span className="spinner"/>Loading stocks…</div>}
      {!loading && error && <div className="stock-search-status error">{error}</div>}
      {!loading && !error && results.length === 0 && <div className="stock-search-status">No stocks found</div>}
      {!loading && !error && results.length > 0 && <ul className="stock-search-list" id={listId} role="listbox">
        {results.map((stock, index) => <li key={stock._id || stock.symbol} role="presentation">
          <button
            type="button"
            id={`${listId}-${index}`}
            role="option"
            aria-selected={index === activeIndex}
            className={`stock-search-option${index === activeIndex ? ' active' : ''}`}
            onMouseEnter={() => setActiveIndex(index)}
            onClick={() => selectStock(stock)}
          >
            <span className="ticker-circle">{stock.symbol.slice(0, 2)}</span>
            <span className="stock-search-option-text"><strong>{stock.symbol}</strong><small>{stock.companyName}</small></span>
            <span className="stock-search-exchange">{stock.exchange}</span>
          </button>
        </li>)}
      </ul>}
    </div>}
  </div>;
}
