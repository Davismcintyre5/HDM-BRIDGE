import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api';

const fallbackDocs = {
  baseUrl: API_URL,
  authentication: {
    type: 'Bearer',
    header: 'Authorization',
    example: 'Bearer YOUR_API_KEY',
  },
  endpoints: [
    { method: 'POST', path: '/emails/send', auth: 'apiKey', description: 'Send a transactional email' },
    { method: 'POST', path: '/sms/send', auth: 'apiKey', description: 'Send an SMS message' },
    { method: 'GET', path: '/senders/platform', auth: 'none', description: 'List verified platform senders' },
    { method: 'GET', path: '/currency/rates', auth: 'none', description: 'Get exchange rates' },
  ],
};

const authLabels = {
  apiKey: 'API key',
  session: 'Session',
  none: 'Public',
};

export default function DeveloperSection() {
  const [docs, setDocs] = useState(fallbackDocs);
  const [loadError, setLoadError] = useState(false);
  const previewEndpoints = docs.endpoints.filter(
    (item) => item.path === '/emails/send' || item.path === '/sms/send'
  );

  useEffect(() => {
    let cancelled = false;

    fetch(`${API_URL}/developers`)
      .then((response) => {
        if (!response.ok) throw new Error('Developer endpoint unavailable');
        return response.json();
      })
      .then((data) => {
        if (!cancelled && data?.success && Array.isArray(data.endpoints)) {
          setDocs(data);
          setLoadError(false);
        }
      })
      .catch(() => {
        if (!cancelled) setLoadError(true);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section id="developers" className="py-12 bg-gray-900 text-white">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        <div className="grid lg:grid-cols-[1fr_auto] gap-8 items-center">
          <div>
            <p className="text-sm font-semibold uppercase tracking-wider text-indigo-400">
              Developer API
            </p>
            <h2 className="mt-2 text-2xl sm:text-3xl font-bold">
              Build with a simple, public API
            </h2>
            <p className="mt-3 text-sm sm:text-base text-gray-300">
              Send transactional email and SMS with a single API key.
            </p>
            <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
              <span className="text-gray-400">API base URL:</span>
              <code className="rounded bg-gray-950 border border-gray-800 px-2.5 py-1 text-indigo-300 break-all">
                {docs.baseUrl}
              </code>
            </div>
            {loadError && (
              <p className="mt-2 text-xs text-amber-300">
                Showing core endpoints while the live catalog is unavailable.
              </p>
            )}
          </div>

          <div className="flex flex-col sm:flex-row lg:flex-col gap-3 lg:min-w-72">
            {previewEndpoints.map((item) => (
              <div key={`${item.method}-${item.path}`} className="flex items-center gap-3 rounded-lg bg-gray-950 border border-gray-800 px-4 py-3">
                <span className="rounded bg-indigo-500/20 px-2 py-1 text-xs font-bold text-indigo-300">
                  {item.method}
                </span>
                <div className="min-w-0">
                  <p className="text-sm font-medium text-gray-200">
                    {item.path === '/emails/send' ? 'Send email' : 'Send SMS'}
                  </p>
                  <code className="text-xs text-gray-500">{item.path}</code>
                </div>
                <span className="ml-auto text-xs text-gray-500">
                  {authLabels[item.auth] || item.auth}
                </span>
              </div>
            ))}
            <Link
              to="/api-reference"
              className="inline-flex items-center justify-center rounded-lg bg-indigo-600 px-5 py-3 text-sm font-semibold text-white hover:bg-indigo-500 transition-colors"
            >
              View all endpoints
            </Link>
          </div>
        </div>
      </div>
    </section>
  );
}
