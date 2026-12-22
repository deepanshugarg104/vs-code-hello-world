# Stock Market Agent

A VS Code Chat participant that gathers public market data and recent news, then asks GitHub Copilot to produce a concise research report.

## Development

```powershell
npm install
npm run compile
code --extensionDevelopmentPath="$PWD"
```

Open VS Code Chat and use:

```text
@stock Analyze AAPL
@stock What risks matter for MSFT?
```

The MVP uses Yahoo Finance chart and news endpoints and clearly labels analysis as research rather than financial advice.
