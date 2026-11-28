import { useEffect, useState, useCallback } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import PageHeader from '@components/app/ui/PageHeader';
import StatusBadge from '@components/app/ui/StatusBadge';
import EmptyState from '@components/app/ui/EmptyState';
import LoadingSpinner from '@components/app/ui/LoadingSpinner';
import Modal from '@components/app/ui/Modal';
import ConfirmDialog from '@components/app/ui/ConfirmDialog';
import CopyButton from '@components/app/ui/CopyButton';
import { FiMail, FiPlus, FiStar, FiMessageSquare, FiArrowLeft } from 'react-icons/fi';
import { sendersAPI } from '@api/senders';

const channelOf = (s) =>
  Array.isArray(s?.channels) && s.channels.length > 0 ? s.channels[0] : 'email';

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

const ChannelBadge = ({ channel, active }) => {
  if (channel === 'email') {
    return (
      <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase bg-indigo-100 text-indigo-700">
        Email
      </span>
    );
  }
  return (
    <span
      className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${
        active ? 'bg-green-100 text-green-700' : 'bg-yellow-100 text-yellow-800'
      }`}
    >
      SMS{active ? '' : ' · pending approval'}
    </span>
  );
};

const PaymentBadge = ({ status }) => {
  const map = {
    not_required: { label: '—', className: 'text-gray-400' },
    pending: { label: 'Payment due', className: 'bg-amber-100 text-amber-800' },
    paid: { label: 'Paid', className: 'bg-green-100 text-green-700' },
    waived: { label: 'Waived', className: 'bg-blue-100 text-blue-700' },
    refunded: { label: 'Refunded', className: 'bg-gray-100 text-gray-600' },
  };
  const cfg = map[status] || map.not_required;
  if (status === 'not_required') {
    return <span className={cfg.className}>—</span>;
  }
  return (
    <span className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-semibold uppercase ${cfg.className}`}>
      {cfg.label}
    </span>
  );
};

export default function Senders() {
  const navigate = useNavigate();
  const location = useLocation();

  const [senders, setSenders] = useState([]);
  const [platformSenders, setPlatformSenders] = useState([]);
  const [platformLoading, setPlatformLoading] = useState(true);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState('');

  const [showAdd, setShowAdd] = useState(false);
  const [addMode, setAddMode] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const [pricing, setPricing] = useState(null);
  const [pricingLoading, setPricingLoading] = useState(false);
  const [pricingError, setPricingError] = useState('');

  const [submitted, setSubmitted] = useState(null);

  const [deleteId, setDeleteId] = useState(null);

  const [emailForm, setEmailForm] = useState({ name: '', email: '' });
  const [smsForm, setSmsForm] = useState({
    name: '',
    email: '',
    senderId: '',
    costAcknowledged: false,
  });

  const fetchSenders = useCallback(async () => {
    setLoading(true);
    setLoadError('');
    try {
      const res = await sendersAPI.getAll();
      setSenders(res?.data?.senders || []);
    } catch (err) {
      setLoadError(err?.response?.data?.error || 'Failed to load senders');
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchPlatformSenders = useCallback(async () => {
    setPlatformLoading(true);
    try {
      const res = await sendersAPI.getPlatform();
      setPlatformSenders(res?.data?.senders || []);
    } catch {
    } finally {
      setPlatformLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchSenders();
    fetchPlatformSenders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [location.key]);

  useEffect(() => {
    if (addMode !== 'sms' || pricing || pricingLoading) return;
    setPricingLoading(true);
    setPricingError('');
    sendersAPI
      .getPricing()
      .then((res) => {
        const data = res?.data?.smsSender;
        if (data?.amount) setPricing(data);
        else setPricingError('Pricing unavailable');
      })
      .catch(() => setPricingError('Could not load current pricing'))
      .finally(() => setPricingLoading(false));
  }, [addMode, pricing, pricingLoading]);

  const openAdd = () => {
    setShowAdd(true);
    setAddMode(null);
    setError('');
    setEmailForm({ name: '', email: '' });
    setSmsForm({ name: '', email: '', senderId: '', costAcknowledged: false });
  };

  const closeAdd = () => {
    if (submitting) return;
    setShowAdd(false);
    setAddMode(null);
    setError('');
  };

  const backToPicker = () => {
    setAddMode(null);
    setError('');
  };

  const handleAddEmail = async (e) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      const res = await sendersAPI.add({
        channel: 'email',
        name: emailForm.name,
        email: emailForm.email,
      });
      const data = res?.data;
      if (data?.success) {
        setSenders([data.sender, ...senders]);
        setShowAdd(false);
        setSubmitted({ channel: 'email' });
        setEmailForm({ name: '', email: '' });
      } else {
        setError(data?.error || 'Failed to add sender');
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to add sender');
    } finally {
      setSubmitting(false);
    }
  };

  const handleAddSms = async (e) => {
    e.preventDefault();
    setError('');
    if (!pricing) {
      setError('Pricing not loaded. Please retry.');
      return;
    }
    if (!smsForm.costAcknowledged) {
      setError('Please acknowledge the registration fee');
      return;
    }
    setSubmitting(true);
    try {
      const res = await sendersAPI.add({
        channel: 'sms',
        name: smsForm.name,
        email: smsForm.email,
        senderId: smsForm.senderId,
        costAcknowledged: true,
      });
      const data = res?.data;
      if (data?.success) {
        setSenders([data.sender, ...senders]);
        setShowAdd(false);
        setSubmitted({
          channel: 'sms',
          senderId: data.sender?._id,
          invoiceId: data.invoice?._id || null,
          fee: {
            amount: data.sender?.applicationFee,
            currency: data.sender?.feeCurrency,
          },
        });
        setSmsForm({ name: '', email: '', senderId: '', costAcknowledged: false });
      } else {
        setError(data?.error || 'Failed to submit SMS sender');
      }
    } catch (err) {
      setError(err.response?.data?.error || 'Failed to submit SMS sender');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSetDefault = async (id) => {
    try {
      const res = await sendersAPI.setDefault(id);
      if (res?.data?.success) {
        setSenders(senders.map((s) => ({ ...s, isDefault: s._id === id })));
      }
    } catch {
    }
  };

  const handleDelete = async () => {
    if (!deleteId) return;
    try {
      await sendersAPI.delete(deleteId);
      setSenders(senders.filter((s) => s._id !== deleteId));
    } catch {
    }
    setDeleteId(null);
  };

  const statusFor = (s) => {
    if (s.reviewStatus === 'rejected') return 'rejected';
    if (s.reviewStatus === 'approved' || s.isVerified) return 'verified';
    return 'pending';
  };

  return (
    <>
      <PageHeader
        title="Senders"
        description="Manage verified sender identities for email and SMS"
        action={
          <button onClick={openAdd} className="btn-primary btn-sm">
            <FiPlus size={16} className="mr-1" /> Add Sender
          </button>
        }
      />

      <div className="card mb-6 bg-indigo-50 border-indigo-200">
        <div className="flex items-start justify-between gap-4 mb-3">
          <div>
            <h3 className="text-sm font-semibold text-indigo-900">HDM Bridge senders</h3>
            <p className="text-xs text-indigo-700 mt-1">
              Verified addresses you can use right now in your API "from" field — no setup needed.
            </p>
          </div>
        </div>

        {platformLoading ? (
          <p className="text-xs text-indigo-700">Loading…</p>
        ) : platformSenders.length === 0 ? (
          <p className="text-xs text-indigo-700">
            No HDM Bridge senders available yet. Use your own verified sender below.
          </p>
        ) : (
          <div className="space-y-2">
            {platformSenders.map((s) => (
              <div key={s._id} className="flex items-center justify-between bg-white rounded-lg px-3 py-2 gap-3">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <p className="text-sm font-medium text-gray-900 truncate">{s.name}</p>
                    {s.isDefault && (
                      <span className="text-[10px] font-semibold uppercase tracking-wide px-1.5 py-0.5 rounded bg-indigo-100 text-indigo-700">
                        Recommended
                      </span>
                    )}
                    <ChannelBadge channel={channelOf(s)} active={!!s.atRegistered} />
                  </div>
                  <p className="text-xs text-gray-500 font-mono truncate">{s.email}</p>
                  {s.description && (
                    <p className="text-xs text-gray-400 mt-0.5">{s.description}</p>
                  )}
                </div>
                <CopyButton text={s.email} />
              </div>
            ))}
          </div>
        )}
      </div>

      {loadError && (
        <div className="mb-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm">
          {loadError}{' '}
          <button onClick={fetchSenders} className="underline font-medium">
            Retry
          </button>
        </div>
      )}

      {loading ? (
        <LoadingSpinner />
      ) : senders.length === 0 ? (
        <EmptyState
          icon={FiMail}
          title="No senders yet"
          description="Add your own sender, or use an HDM Bridge sender above"
          action={
            <button onClick={openAdd} className="btn-primary btn-sm">
              Add Sender
            </button>
          }
        />
      ) : (
        <div className="card">
          <table className="w-full">
            <thead>
              <tr className="border-b border-gray-200">
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Name</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Email / ID</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Channel</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Status</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Payment</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Default</th>
                <th className="text-left px-4 py-3 text-xs font-medium text-gray-500 uppercase">Actions</th>
              </tr>
            </thead>
            <tbody>
              {senders.map((s) => {
                const status = statusFor(s);
                const channel = channelOf(s);
                const approved = status === 'verified';
                const needsPayment = channel === 'sms' && s.paymentStatus === 'pending';
                return (
                  <tr key={s._id} className="border-b border-gray-50">
                    <td className="px-4 py-3 text-sm font-medium text-gray-900">{s.name}</td>
                    <td className="px-4 py-3 text-sm text-gray-500">
                      {channel === 'sms' && s.senderId ? (
                        <span className="font-mono">{s.senderId}</span>
                      ) : (
                        s.email
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <ChannelBadge channel={channel} active={!!s.atRegistered} />
                    </td>
                    <td className="px-4 py-3">
                      <StatusBadge status={status} />
                      {status === 'rejected' && s.rejectionReason && (
                        <p className="text-xs text-red-600 mt-1">
                          Reason: {s.rejectionReason}
                        </p>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2 flex-wrap">
                        <PaymentBadge status={s.paymentStatus} />
                        {channel === 'sms' && s.applicationFee != null && (
                          <span className="text-[11px] text-gray-500">
                            {formatMoney(s.applicationFee, s.feeCurrency)}
                          </span>
                        )}
                        {needsPayment && (
                          <button
                            onClick={() => navigate(`/senders/${s._id}/fee`)}
                            className="text-xs text-indigo-600 hover:text-indigo-800 underline"
                          >
                            Pay fee
                          </button>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {s.isDefault ? (
                        <span className="text-yellow-500"><FiStar size={16} /></span>
                      ) : approved ? (
                        <button
                          onClick={() => handleSetDefault(s._id)}
                          className="text-xs text-gray-400 hover:text-yellow-500"
                        >
                          Set Default
                        </button>
                      ) : null}
                    </td>
                    <td className="px-4 py-3">
                      <button
                        onClick={() => setDeleteId(s._id)}
                        className="text-xs text-red-600 hover:text-red-800"
                      >
                        Delete
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <Modal
        isOpen={showAdd}
        onClose={closeAdd}
        title={addMode ? (addMode === 'email' ? 'Add Email Sender' : 'Apply for SMS Sender') : 'Add Sender'}
        size="md"
      >
        {error && (
          <div className="mb-4 p-3 bg-red-50 text-red-700 rounded-lg text-sm">{error}</div>
        )}

        {!addMode && (
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => setAddMode('email')}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-300 hover:bg-indigo-50 transition"
            >
              <div className="flex items-center gap-2 mb-1">
                <FiMail className="text-indigo-600" />
                <span className="text-sm font-semibold text-gray-900">Email sender</span>
              </div>
              <p className="text-xs text-gray-500">
                Verify an address you'll send email from. No registration fee.
              </p>
            </button>
            <button
              type="button"
              onClick={() => setAddMode('sms')}
              className="text-left border border-gray-200 rounded-xl p-4 hover:border-indigo-300 hover:bg-indigo-50 transition"
            >
              <div className="flex items-center gap-2 mb-1">
                <FiMessageSquare className="text-indigo-600" />
                <span className="text-sm font-semibold text-gray-900">SMS sender</span>
              </div>
              <p className="text-xs text-gray-500">
                Register a Sender ID through HDM Bridge. Requires approval + one-time fee.
              </p>
            </button>
          </div>
        )}

        {addMode === 'email' && (
          <form onSubmit={handleAddEmail} className="space-y-4">
            <button
              type="button"
              onClick={backToPicker}
              className="text-xs text-gray-500 hover:text-gray-800 inline-flex items-center"
            >
              <FiArrowLeft className="mr-1" size={12} /> Back
            </button>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Sender Name</label>
              <input
                type="text"
                className="input"
                placeholder="My App"
                value={emailForm.name}
                onChange={(e) => setEmailForm({ ...emailForm, name: e.target.value })}
                required
              />
            </div>
            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Email Address</label>
              <input
                type="email"
                className="input"
                placeholder="notifications@mydomain.com"
                value={emailForm.email}
                onChange={(e) => setEmailForm({ ...emailForm, email: e.target.value })}
                required
              />
            </div>
            <button type="submit" className="btn-primary w-full" disabled={submitting}>
              {submitting ? 'Submitting…' : 'Submit for Review'}
            </button>
          </form>
        )}

        {addMode === 'sms' && (
          <form onSubmit={handleAddSms} className="space-y-4">
            <button
              type="button"
              onClick={backToPicker}
              className="text-xs text-gray-500 hover:text-gray-800 inline-flex items-center"
            >
              <FiArrowLeft className="mr-1" size={12} /> Back
            </button>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Sender ID</label>
              <input
                type="text"
                className="input font-mono uppercase"
                placeholder="MYAPP"
                maxLength={11}
                value={smsForm.senderId}
                onChange={(e) =>
                  setSmsForm({
                    ...smsForm,
                    senderId: e.target.value.replace(/[^A-Za-z0-9]/g, '').toUpperCase(),
                  })
                }
                required
              />
              <p className="text-xs text-gray-500 mt-1">
                Up to 11 alphanumeric characters. This is the name customers will see.
              </p>
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Contact Name</label>
              <input
                type="text"
                className="input"
                placeholder="My App"
                value={smsForm.name}
                onChange={(e) => setSmsForm({ ...smsForm, name: e.target.value })}
                required
              />
            </div>

            <div>
              <label className="block text-sm font-medium text-gray-700 mb-1">Contact Email</label>
              <input
                type="email"
                className="input"
                placeholder="ops@mydomain.com"
                value={smsForm.email}
                onChange={(e) => setSmsForm({ ...smsForm, email: e.target.value })}
                required
              />
              <p className="text-xs text-gray-500 mt-1">
                Used for approval notifications and billing.
              </p>
            </div>

            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
              <p className="text-sm font-medium text-amber-900">Registration fee</p>
              {pricingLoading ? (
                <p className="text-sm text-amber-700 mt-1">Loading current price…</p>
              ) : pricingError ? (
                <div className="mt-1">
                  <p className="text-sm text-red-700">{pricingError}</p>
                  <button
                    type="button"
                    onClick={() => {
                      setPricing(null);
                      setPricingError('');
                    }}
                    className="text-xs underline text-red-700 mt-1"
                  >
                    Retry
                  </button>
                </div>
              ) : pricing ? (
                <>
                  <p className="text-2xl font-bold text-amber-900 mt-1">
                    {formatMoney(pricing.amount, pricing.currency)}
                  </p>
                  <p className="text-xs text-amber-700 mt-1">
                    One-time HDM Bridge registration fee. Approval typically takes 1 business day.
                  </p>
                </>
              ) : null}
            </div>

            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <input
                type="checkbox"
                className="mt-0.5 rounded"
                checked={smsForm.costAcknowledged}
                onChange={(e) =>
                  setSmsForm({ ...smsForm, costAcknowledged: e.target.checked })
                }
              />
              <span className="text-gray-700">
                I understand the registration fee is charged once and is non-refundable unless my
                application is rejected.
              </span>
            </label>

            <button
              type="submit"
              className="btn-primary w-full"
              disabled={submitting || !pricing || !smsForm.costAcknowledged}
            >
              {submitting ? 'Submitting…' : 'Submit & Continue to Payment'}
            </button>
          </form>
        )}
      </Modal>

      <Modal isOpen={!!submitted} onClose={() => setSubmitted(null)} title="Submitted" size="md">
        {submitted && submitted.channel === 'email' && (
          <div className="space-y-4">
            <div className="bg-blue-50 border border-blue-200 rounded-xl p-4">
              <p className="text-sm text-blue-800">
                Your email sender has been submitted. Our team will review it and enable it for your
                account once approved. You'll be notified by email.
              </p>
            </div>
            <button onClick={() => setSubmitted(null)} className="btn-primary w-full">
              Got it
            </button>
          </div>
        )}

        {submitted && submitted.channel === 'sms' && (
          <div className="space-y-4">
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-4">
              <p className="text-sm text-amber-900 font-medium">
                One more step: pay the registration fee
              </p>
              <p className="text-sm text-amber-800 mt-1">
                Your SMS sender application is saved. Pay the HDM Bridge registration fee to enter the
                review queue
                {submitted.fee?.amount != null ? ` (${formatMoney(submitted.fee.amount, submitted.fee.currency)})` : ''}.
              </p>
            </div>
            <div className="flex flex-col sm:flex-row gap-2">
              <button
                onClick={() => {
                  const id = submitted.senderId;
                  setSubmitted(null);
                  if (id) navigate(`/senders/${id}/fee`);
                }}
                className="btn-primary flex-1"
              >
                Go to payment
              </button>
              <button
                onClick={() => setSubmitted(null)}
                className="btn-secondary flex-1"
              >
                Later
              </button>
            </div>
          </div>
        )}
      </Modal>

      <ConfirmDialog
        isOpen={!!deleteId}
        onClose={() => setDeleteId(null)}
        onConfirm={handleDelete}
        title="Delete Sender"
        message="This sender will be removed. You won't be able to send from this identity."
        confirmText="Delete"
        danger
      />
    </>
  );
}