import { useSearchParams } from 'react-router-dom';
import { PageTabs, type PageTab } from '../components/PageTabs';
import { StrategyScreensPage } from './StrategyScreensPage';
import { QuantSignalsPage } from './QuantSignalsPage';

type SignalsTab = 'screens' | 'quant';
const tabs: Array<PageTab<SignalsTab>> = [
  { value: 'screens', label: 'Strategy Screens' },
  { value: 'quant', label: 'AI & Quant Signals' },
];

export function SignalsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const tab: SignalsTab = searchParams.get('tab') === 'quant' ? 'quant' : 'screens';
  const changeTab = (value: SignalsTab) => {
    const next = new URLSearchParams(searchParams);
    next.set('tab', value);
    setSearchParams(next);
  };
  return <>
    <div className="page-heading"><div><p className="eyebrow">Systematic research</p><h1>Screens &amp; Signals</h1><p>Use rule-based strategy screens and AI and quantitative signals for systematic research.</p></div></div>
    <PageTabs id="signals" label="Screens and Signals" tabs={tabs} active={tab} onChange={changeTab}>
      {tab === 'screens' ? <StrategyScreensPage/> : <QuantSignalsPage/>}
    </PageTabs>
  </>;
}
