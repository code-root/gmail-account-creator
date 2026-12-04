/**
 * 5SIM v1 Provider
 *
 * Replaces fivesim-api-legacy.js, whose upstream endpoint api1.5sim.net
 * now answers 403 (legacy stub retired). Talks to the documented v1 REST API.
 *
 * Exposes the same shape as sms-verification-api.js so sms-provider.js can
 * swap providers without the caller changing.
 */

import axios from 'axios';
import logger from '../utils/logger.js';

const BASE = 'https://5sim.net/v1';
const PRODUCTS = { go: 'google', google: 'google' };

// Operators to walk when the requested one (or 'any') yields no stock.
// Ordered by measured 24h delivery rate for product=google.
const FALLBACK_OPERATORS = ['any', 'virtual58', 'virtual66', 'virtual4', 'virtual51'];

function apiKey() {
    const key = process.env.FIVESIM_API_KEY || process.env.SMS_VERIFY_API_KEY || '';
    if (!key) throw new Error('FIVESIM_API_KEY not configured');
    return key;
}

function headers() {
    return { Authorization: `Bearer ${apiKey()}` };
}

async function call(path) {
    // Keep the raw body: 5sim answers plain text ("no free phones") on failure.
    const res = await axios.get(`${BASE}${path}`, {
        headers: headers(),
        timeout: 30000,
        transformResponse: [(d) => d],
        validateStatus: () => true
    });
    if (res.status === 403) throw new Error('BAD_KEY');
    return res.data;
}

function parse(body) {
    if (typeof body !== 'string') return body;
    const t = body.trim();
    if (t.startsWith('{') || t.startsWith('[')) return JSON.parse(t);
    return { text: t };
}

export async function getBalance() {
    const raw = parse(await call('/user/profile'));
    if (raw.text) throw new Error(raw.text);
    return raw.balance;
}

export async function buyNumberAndGetSMS(service, country, operator, options = {}) {
    const product = PRODUCTS[(service || 'go').toLowerCase()] || 'google';
    const explicit = (operator || process.env.FIVESIM_OPERATOR || 'any').toLowerCase();
    const candidates = [...new Set([explicit, ...FALLBACK_OPERATORS])].filter((op) => op !== '');
    let lastError = 'no free phones';

    for (const op of candidates) {
        const budgetLeft = options.deadline ? options.deadline - Date.now() : Infinity;
        if (budgetLeft <= 0) break;

        const raw = parse(await call(`/user/buy/activation/${country}/${op}/${product}`));
        if (raw.id && raw.phone) {
            const phone = String(raw.phone).replace(/\s+/g, '');
            logger.info('5SIM number bought', { orderId: raw.id, country, operator: op, product });
            return { success: true, id: raw.id, orderId: raw.id, phone, country, operator: op };
        }
        lastError = raw.text || 'no free phones';
        logger.debug('5SIM buy attempt failed', { country, operator: op, error: lastError });
        if (/balance|not enough|BAD_KEY/i.test(lastError)) break;
    }
    throw new Error(`NO_NUMBERS: ${lastError}`);
}

export async function getOrderStatus(orderId) {
    const raw = parse(await call(`/user/check/${orderId}`));
    if (raw.text) return { status: 'ERROR', error: raw.text };
    return { status: raw.status, sms: raw.sms || [], raw };
}

export async function waitForSMS(orderId, maxWaitTime = 300000, checkInterval = 3000) {
    const deadline = Date.now() + maxWaitTime;
    while (Date.now() < deadline) {
        const state = await getOrderStatus(orderId);
        const first = (state.sms || [])[0];
        if (first) {
            const code = first.code || (first.text || '').match(/\d{4,8}/)?.[0];
            if (code) return code;
        }
        if (['CANCELED', 'TIMEOUT', 'FINISHED'].includes(state.status) && !(state.sms || []).length) {
            throw new Error(`Order ${orderId} ended without SMS (${state.status})`);
        }
        await new Promise((r) => setTimeout(r, checkInterval));
    }
    throw new Error(`Timeout waiting for SMS on order ${orderId}`);
}

export async function cancelOrder(orderId) {
    const raw = parse(await call(`/user/cancel/${orderId}`));
    return !raw.text;
}

export async function finishOrder(orderId) {
    const raw = parse(await call(`/user/finish/${orderId}`));
    return !raw.text;
}

export async function requestResend(orderId) {
    // v1 resend is a separate endpoint that few operators honour; poll instead.
    const state = await getOrderStatus(orderId);
    return state.status === 'RECEIVED';
}

/** Legacy status codes used by creator.js: 3 = retry, 6 = finish, 8 = cancel. */
export async function setOrderStatus(orderId, status) {
    if (status === 6) return (await finishOrder(orderId)) ? 'ACCESS_ACTIVATION' : 'ERROR';
    if (status === 8) return (await cancelOrder(orderId)) ? 'ACCESS_CANCEL' : 'ERROR';
    return (await requestResend(orderId)) ? 'ACCESS_RETRY_GET' : 'ERROR';
}
