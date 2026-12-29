import { useSearchParams } from 'react-router-dom';
import { PageTabs, type PageTab } from '../components/PageTabs';
import { HotStocksPage } from './HotStocksPage';
import { RecommendationsPage } from './RecommendationsPage';

type CallsTab = 'hot' | 'recommendations';
const tabs: Array<PageTab<CallsTab>> = [
  { value: 'hot', label: 'Hot Stocks' },
  { value: 'recommendations', label: 'Recommendations' },
];

export function CallsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: CallsTab = searchParams.get('tab') === 'recommendations' ? 'recommendations' : 'hot';
  const changeTab = (value: CallsTab) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', value);
    setSearchParams(next);
  };
  return <>
    <div className="page-heading"><div><p className="eyebrow">Broker activity</p><h1>Hot Stocks &amp; Recommendations</h1><p>See the most active stocks and browse the latest deduplicated broker calls.</p></div></div>
    <PageTabs id="calls" label="Hot Stocks and Recommendations" tabs={tabs} active={tab} onChange={changeTab}>
      {tab === 'hot' ? <HotStocksPage/> : <RecommendationsPage/>}
    </PageTabs>
  </>;
}
