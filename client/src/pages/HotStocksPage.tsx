import { RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { ConsensusFilter, type ConsensusFilterValue } from '../components/ConsensusFilter';
import { DateRangeFilter, dateInputValue, dateRangeParams, last30DaysRange, type DateRangeValue } from '../components/DateRangeFilter';
import { HotStocksTable } from '../components/HotStocksTable';
import { EmptyState, Loading } from '../components/Loading';
import { api, getApiErrorMessage } from '../services/api';
import type { Analytics } from '../types';

const REFRESH_INTERVAL_MS = 60_000;
const hotStockParams = (range: DateRangeValue) => range.preset === 'ALL'
  ? { range: 'all' }
  : { ...dateRangeParams(range), eventDate: range.to || dateInputValue(new Date()) };

export function HotStocksPage() {
  const [stocks, setStocks] = useState<Analytics[] | null>(null);
  const [error, setError] = useState('');
  const [filter, setFilter] = useState<ConsensusFilterValue>('ALL');
  const [dateRange, setDateRange] = useState<DateRangeValue>(() => last30DaysRange());
  const [retryCount, setRetryCount] = useState(0);
  const retry = () => setRetryCount((value) => value + 1);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    const load = async (showLoading: boolean) => {
      if (showLoading) {
        setStocks(null);
        setError('');
      }
      try {
        const { data } = await api.get<Analytics[]>('/dashboard/hot-stocks', { params: hotStockParams(dateRange), signal: controller.signal });
        if (!active) return;
        setStocks(data);
        setError('');
      } catch (requestError: unknown) {
        if (!active || controller.signal.aborted) return;
        setError(getApiErrorMessage(requestError, 'Could not load hot stocks. Check that the backend is running and try again.'));
        if (showLoading) setStocks(null);
      }
    };
    void load(true);
    const timer = window.setInterval(() => void load(false), REFRESH_INTERVAL_MS);
    return () => {
      active = false;
      controller.abort();
      window.clearInterval(timer);
    };
  }, [dateRange, retryCount]);

  if (!stocks && error) return <div className="loading-error"><h1>Hot Stocks unavailable</h1><p>{error}</p><button type="button" className="sync-button" onClick={retry}><RefreshCw size={16}/>Try again</button></div>;
  if (!stocks) return <Loading/>;
  const filteredStocks = filter === 'ALL' ? stocks : stocks.filter((stock) => stock.consensus === filter);
  return <><div className="page-heading"><div><p className="eyebrow">Broker breadth</p><h1>Hot Stocks</h1><p>Ranked by recent broker calls. Each broker&apos;s latest call counts once, and newer calls weigh more (14-day decay). Default window: last 30 days.</p></div></div><DateRangeFilter value={dateRange} onChange={setDateRange} showLast30Days/>{error && <div className="sync-status error">{error} <button type="button" className="expand-button" onClick={retry}>Try again</button></div>}<div className="hot-stock-filter-bar"><ConsensusFilter value={filter} onChange={setFilter}/><span>{filteredStocks.length} stocks</span></div><section className="panel">{filteredStocks.length ? <HotStocksTable stocks={filteredStocks}/> : <EmptyState>{`No ${filter} consensus stocks are available.`}</EmptyState>}</section></>;
}
