import { lazy, Suspense } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { Loading } from './components/Loading';
import { AppLayout } from './layouts/AppLayout';

const DashboardPage = lazy(async () => ({ default: (await import('./pages/DashboardPage')).DashboardPage }));
const CallsPage = lazy(async () => ({ default: (await import('./pages/CallsPage')).CallsPage }));
const SignalsPage = lazy(async () => ({ default: (await import('./pages/SignalsPage')).SignalsPage }));
const StockDetailsPage = lazy(async () => ({ default: (await import('./pages/StockDetailsPage')).StockDetailsPage }));
const StocksPage = lazy(async () => ({ default: (await import('./pages/StocksPage')).StocksPage }));
const CalendarPage = lazy(async () => ({ default: (await import('./pages/CalendarPage')).CalendarPage }));
const NewsPage = lazy(async () => ({ default: (await import('./pages/NewsPage')).NewsPage }));

function LegacyRedirect({ to, tab }: { to: string; tab: string }) {
  const location = useLocation();
  const params = new URLSearchParams(location.search);
  params.set('tab', tab);
  return <Navigate to={`${to}?${params.toString()}`} replace/>;
}

export default function App() {
  return (
    <Suspense fallback={<Loading/>}>
      <Routes>
        <Route element={<AppLayout/>}>
          <Route path="/dashboard" element={<DashboardPage/>}/>
          <Route path="/news" element={<NewsPage/>}/>
          <Route path="/calls" element={<CallsPage/>}/>
          <Route path="/stocks" element={<StocksPage/>}/>
          <Route path="/stocks/:symbol" element={<StockDetailsPage/>}/>
          <Route path="/calendar" element={<CalendarPage/>}/>
          <Route path="/signals" element={<SignalsPage/>}/>
          <Route path="/hot-stocks" element={<LegacyRedirect to="/calls" tab="hot"/>}/>
          <Route path="/recommendations" element={<LegacyRedirect to="/calls" tab="recommendations"/>}/>
          <Route path="/strategy-screens" element={<LegacyRedirect to="/signals" tab="screens"/>}/>
          <Route path="/ai-signals" element={<LegacyRedirect to="/signals" tab="quant"/>}/>
        </Route>
        <Route path="*" element={<Navigate to="/dashboard" replace/>}/>
      </Routes>
    </Suspense>
  );
}
