// Metric explanations shown in tooltips on the stock page.
// Edit wording here. The UI looks up each entry by its metric ID.
export const METRIC_GLOSSARY = {
  // Price and size
  currentPrice: "The price at which the share last traded. It changes throughout market hours, and on a delayed feed the real price may already be different.",
  marketCap: "Share price multiplied by the total number of shares. It shows the company's size. Large companies are usually more stable, while small ones can grow faster but carry more risk.",
  range52Week: "The lowest and highest prices over the past year. A position near 0% means the price is close to the low, and near 100% close to the high. A low position doesn't automatically mean cheap.",
  dayRange: "The lowest and highest prices of the trading day. It shows how much the price has swung.",
  volume: "The number of shares traded. A price move on above-average volume has more participation behind it than one on low volume.",

  // Valuation
  trailingPE: "Price divided by the last 12 months' earnings per share. A P/E of 15 means you pay ₹15 for each ₹1 of yearly profit. Compare it with similar companies and the stock's own history.",
  forwardPE: "Price divided by expected earnings per share. If it is below trailing P/E, earnings are expected to rise. Estimates can be wrong.",
  pegRatio: "P/E divided by the yearly earnings growth rate. A P/E of 20 with 10% growth gives a PEG of 2. Around 1 is often considered fair.",
  evEbitda: "Enterprise value (market cap plus debt, minus cash) divided by earnings before interest, tax, depreciation and amortisation. It helps compare companies with different debt levels. It is less useful for banks.",

  // Business quality
  returnOnEquity: "Yearly net profit divided by shareholders' equity. An ROE of 20% means ₹20 of profit for every ₹100 of equity. Heavy borrowing can inflate it.",
  debtToEquity: "Total debt divided by shareholders' equity. A value of 0.5 means ₹50 of debt per ₹100 of equity. What is normal varies by industry.",
  freeCashFlow: "Cash from operations minus spending on equipment and other long-term assets. It can fund dividends, buybacks, debt repayment or expansion.",
  operatingMargin: "Operating profit as a percentage of revenue. A 20% margin means ₹20 remains from every ₹100 of sales before interest and tax.",

  // Fair value
  grahamNumber: "The square root of 22.5 × earnings per share × book value per share. It is a cautious price ceiling, best suited to companies with substantial assets.",
  grahamGrowthFormula: "Estimates value from earnings, expected growth and bond yields. Small changes in the growth figure can change the result a lot.",
  relativePE: "Company earnings per share multiplied by a comparison group's median P/E. It is only as good as the group chosen.",
  discountedCashFlow: "Forecasts future cash flows and converts them into today's value, since money received later is worth less. It depends heavily on assumptions.",
  medianFairValue: "The weighted base fair value of the applicable methods. A wide spread between methods means high uncertainty.",
  baseFairValue: "The weighted average of the applicable method values. Weights are fixed in server config and shown in the assumptions.",
  bearBaseBull: "Bear is the cautious case, base is the weighted central value, and bull is the optimistic case. Models vary growth by 3 points and discount rate by 1 point; peer methods use the 25th, 50th and 75th percentile multiples.",
  justifiedPB: "Justified price-to-book = (return on equity minus growth) divided by (cost of equity minus growth), multiplied by book value per share. Used for banks and other financials.",
  peerPB: "Book value per share multiplied by the median price-to-book of similar companies. Needs at least five usable peers in the same industry, or else the same sector.",
  peerPE: "Earnings per share multiplied by the median price-to-earnings of similar companies. Needs at least five usable peers in the same industry, or else the same sector.",
  ddm: "Dividend discount model: dividend per share times (1 plus growth) divided by (cost of equity minus growth). Used for steady dividend payers.",
  evEbitdaAverage: "EV/EBITDA on five-year average EBITDA smooths out the peaks and lows of a cyclical business. Debt is subtracted and cash is added to get equity value per share.",
  peerEvEbitda: "Latest EBITDA multiplied by the median enterprise value to EBITDA of similar companies, minus debt plus cash, divided by shares.",
  reverseDcf: "The growth rate that today's share price implies under the DCF assumptions. A high implied growth rate means the price already expects a lot.",
  valuationConfidence: "High, Medium or Low based on the number of methods, their spread, the age of the annual statement, missing inputs and peer data.",
  wacc: "Weighted average cost of capital, the return lenders and shareholders require. A higher WACC lowers the DCF value.",
  terminalGrowth: "The assumed steady growth after the forecast years. Raising it even slightly can increase the DCF value considerably.",

  // Analysts and ownership
  consensusTarget: "A combined figure from analysts' price targets. The upside or downside shows its distance from the current price.",
  analystOpinion: "The number of analysts giving each rating from Strong Buy to Strong Sell. A wide spread shows disagreement.",
  beta: "How strongly the stock has moved relative to the market. A beta of 1.5 suggests swings about 1.5 times the market's, and 0.5 about half.",
  institutionalOwnership: "The percentage of shares held by mutual funds, insurers and other institutions. It shows their interest, not future performance.",
  dividendYield: "Yearly dividend per share divided by share price. A 4% yield is about ₹4 a year per ₹100 invested. It can also rise because the price has fallen.",
  payoutRatio: "The percentage of profit paid as dividends. A very high ratio leaves less for growth and may be hard to sustain.",
  insiderActivity: "Share purchases and sales by directors, executives and other insiders. Sales can happen for personal reasons, so they aren't always a warning.",

  // Strategy screens
  qualityCompounder: "Looks for strong businesses with high returns that can keep reinvesting and growing.",
  consistentCompounder: "Looks for steady growth over several years, not one good year.",
  assetBargain: "Looks for a market price that is low compared with the company's assets.",
  growthAtFairPrice: "Looks for growing companies whose valuation isn't excessive.",
  defensiveValue: "Looks for financially sound, reasonably priced companies suited to cautious investors.",
  totalReturnValue: "Looks for reasonably priced stocks that also pay dividends.",
  dataCoverage: "The percentage of required data that was available. A high score with low coverage is less reliable.",

  // AI and technical signals
  aiConsensus: "The combined result of the five engines. It summarises them and can hide disagreement between them.",
  score: "The direction and strength of a signal. Positive leans bullish, negative bearish and near zero neutral.",
  confidence: "How certain the model is about its signal. It is not the probability of making money.",
  rangingRegime: "The price is moving sideways within a band, without a clear trend.",
  meanReversion: "Assumes prices that move unusually far from their average may return towards it. They can also keep moving away.",
  rsi14: "A 0 to 100 measure of recent gains against losses over 14 periods. Below 30 is often called oversold, and above 70 overbought.",
  lowerBollingerBand: "Usually two standard deviations below the 20-day average. A price near it is low relative to recent movement.",
  multiFactorScore: "Combines measures such as value, quality and momentum into one figure. The exact factors depend on the model.",
  trendBreakout: "Looks for prices moving decisively in one direction. It can give false signals in sideways markets.",
  ema20_50: "Moving averages that give recent prices more weight. A price above both suggests strength, and below both weakness.",
  smartMoneyFlow: "Infers buying or selling pressure from price and volume. It doesn't track actual institutional orders.",
  chaikinMoneyFlow: "Measures volume-weighted pressure, usually over 20 days. Above zero suggests buying and below zero selling.",
  obv: "On-balance volume adds volume on up days and subtracts it on down days. Its direction matters more than the number itself.",
  adaptiveMlProbability: "The model's estimated chance of a gain of 5% or more within 20 days. It is learned from past data.",
  balancedAccuracy: "The average of accuracy on each of the two outcomes. About 50% is no better than guessing.",

  // Additional Yahoo Finance fundamentals
  openPrice: "The first traded price of the current session. Compare it with the previous close to see the opening gap.",
  fiftyDayAverage: "The average closing price over the last 50 trading days. A price above it suggests a short-term upward trend.",
  twoHundredDayAverage: "The average closing price over about the last 200 trading days. Investors often use it to judge the long-term trend.",
  oneYearChange: "The change in share price over the past year, including dividends.",
  priceToSales: "Market capitalisation divided by the last 12 months of revenue. It helps value loss-making companies, but it ignores debt and profit margins.",
  enterpriseValue: "Market capitalisation plus total debt minus cash. It is the total value a buyer would pay for the business.",
  evToRevenue: "Enterprise value divided by revenue. It is like price-to-sales, but it includes debt and cash.",
  trailingEps: "Profit for the last 12 months divided by the number of shares. It is the earnings behind the trailing P/E.",
  forwardEps: "Expected earnings per share for the next year, based on analyst estimates. Estimates can be wrong.",
  bookValuePerShare: "Shareholders' equity divided by the number of shares. It is the accounting value of one share.",
  profitMargin: "Net profit as a percentage of revenue. A 10% margin means ₹10 of profit per ₹100 of sales.",
  grossMargin: "Gross profit as a percentage of revenue, after the direct cost of goods. A high margin can show pricing power.",
  ebitdaMargin: "EBITDA as a percentage of revenue. It shows operating profit before interest, tax and depreciation.",
  returnOnAssets: "Net profit divided by total assets. It shows how well the company uses its assets to earn profit.",
  currentRatio: "Current assets divided by current liabilities. Above 1 means short-term assets cover short-term dues.",
  quickRatio: "Like the current ratio but without inventory. Above 1 means the company can pay short-term dues without selling stock.",
  totalDebt: "All borrowings, short-term and long-term. Compare it with cash and with yearly cash flow.",
  totalCash: "Cash and short-term investments on the balance sheet. It can cover debt, dividends or expansion.",
  totalRevenue: "Total sales in the last 12 months, before any costs are taken out.",
  grossProfit: "Revenue minus the direct cost of the goods or services sold.",
  ebitda: "Earnings before interest, tax, depreciation and amortisation. It shows profit from core operations.",
  revenueGrowth: "The change in revenue compared with the same period last year.",
  earningsGrowth: "The change in profit compared with the same period last year.",
  targetRange: "The lowest and highest price targets from analysts, with the median. A wide range shows disagreement.",
  analystScore: "Yahoo's average analyst rating from 1 (Strong Buy) to 5 (Strong Sell). Lower values are more positive.",

  previousClose: "The closing price of the previous trading day. Today's change is measured from this price.",
  priceToBook: "Share price divided by book value per share. A value below 1 means the shares trade below their accounting value.",
  operatingCashFlow: "Cash produced by normal business operations in the last 12 months, before spending on assets. It can differ from profit because of timing and non-cash items.",

  // News
  sentimentScore: "Rates headlines from -1 (very negative) through 0 (neutral) to +1 (very positive). It can miss context, so read the article.",
} as const;

export type MetricGlossaryId = keyof typeof METRIC_GLOSSARY;
