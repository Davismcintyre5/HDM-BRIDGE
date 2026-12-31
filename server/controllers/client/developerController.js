const APP_NAME = process.env.APP_NAME || 'HDM BRIDGE';
const VERSION = '1.0.0';
const PORT = process.env.PORT || 5000;
const API_BASE_URL = (
  process.env.BASE_URL || `http://localhost:${PORT}`
).replace(/\/+$/, '') + '/api';

const endpoint = (method, path, auth, description, details = {}) => ({
  method,
  path,
  url: `${API_BASE_URL}${path}`,
  auth,
  description,
  ...details,
});

const getDeveloperDocs = (_req, res) => {
  res.status(200).json({
    success: true,
    name: APP_NAME,
    version: VERSION,
    baseUrl: API_BASE_URL,
    authentication: {
      type: 'Bearer',
      header: 'Authorization',
      example: 'Bearer YOUR_API_KEY',
      apiKeyPrefix: 'hdm_',
      getApiKey: {
        dashboardPath: '/api-keys',
        description: 'Create or copy an API key from the dashboard API Keys page',
      },
    },
    endpoints: [
      endpoint('POST', '/auth/register', 'session', 'Create a developer account'),
      endpoint('POST', '/auth/login', 'session', 'Sign in and receive an access token'),
      endpoint('POST', '/emails/send', 'apiKey', 'Send a transactional email'),
      endpoint('POST', '/emails/send-bulk', 'apiKey', 'Send a bulk email request'),
      endpoint('POST', '/sms/send', 'apiKey', 'Send an SMS message', {
        body: {
          to: {
            type: 'string',
            required: true,
            description: 'Recipient phone number in international format',
            example: '254712345678',
          },
          content: {
            type: 'string',
            required: true,
            description: 'Message text',
            example: 'Your code is 123456',
          },
          sender: {
            type: 'string',
            required: false,
            description: 'Approved SMS sender name',
            example: 'HDM BRIDGE',
          },
          type: {
            type: 'string',
            required: false,
            enum: ['transactional', 'marketing'],
            default: 'transactional',
          },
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
      }),
      endpoint('GET', '/senders/platform', 'none', 'List verified platform senders'),
      endpoint('GET', '/senders/pricing', 'none', 'Get sender pricing'),
      endpoint('GET', '/currency/supported', 'none', 'List supported currencies'),
      endpoint('GET', '/currency/rates', 'none', 'Get exchange rates'),
      endpoint('POST', '/currency/convert', 'none', 'Convert a currency amount'),
      endpoint('GET', '/landing/settings', 'none', 'Get public platform settings'),
      endpoint('GET', '/landing/plans', 'none', 'List public plans'),
      endpoint('GET', '/landing/features', 'none', 'List public platform features'),
    ],
    quickStart: {
      environment: {
        HDM_API_KEY: 'hdm_your_api_key_here',
        HDM_API_URL: API_BASE_URL,
      },
      curl: `curl -X POST ${API_BASE_URL}/emails/send \\
  -H "Authorization: Bearer YOUR_API_KEY" \\
  -H "Content-Type: application/json" \\
  -d '{"from":"noreply@example.com","to":"customer@example.com","subject":"Hello","htmlBody":"<h1>Hi!</h1>"}'`,
    },
  });
};

module.exports = { getDeveloperDocs };
