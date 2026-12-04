/**
 * Local Chrome profile
 *
 * Zero external dependency alternative to the GPM/Dolphin profile services:
 * launches the installed Chrome with its own user-data-dir so cookies and
 * storage stay isolated per account. Exposes the same interface as the
 * Dolphin profile (profileId / getBrowser / getPage / stop).
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import puppeteer from 'puppeteer-core';
import logger from '../utils/logger.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILES_DIR = path.join(__dirname, '../../.profiles');
const CHROME_PATH =
    process.env.CHROME_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

class LocalProfile {
    constructor(profileId, proxy = null) {
        this.profileId = profileId;
        this.proxy = proxy;
        this.browser = null;
        this.userDataDir = path.join(PROFILES_DIR, profileId);
    }

    async start() {
        if (!fs.existsSync(CHROME_PATH)) {
            throw new Error(`Chrome not found at ${CHROME_PATH}. Set CHROME_PATH in .env`);
        }
        fs.mkdirSync(this.userDataDir, { recursive: true });

        const args = [
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-blink-features=AutomationControlled',
            '--window-size=1440,900',
            '--lang=en-US',
            // Keep timers and rendering alive when the window is not frontmost,
            // otherwise humanClick's requestAnimationFrame loop stalls for minutes.
            '--disable-background-timer-throttling',
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding'
        ];
        if (this.proxy && this.proxy.ip) {
            args.push(`--proxy-server=http://${this.proxy.ip}:${this.proxy.port}`);
        }

        logger.info('Launching local Chrome', { profileId: this.profileId });
        this.browser = await puppeteer.launch({
            executablePath: CHROME_PATH,
            userDataDir: this.userDataDir,
            headless: process.env.HEADLESS === 'false' ? false : 'new',
            defaultViewport: null,
            protocolTimeout: 45000,
            args
        });

        // Hide the automation flags Google probes before deciding to reject
        const stealthPage = await this.getPage();
        // headless UA says "HeadlessChrome/xxx"; Google feeds on that
        const realUa = (await this.browser.version()).replace('HeadlessChrome', 'Chrome');
        await stealthPage.setUserAgent(realUa).catch(() => {});
        await stealthPage
            .evaluateOnNewDocument(() => {
                Object.defineProperty(navigator, 'webdriver', { get: () => undefined });
                Object.defineProperty(navigator, 'languages', { get: () => ['en-US', 'en'] });
                Object.defineProperty(navigator, 'plugins', { get: () => [1, 2, 3, 4, 5] });
                window.chrome = window.chrome || { runtime: {} };
            })
            .catch(() => {});

        if (this.proxy && this.proxy.username) {
            const page = await this.getPage();
            await page.authenticate({
                username: this.proxy.username,
                password: this.proxy.password
            });
        }
    }

    async getBrowser() {
        return this.browser;
    }

    async getPage() {
        const pages = await this.browser.pages();
        return pages[0] || this.browser.newPage();
    }

    async stop() {
        if (!this.browser) return;
        await this.browser.close().catch((e) => logger.warn('Chrome close failed', { error: e.message }));
        this.browser = null;
    }
}

export async function createAndStartProfile(profileName, proxy = null) {
    const profileId = profileName.replace(/[^a-zA-Z0-9_-]/g, '_');
    const profile = new LocalProfile(profileId, proxy);
    await profile.start();
    return profile;
}

export default { createAndStartProfile };
