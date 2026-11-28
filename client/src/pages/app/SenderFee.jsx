import { useEffect, useState, useRef } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import PageHeader from '@components/app/ui/PageHeader';
import LoadingSpinner from '@components/app/ui/LoadingSpinner';
import { sendersAPI } from '@api/senders';
import { billingAPI } from '@api/billing';
import { FiArrowLeft, FiCheckCircle, FiAlertCircle, FiSmartphone } from 'react-icons/fi';

const formatMoney = (amount, currency) => {
  if (amount == null) return '—';
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency: currency || 'KES',
      maximumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency || ''} ${amount}`.trim();
  }
};

const POLL_INTERVAL_MS = 3000;
const POLL_TIMEOUT_MS = 120000;

export default function SenderFee() {
  const { senderId } = useParams();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');
  const [data, setData] = useState(null);
  const [phone, setPhone] = useState('');
  const [paying, setPaying] = useState(false);
  const [payError, setPayError] = useState('');
  const [payStatus, setPayStatus] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');

  const pollTimerRef = useRef(null);
  const pollStartRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError('');
    sendersAPI
      .getFeeInvoice(senderId)
      .then((res) => {
        if (cancelled) return;
        const body = res?.data;
        if (body?.success) {
          setData({ sender: body.sender, invoice: body.invoice });
        } else {
          setLoadError(body?.error || 'Failed to load fee invoice');
        }
      })
      .catch((err) => {
        if (cancelled) return;
        const code = err?.response?.data?.code;
        if (code === 'FEE_SETTLED') {
          setPayStatus('success');
          setStatusMessage('This fee is already settled.');
        } else {
          setLoadError(
            err?.response?.data?.error || 'Could not load the fee invoice for this sender'
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
      if (pollTimerRef.current) clearTimeout(pollTimerRef.current);
    };
  }, [senderId]);

  const startPolling = (checkoutRequestId) => {
    pollStartRef.current = Date.now();
    const tick = async () => {
      try {
        const res = await billingAPI.getMpesaStatus(checkoutRequestId);
        const body = res?.data;
        if (body?.status === 'success') {
          setPayStatus('success');
          setStatusMessage('Payment received. Your sender will enter review shortly.');
          setPaying(false);
          return;
        }
        if (body?.status === 'failed') {
          setPayStatus('failed');
          setStatusMessage(body?.message || 'Payment failed. Please try again.');
          setPaying(false);
          return;
        }
        if (Date.now() - pollStartRef.current > POLL_TIMEOUT_MS) {
          setPayStatus('failed');
          setStatusMessage('Payment confirmation timed out. If you paid, refresh this page in a minute.');
          setPaying(false);
          return;
        }
        pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
      } catch {
        if (Date.now() - pollStartRef.current > POLL_TIMEOUT_MS) {
          setPayStatus('failed');
          setStatusMessage('Could not confirm payment. If you paid, refresh in a minute.');
          setPaying(false);
          return;
        }
        pollTimerRef.current = setTimeout(tick, POLL_INTERVAL_MS);
      }
    };
    tick();
  };

  const handlePay = async (e) => {
    e.preventDefault();
    if (!phone.trim() || !data?.invoice) return;
    setPayError('');
    setPaying(true);
    setPayStatus('pending');
    setStatusMessage('Sending payment request to your phone…');
    try {
      const res = await billingAPI.payInvoice(data.invoice.invoiceNumber, 'mpesa_stk', {
        phoneNumber: phone.trim(),
      });
      const body = res?.data;
      if (body?.success && body?.checkoutRequestId) {
        setStatusMessage('Check your phone and enter your M-Pesa PIN.');
        startPolling(body.checkoutRequestId);
      } else {
        setPayStatus('failed');
        setStatusMessage(body?.error || 'Failed to initiate payment');
        setPaying(false);
      }
    } catch (err) {
      setPayStatus('failed');
      setPayError(err?.response?.data?.error || 'Could not start M-Pesa payment');
      setStatusMessage('');
      setPaying(false);
    }
  };

  if (loading) {
    return (
      <div className="flex justify-center py-16">
        <LoadingSpinner />
      </div>
    );
  }

  if (loadError) {
    return (
      <>
        <PageHeader
          title="Sender registration fee"
          action={
            <button onClick={() => navigate('/senders')} className="btn-secondary btn-sm">
              <FiArrowLeft className="mr-1" size={14} /> Back to Senders
            </button>
          }
        />
        <div className="card p-6">
          <div className="flex items-start gap-3 text-red-700">
            <FiAlertCircle size={20} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">Couldn't load this fee</p>
              <p className="text-sm mt-1">{loadError}</p>
            </div>
          </div>
        </div>
      </>
    );
  }

  if (payStatus === 'success') {
    return (
      <>
        <PageHeader title="Payment received" />
        <div className="card p-6">
          <div className="flex items-start gap-3 text-green-700">
            <FiCheckCircle size={22} className="shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Your registration fee has been paid</p>
              <p className="text-sm mt-1 text-gray-600">{statusMessage}</p>
              <p className="text-sm mt-1 text-gray-600">
                We'll email you when your sender is approved.
              </p>
            </div>
          </div>
          <button onClick={() => navigate('/senders')} className="btn-primary mt-6">
            Back to Senders
          </button>
        </div>
      </>
    );
  }

  const { sender, invoice } = data;
  const offlineInstructions = invoice.paymentInstructions || [];
  const isWorking = payStatus === 'pending' && paying;

  return (
    <>
      <PageHeader
        title="Sender registration fee"
        description="Complete this one-time payment to activate your SMS sender"
        action={
          <button onClick={() => navigate('/senders')} className="btn-secondary btn-sm">
            <FiArrowLeft className="mr-1" size={14} /> Back to Senders
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div className="card p-6">
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="text-sm text-gray-500">Sender ID</p>
                <p className="text-lg font-semibold font-mono mt-1">{sender.senderId}</p>
                <p className="text-sm text-gray-600 mt-1">{sender.name}</p>
              </div>
              <div className="text-right">
                <p className="text-sm text-gray-500">Amount due</p>
                <p className="text-2xl font-bold text-gray-900 mt-1">
                  {formatMoney(invoice.total, invoice.currency)}
                </p>
                {invoice.dueDate && (
                  <p className="text-xs text-gray-500 mt-1">
                    Due {new Date(invoice.dueDate).toLocaleDateString()}
                  </p>
                )}
              </div>
            </div>
            <div className="mt-4 pt-4 border-t border-gray-100">
              <p className="text-xs text-gray-500">Invoice</p>
              <p className="text-sm font-mono text-gray-700">{invoice.invoiceNumber}</p>
            </div>
          </div>

          <div className="card p-6">
            <h3 className="text-sm font-semibold text-gray-900 flex items-center gap-2">
              <FiSmartphone /> Pay with M-Pesa
            </h3>
            <p className="text-sm text-gray-600 mt-1">
              Enter the M-Pesa phone number. We'll send you a prompt to complete the payment.
            </p>

            {payError && (
              <div className="mt-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm">
                {payError}
              </div>
            )}

            {statusMessage && (
              <div
                className={`mt-4 p-3 rounded-lg text-sm ${
                  payStatus === 'failed'
                    ? 'bg-red-50 text-red-700'
                    : 'bg-blue-50 text-blue-800'
                }`}
              >
                {statusMessage}
              </div>
            )}

            <form onSubmit={handlePay} className="mt-4 space-y-3">
              <div>
                <label className="block text-sm font-medium text-gray-700 mb-1">
                  M-Pesa phone number
                </label>
                <input
                  type="tel"
                  className="input"
                  placeholder="07XX XXX XXX"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  disabled={isWorking}
                  required
                />
              </div>
              <button
                type="submit"
                className="btn-primary w-full"
                disabled={isWorking || !phone.trim()}
              >
                {isWorking
                  ? 'Waiting for confirmation…'
                  : `Pay ${formatMoney(invoice.total, invoice.currency)}`}
              </button>
            </form>
          </div>
        </div>

        {offlineInstructions.length > 0 && (
          <div className="card p-6">
            <h3 className="text-sm font-semibold text-gray-900">Other ways to pay</h3>
            <p className="text-xs text-gray-500 mt-1">
              After paying, we'll confirm your invoice and your sender will enter review.
            </p>
            <div className="mt-4 space-y-4">
              {offlineInstructions.map((inst) => (
                <div key={inst.code} className="border-t border-gray-100 pt-3 first:border-0 first:pt-0">
                  <p className="text-sm font-medium text-gray-900">{inst.title}</p>
                  {inst.description && (
                    <p className="text-xs text-gray-500 mt-0.5">{inst.description}</p>
                  )}
                  {Array.isArray(inst.steps) && (
                    <ol className="list-decimal list-inside text-xs text-gray-600 mt-2 space-y-1">
                      {inst.steps.map((step, i) => (
                        <li key={i}>{step}</li>
                      ))}
                    </ol>
                  )}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </>
  );
}