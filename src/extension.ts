import * as vscode from "vscode";

type ChartPoint = {
  timestamp: number;
  close: number | null;
};

type MarketSnapshot = {
  symbol: string;
  shortName: string;
  exchange: string;
  currency: string;
  regularMarketPrice: number | null;
  previousClose: number | null;
  regularMarketChangePercent: number | null;
  fiftyTwoWeekHigh: number | null;
  fiftyTwoWeekLow: number | null;
  chart: ChartPoint[];
  news: Array<{ title: string; publisher: string; link: string; published: string }>;
};

type CompanyMatch = {
  symbol: string;
  name: string;
  exchange: string;
};

async function fetchJson(url: string): Promise<any> {
  const response = await fetch(url, {
    headers: { "User-Agent": "Stock-Market-Agent/0.1 (VS Code)" },
  });

  if (!response.ok) {
    throw new Error(`Data request failed (${response.status}) for ${url}`);
  }
  return response.json();
}

async function getMarketSnapshot(symbol: string): Promise<MarketSnapshot> {
  const encodedSymbol = encodeURIComponent(symbol.toUpperCase());
  const quoteUrl = `https://query1.finance.yahoo.com/v8/finance/chart/${encodedSymbol}?range=1y&interval=1d&includePrePost=false&events=div%2Csplits`;
  const chartData = await fetchJson(quoteUrl);
  const result = chartData.chart?.result?.[0];

  if (!result) {
    throw new Error(`No market data found for "${symbol}". Check the ticker symbol.`);
  }

  const meta = result.meta ?? {};
  const timestamps: number[] = result.timestamp ?? [];
  const closes: Array<number | null> = result.indicators?.quote?.[0]?.close ?? [];
  const chart = timestamps.map((timestamp, index) => ({
    timestamp,
    close: closes[index] ?? null,
  })).filter(point => point.close !== null);
  const latestClose = chart.at(-1)?.close ?? null;
  const previousClose = chart.at(-2)?.close ?? null;

  const newsUrl = `https://query1.finance.yahoo.com/v1/finance/search?q=${encodedSymbol}&quotesCount=1&newsCount=8`;
  let news: MarketSnapshot["news"] = [];

  try {
    const searchData = await fetchJson(newsUrl);
    news = (searchData.news ?? []).map((item: any) => ({
      title: item.title ?? "Untitled",
      publisher: item.publisher ?? "Unknown publisher",
      link: item.link ?? "",
      published: item.providerPublishTime
        ? new Date(item.providerPublishTime * 1000).toISOString()
        : "Unknown time",
    }));
  } catch {
    news = [];
  }

  return {
    symbol: meta.symbol ?? symbol.toUpperCase(),
    shortName: meta.shortName ?? meta.longName ?? symbol.toUpperCase(),
    exchange: meta.exchangeName ?? "Unknown exchange",
    currency: meta.currency ?? "USD",
    regularMarketPrice: meta.regularMarketPrice ?? latestClose,
    previousClose,
    regularMarketChangePercent: latestClose !== null && previousClose
      ? ((latestClose - previousClose) / previousClose) * 100
      : null,
    fiftyTwoWeekHigh: meta.fiftyTwoWeekHigh ?? null,
    fiftyTwoWeekLow: meta.fiftyTwoWeekLow ?? null,
    chart,
    news,
  };
}

function extractTicker(text: string): string | null {
  const tickerInText = text.match(/\b[A-Z]{1,5}(?:\.[A-Z]{1,2})?\b/);
  if (tickerInText && tickerInText[0].length > 1) {
    return tickerInText[0];
  }
  return null;
}

function extractCompanyName(text: string): string {
  return text.trim()
    .replace(/^(?:please\s+)?(?:analy[sz]e|review|research|summari[sz]e|check)\s+/i, "")
    .replace(/\s+(?:stock|shares?)\??$/i, "")
    .trim();
}

async function findCompanies(query: string): Promise<CompanyMatch[]> {
  const data = await fetchJson(
    `https://query1.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=10&newsCount=0`
  );
  const equities = (data.quotes ?? []).filter((quote: any) =>
    quote.quoteType === "EQUITY" && quote.symbol
  );
  const exact = equities.find((quote: any) =>
    quote.symbol.toUpperCase() === query.toUpperCase()
  );
  const candidates = exact ? [exact] : equities;
  const companies = new Map<string, CompanyMatch>();

  for (const quote of candidates) {
    const name = quote.longname ?? quote.shortname ?? quote.symbol;
    const match = {
      symbol: quote.symbol,
      name,
      exchange: quote.exchange ?? "Unknown exchange",
    };
    const existing = companies.get(name);
    if (!existing || (match.symbol.endsWith(".NS") && !existing.symbol.endsWith(".NS"))) {
      companies.set(name, match);
    }
  }

  return [...companies.values()];
}

function formatNumber(value: number | null, currency = ""): string {
  if (value === null) return "N/A";
  return `${currency ? currency + " " : ""}${value.toLocaleString(undefined, {
    maximumFractionDigits: 2,
  })}`;
}

function buildPrompt(snapshot: MarketSnapshot, question: string): string {
  const chart = snapshot.chart.slice(-20).map(point =>
    `${new Date(point.timestamp * 1000).toISOString().slice(0, 10)}:${point.close}`
  ).join(", ");
  const news = snapshot.news.map(item =>
    `- ${item.title} | ${item.publisher} | ${item.published} | ${item.link}`
  ).join("\n");

  return [
    "You are a cautious stock market research assistant.",
    "Use only the supplied data. Separate facts from interpretation.",
    "Do not claim that a stock should be bought or sold.",
    "Include a risk section and state that this is for research, not financial advice.",
    "Cite every external fact with its source URL or source name and timestamp.",
    "",
    `User question: ${question}`,
    "",
    "MARKET SNAPSHOT",
    `Symbol: ${snapshot.symbol}`,
    `Name: ${snapshot.shortName}`,
    `Exchange: ${snapshot.exchange}`,
    `Price: ${formatNumber(snapshot.regularMarketPrice, snapshot.currency)}`,
    `Change: ${snapshot.regularMarketChangePercent?.toFixed(2) ?? "N/A"}%`,
    `52-week high: ${formatNumber(snapshot.fiftyTwoWeekHigh, snapshot.currency)}`,
    `52-week low: ${formatNumber(snapshot.fiftyTwoWeekLow, snapshot.currency)}`,
    `Recent daily closes: ${chart}`,
    "",
    "RECENT NEWS",
    news || "No recent news returned.",
  ].join("\n");
}

export function activate(context: vscode.ExtensionContext) {
  const participant = vscode.chat.createChatParticipant(
    "stockMarketAgent",
    async (request, chatContext, response, token) => {
      const ticker = extractTicker(request.prompt);
      const query = ticker ?? extractCompanyName(request.prompt);
      if (!query) {
        response.markdown(
          "Enter a company name or ticker, for example: `@stock Analyze Apple` or `@stock Analyze AAPL`."
        );
        return;
      }

      try {
        response.progress(`Looking up ${query}...`);
        const companies = await findCompanies(query);
        if (companies.length === 0) {
          response.markdown(`No listed company found for "${query}". Try its ticker symbol.`);
          return;
        }
        if (companies.length > 1) {
          response.markdown([
            `I found multiple companies matching "${query}". Which one did you mean?`,
            ...companies.map(company =>
              `- **${company.name}** — \`${company.symbol}\` (${company.exchange})`
            ),
            "",
            "Reply with the ticker symbol to continue.",
          ].join("\n"));
          return;
        }

        const company = companies[0];
        response.progress(`Gathering market data for ${company.symbol}...`);
        const snapshot = await getMarketSnapshot(company.symbol);

        const [model] = await vscode.lm.selectChatModels({
          vendor: "copilot",
        });
        if (!model) {
          response.markdown(
            "GitHub Copilot Chat is unavailable. Sign in and enable Copilot, then try again."
          );
          return;
        }

        const prompt = buildPrompt(snapshot, request.prompt);
        const messages = [
          vscode.LanguageModelChatMessage.User(prompt),
        ];
        const result = await model.sendRequest(messages, {}, token);

        for await (const fragment of result.text) {
          response.markdown(fragment);
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        response.markdown(`Unable to complete the report: ${message}`);
      }
    }
  );

  participant.iconPath = new vscode.ThemeIcon("graph");
  context.subscriptions.push(participant);

  context.subscriptions.push(
    vscode.commands.registerCommand("stockMarketAgent.report", async () => {
      const ticker = await vscode.window.showInputBox({
        prompt: "Enter a stock ticker",
        placeHolder: "AAPL",
      });
      if (ticker) {
        await vscode.commands.executeCommand("workbench.action.chat.open", {
          query: `@stock Analyze ${ticker.trim().toUpperCase()}`,
        });
      }
    })
  );
}
