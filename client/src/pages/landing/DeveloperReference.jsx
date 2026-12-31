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
    {
      method: 'POST',
      path: '/sms/send',
      auth: 'apiKey',
      description: 'Send an SMS message',
      body: {
        to: { type: 'string', required: true, example: '254712345678' },
        content: { type: 'string', required: true, example: 'Your code is 123456' },
        sender: { type: 'string', required: false, example: 'HDM BRIDGE' },
        type: { type: 'string', required: false, enum: ['transactional', 'marketing'], default: 'transactional' },
      },
      sampleBody: {
        to: '254712345678',
        content: 'Your code is 123456',
        sender: 'HDM BRIDGE',
        type: 'transactional',
      },
      sampleResponse: {
        success: true,
        messageId: 'sms_abc123_xyz',
        atMessageId: 'ATXID_123456',
        status: 'sent',
        costKes: 1,
        balanceAfter: 99,
      },
    },
    { method: 'GET', path: '/senders/platform', auth: 'none', description: 'List verified platform senders' },
    { method: 'GET', path: '/currency/rates', auth: 'none', description: 'Get exchange rates' },
  ],
  quickStart: {
    environment: {
      HDM_API_KEY: 'hdm_your_api_key_here',
      HDM_API_URL: API_URL,
    },
  },
};

const authLabels = {
  apiKey: 'API key',
  session: 'Session',
  none: 'Public',
};

export default function DeveloperReference() {
  const [docs, setDocs] = useState(fallbackDocs);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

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
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, []);

  const environment = docs.quickStart?.environment || fallbackDocs.quickStart.environment;

  return (
    <div className="bg-gray-50 min-h-[80vh]">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <Link to="/#developers" className="text-sm font-medium text-indigo-600 hover:text-indigo-500">
          &larr; Back to landing page
        </Link>

        <div className="mt-8">
          <p className="text-sm font-semibold uppercase tracking-wider text-indigo-600">
            API reference
          </p>
          <h1 className="mt-3 text-4xl font-bold text-gray-900">
            Developer endpoint catalog
          </h1>
          <p className="mt-4 max-w-3xl text-lg text-gray-600">
            Explore the public API, authentication format, and quick-start values
            for integrating HDM BRIDGE.
          </p>
        </div>

        {loading && (
          <div className="mt-10 flex items-center gap-3 text-sm text-gray-500">
            <span className="animate-spin rounded-full h-5 w-5 border-b-2 border-indigo-600" />
            Loading endpoint catalog...
          </div>
        )}

        {loadError && (
          <div className="mt-8 rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800">
            The live catalog is unavailable. Showing the core endpoint list.
          </div>
        )}

        <div className="mt-10 grid lg:grid-cols-3 gap-6">
          <div className="card">
            <h2 className="text-lg font-semibold text-gray-900">API base URL</h2>
            <code className="mt-3 block text-sm text-indigo-700 break-all">
              {docs.baseUrl}
            </code>
          </div>
          <div className="card">
            <h2 className="text-lg font-semibold text-gray-900">Authentication</h2>
            <p className="mt-3 text-sm text-gray-600">
              Send a <strong>{docs.authentication?.type || 'Bearer'}</strong> token in the{' '}
              <code>{docs.authentication?.header || 'Authorization'}</code> header.
            </p>
            <code className="mt-3 block text-sm text-indigo-700 break-all">
              {docs.authentication?.example || 'Bearer YOUR_API_KEY'}
            </code>
          </div>
          <div className="card">
            <h2 className="text-lg font-semibold text-gray-900">Quick start</h2>
            <pre className="mt-3 text-xs text-gray-700 whitespace-pre-wrap break-all">
              {Object.entries(environment).map(([key, value]) => `${key}=${value}`).join('\n')}
            </pre>
          </div>
        </div>

        <div className="mt-10 rounded-2xl bg-white border border-gray-200 overflow-hidden">
          <div className="px-6 py-5 border-b border-gray-200">
            <h2 className="text-xl font-semibold text-gray-900">All endpoints</h2>
            <p className="mt-1 text-sm text-gray-500">
              {docs.endpoints.length} endpoint{docs.endpoints.length === 1 ? '' : 's'} in the current catalog.
            </p>
          </div>
          <div className="divide-y divide-gray-100">
            {docs.endpoints.map((item) => (
              <div key={`${item.method}-${item.path}`} className="px-6 py-5">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="rounded-md bg-indigo-50 px-2.5 py-1 text-xs font-bold text-indigo-700">
                    {item.method}
                  </span>
                  <code className="text-sm font-semibold text-gray-900">{item.path}</code>
                  <span className="ml-auto rounded-full bg-gray-100 px-2.5 py-1 text-xs text-gray-600">
                    {authLabels[item.auth] || item.auth}
                  </span>
                </div>
                <p className="mt-2 text-sm text-gray-600">{item.description}</p>
                {item.body && (
                  <div className="mt-4 grid md:grid-cols-2 gap-4">
                    <div>
                      <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Request body</h3>
                      <pre className="mt-2 rounded-lg bg-gray-900 p-4 text-xs text-gray-100 overflow-x-auto">
                        {JSON.stringify(item.sampleBody || item.body, null, 2)}
                      </pre>
                    </div>
                    {item.sampleResponse && (
                      <div>
                        <h3 className="text-xs font-semibold uppercase tracking-wide text-gray-500">Sample response</h3>
                        <pre className="mt-2 rounded-lg bg-gray-900 p-4 text-xs text-gray-100 overflow-x-auto">
                          {JSON.stringify(item.sampleResponse, null, 2)}
                        </pre>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
