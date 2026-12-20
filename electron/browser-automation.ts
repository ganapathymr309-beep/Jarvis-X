import { chromium, type BrowserContext, type Page } from "playwright-core";

export type BrowserAutomationStatus = {
  available: boolean;
  active: boolean;
  url?: string;
  title?: string;
};

export type SearchResult = { title: string; url: string; snippet: string };

export class BrowserAutomation {
  private context: BrowserContext | undefined;
  private page: Page | undefined;

  constructor(private readonly executablePath: string, private readonly profileDirectory: string) {}

  async status(): Promise<BrowserAutomationStatus> {
    return {
      available: Boolean(this.executablePath),
      active: Boolean(this.context && this.context.browser()?.isConnected()),
      url: this.page?.url(),
      title: await this.page?.title()
    };
  }

  async open(url: string) {
    const page = await this.ensurePage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30_000 });
    return { succeeded: true, message: `Opened ${page.url()}.`, url: page.url(), title: await page.title() };
  }

  async search(query: string): Promise<{ succeeded: boolean; message: string; results: SearchResult[] }> {
    const page = await this.ensurePage();
    const searchUrl = `https://www.google.com/search?q=${encodeURIComponent(query)}`;
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 30_000 });
    const bodyText = await page.locator("body").innerText({ timeout: 10_000 });
    if (page.url().includes("/sorry/") || /unusual traffic|not a robot/i.test(bodyText)) {
      throw new Error("Google blocked automated search. Complete the browser security check manually.");
    }
    const results = await page.locator("h3").evaluateAll((headings) =>
      headings.slice(0, 12).map((heading) => {
        const link = heading.closest("a[href]");
        const container = heading.closest("div.MjjYud") ?? heading.parentElement?.parentElement;
        const snippet = container?.querySelector("[data-sncf], .VwiC3b");
        return {
          title: heading.textContent?.trim() ?? "",
          url: (link as unknown as { href?: string } | null)?.href ?? "",
          snippet: snippet?.textContent?.trim() ?? container?.textContent?.trim().slice(0, 240) ?? ""
        };
      }).filter((item) => item.title && item.url)
    );
    return {
      succeeded: true,
      message: `Found ${results.length} Google results.`,
      results
    };
  }

  async readPage() {
    const page = await this.ensurePage();
    const title = await page.title();
    const text = await page.locator("body").innerText({ timeout: 10_000 });
    const links = await page.locator("a[href]").evaluateAll((anchors) =>
      anchors.slice(0, 30).map((anchor) => ({
        text: anchor.textContent?.trim() ?? "",
        url: (anchor as unknown as { href?: string }).href ?? ""
      })).filter((item) => item.text && item.url)
    );
    return {
      succeeded: true,
      message: "Read the active browser page.",
      title,
      url: page.url(),
      text: text.slice(0, 12_000),
      links
    };
  }

  async close() {
    await this.context?.close();
    this.context = undefined;
    this.page = undefined;
  }

  private async ensurePage() {
    if (!this.executablePath) throw new Error("Google Chrome was not found.");
    if (!this.context) {
      this.context = await chromium.launchPersistentContext(this.profileDirectory, {
        executablePath: this.executablePath,
        headless: false,
        viewport: null,
        args: ["--disable-features=Translate"]
      });
      this.page = this.context.pages()[0] ?? await this.context.newPage();
    }
    if (!this.page || this.page.isClosed()) {
      this.page = this.context.pages()[0] ?? await this.context.newPage();
    }
    return this.page;
  }
}
