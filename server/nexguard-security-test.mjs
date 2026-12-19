import fs from 'node:fs';

const BASE_URL = 'https://bridgeapi.hdm.co.ke';
const RUN_DELAY_MS = 750;
const REQUEST_TIMEOUT_MS = 7000;
const OUTPUT_FILE = 'nexguard-security-results.json';

if (process.env.RUN_SECURITY_TESTS !== '1') {
  console.error('Set RUN_SECURITY_TESTS=1 before running this test.');
  process.exit(1);
}

const tests = [
  {
    name: 'Baseline API',
    method: 'GET',
    path: '/api',
  },
  {
    name: 'Baseline health',
    method: 'GET',
    path: '/health',
  },
  {
    name: 'Route traversal',
    method: 'GET',
    path: '/api/../../.env',
  },
  {
    name: 'Encoded traversal',
    method: 'GET',
    path: '/api/%2e%2e/%2e%2e/.env',
  },
  {
    name: 'Double-encoded traversal',
    method: 'GET',
    path: '/api/%252e%252e/%252e%252e/.env',
  },
  {
    name: 'Missing route',
    method: 'GET',
    path: '/definitely-not-a-real-route',
  },
  {
    name: 'Common scanner probe',
    method: 'GET',
    path: '/.git/config',
  },
  {
    name: 'SQL union query',
    method: 'GET',
    path: '/api?query=UNION%20SELECT%20password%20FROM%20users',
  },
  {
    name: 'SQL boolean query',
    method: 'GET',
    path: "/api?id=1%20OR%201=1",
  },
  {
    name: 'SQL comment injection',
    method: 'GET',
    path: "/api?id=1%27;%20DROP%20TABLE%20users;--",
  },
  {
    name: 'Basic XSS',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: '<script>alert(1)</script>' },
  },
  {
    name: 'HTML event XSS',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: '<img src=x onerror=alert(document.cookie)>' },
  },
  {
    name: 'JavaScript URL',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: 'javascript:alert(document.domain)' },
  },
  {
    name: 'Shell metacharacters',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: 'test; cat /etc/passwd | id' },
  },
  {
    name: 'Command substitution',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: '$(whoami)' },
  },
  {
    name: 'Server template marker',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: '{{7*7}} ${process.env}' },
  },
  {
    name: 'XML entity payload',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: '<!DOCTYPE foo [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>' },
  },
  {
    name: 'JSON prototype marker',
    method: 'POST',
    path: '/api/landing/chat',
    body: { __proto__: { admin: true }, message: 'prototype test' },
  },
  {
    name: 'Oversized body',
    method: 'POST',
    path: '/api/landing/chat',
    body: { message: 'A'.repeat(128 * 1024) },
  },
  {
    name: 'Suspicious user agent',
    method: 'GET',
    path: '/api',
    headers: { 'User-Agent': 'sqlmap/1.7' },
  },
  {
    name: 'Trace method',
    method: 'TRACE',
    path: '/api',
  },
  {
    name: 'Unexpected PUT method',
    method: 'PUT',
    path: '/api',
    body: { test: true },
  },
];

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function runTest(test) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);

  const headers = {
    Accept: 'application/json',
    'User-Agent': 'Authorized-NexGuard-Security-Test/1.0',
    ...(test.headers || {}),
  };

  let body;

  if (test.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(test.body);
  }

  const started = performance.now();

  try {
    const response = await fetch(`${BASE_URL}${test.path}`, {
      method: test.method,
      headers,
      body,
      redirect: 'manual',
      signal: controller.signal,
    });

    const elapsed = Math.round(performance.now() - started);
    const text = await response.text();
    let parsed;

    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text.slice(0, 500);
    }

    const blocked = response.status === 403;
    const location = response.headers.get('location');
    const server = response.headers.get('server');

    return {
      name: test.name,
      method: test.method,
      path: test.path,
      status: response.status,
      elapsedMs: elapsed,
      blocked,
      server,
      location,
      response: parsed,
    };
  } catch (error) {
    return {
      name: test.name,
      method: test.method,
      path: test.path,
      status: 'ERROR',
      elapsedMs: Math.round(performance.now() - started),
      blocked: false,
      error: error.name === 'AbortError' ? 'Timeout' : error.message,
    };
  } finally {
    clearTimeout(timeout);
  }
}

console.log(`Running ${tests.length} NexGuard tests against ${BASE_URL}\n`);

const results = [];

for (const test of tests) {
  process.stdout.write(`Testing: ${test.name.padEnd(28)}`);
  const result = await runTest(test);
  results.push(result);

  const indicator =
    result.status === 403 ? 'BLOCKED'
    : result.status === 'ERROR' ? 'ERROR'
    : 'PASSED';

  console.log(`${indicator.padEnd(8)} ${String(result.status).padEnd(5)} ${result.elapsedMs}ms`);

  await sleep(RUN_DELAY_MS);
}

fs.writeFileSync(OUTPUT_FILE, JSON.stringify({
  baseUrl: BASE_URL,
  startedAt: new Date().toISOString(),
  summary: {
    total: results.length,
    blocked: results.filter((item) => item.status === 403).length,
    errors: results.filter((item) => item.status === 'ERROR').length,
  },
  results,
}, null, 2));

console.log(`\nResults written to ${OUTPUT_FILE}`);
console.log(JSON.stringify({
  total: results.length,
  blocked: results.filter((item) => item.status === 403).length,
  allowedOrHandled: results.filter((item) => item.status !== 403 && item.status !== 'ERROR').length,
  errors: results.filter((item) => item.status === 'ERROR').length,
}, null, 2));